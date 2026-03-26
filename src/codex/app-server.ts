/**
 * Codex app-server stdio client (S10.1–S10.6).
 *
 * Manages the lifecycle of one codex app-server subprocess per worker run:
 * - Spawn via `bash -lc <command>` in the workspace directory.
 * - JSON-RPC handshake: initialize → initialized → thread/start → turn/start.
 * - Turn streaming: read stdout line-by-line until terminal condition.
 * - Separate stderr handling: log as diagnostics, never parse.
 *
 * Token accounting / tool dispatch are delegated to events.ts and tools.ts.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { logger } from '../logger.js';
import type { LiveSession, WorkerEvent, Issue } from '../types.js';
import { SymphonyError } from '../types.js';
import {
  classifyMessage,
  extractThreadId,
  extractTurnId,
  isTurnTerminal,
  isTurnStartResult,
} from './events.js';
import type { TrackerClient } from '../tracker/client.js';
import { dispatchToolCall, DYNAMIC_TOOL_SPECS } from './tools.js';
import type { CodexAgentConfig } from '../types.js';

// Max line buffer size: 10 MB (S10.1)
const MAX_LINE_BYTES = 10 * 1024 * 1024;

export interface CodexSessionOptions {
  workspacePath: string;
  codexConfig: CodexAgentConfig;
  linearClient: TrackerClient | null;
  onEvent: (event: WorkerEvent) => void;
  issue: Issue;
}

export interface CodexSession {
  process: ChildProcess;
  pid: string | null;
  threadId: string | null;
  currentTurnId: string | null;
  liveSession: LiveSession;
  // Internal counter for generating unique JSON-RPC request IDs
  _nextId: number;
}

/**
 * Start a Codex app-server session.
 *
 * Spawns the process, sends the initialize/initialized/thread/start handshake,
 * and returns a session object ready for runTurn() calls.
 */
export async function startSession(opts: CodexSessionOptions): Promise<CodexSession> {
  const { workspacePath, codexConfig, issue } = opts;
  const log = logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });

  log.info('launching codex app-server', { command: codexConfig.command, cwd: workspacePath });

  const proc = spawn('bash', ['-lc', codexConfig.command], {
    cwd: workspacePath,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...codexConfig.env },
  });

  const pid = proc.pid != null ? String(proc.pid) : null;
  log.info('codex process spawned', { pid: pid ?? 'unknown' });

  // Stderr: log as diagnostics, never parse (S10.3)
  proc.stderr?.on('data', (chunk: Buffer) => {
    const lines = chunk.toString('utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) log.debug('codex stderr', { line: trimmed.slice(0, 500) });
    }
  });

  const session: CodexSession = {
    process: proc,
    pid,
    threadId: null,
    currentTurnId: null,
    liveSession: makeEmptySession(pid),
    _nextId: 1,
  };

  // --- Handshake ---
  // 1. send initialize, wait for response
  const initId = session._nextId++;
  sendMessage(proc, {
    id: initId,
    method: 'initialize',
    params: {
      clientInfo: { name: 'symphony', version: '1.0' },
      capabilities: { dynamicTools: true },
    },
  });

  await readResponse(proc, initId, codexConfig.read_timeout_ms, 'initialize');

  // 2. send initialized notification (no response expected)
  sendMessage(proc, { method: 'initialized', params: {} });

  // 3. thread/start
  const threadStartId = session._nextId++;
  sendMessage(proc, {
    id: threadStartId,
    method: 'thread/start',
    params: {
      approvalPolicy: codexConfig.approval_policy,
      sandbox: codexConfig.thread_sandbox,
      cwd: workspacePath,
      dynamicTools: DYNAMIC_TOOL_SPECS,
    },
  });

  const threadStartResp = await readResponse(
    proc,
    threadStartId,
    codexConfig.read_timeout_ms,
    'thread/start',
  );

  const threadId = extractThreadId(threadStartResp);
  if (!threadId) {
    throw new SymphonyError(
      'response_error',
      'thread/start response missing thread.id',
    );
  }
  session.threadId = threadId;
  session.liveSession.thread_id = threadId;

  const startedEvent: WorkerEvent = {
    event: 'session_started',
    timestamp: new Date(),
    codex_app_server_pid: pid,
    message: `Session started threadId=${threadId}`,
  };
  opts.onEvent(startedEvent);

  return session;
}

/**
 * Run one turn on the session.
 *
 * Sends turn/start and streams events until the turn terminates or times out.
 * Updates liveSession fields in-place.
 *
 * @returns 'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout'
 */
export async function runTurn(
  session: CodexSession,
  prompt: string,
  issue: Issue,
  opts: CodexSessionOptions,
): Promise<'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout'> {
  const { codexConfig, onEvent } = opts;
  const log = logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });

  if (!session.threadId) {
    throw new SymphonyError('response_error', 'runTurn called before threadId is set');
  }

  const turnId = session._nextId++;
  const turnTitle = `${issue.identifier}: ${issue.title}`;

  sendMessage(session.process, {
    id: turnId,
    method: 'turn/start',
    params: {
      threadId: session.threadId,
      input: [{ type: 'text', text: prompt }],
      cwd: opts.workspacePath,
      title: turnTitle,
      approvalPolicy: codexConfig.approval_policy,
      sandboxPolicy: codexConfig.turn_sandbox_policy,
    },
  });

  // Wait for turn/start result to get the turn_id
  const turnStartResp = await readResponse(
    session.process,
    turnId,
    codexConfig.read_timeout_ms,
    'turn/start',
  );

  const newTurnId = extractTurnId(turnStartResp);
  if (newTurnId) {
    session.currentTurnId = newTurnId;
    session.liveSession.turn_id = newTurnId;
    session.liveSession.session_id = `${session.threadId}-${newTurnId}`;
    session.liveSession.turn_count += 1;
    log.info('turn started', {
      session_id: session.liveSession.session_id,
      turn_count: session.liveSession.turn_count,
    });
  }

  // Stream messages until the turn terminates or times out
  return new Promise<'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout'>(
    (resolve) => {
      const rl = createInterface({
        input: session.process.stdout!,
        crlfDelay: Infinity,
      });

      let settled = false;
      let lineBuffer = '';

      const turnTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          rl.close();
          log.warn('turn timeout reached', { timeout_ms: codexConfig.turn_timeout_ms });
          resolve('timeout');
        }
      }, codexConfig.turn_timeout_ms);

      const settle = (result: 'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout') => {
        if (settled) return;
        settled = true;
        clearTimeout(turnTimer);
        rl.close();
        resolve(result);
      };

      rl.on('line', (line: string) => {
        if (!line.trim()) return;
        // Cap line size to protect against runaway output
        const limited = line.length > MAX_LINE_BYTES ? line.slice(0, MAX_LINE_BYTES) : line;

        let raw: unknown;
        try {
          raw = JSON.parse(limited);
        } catch {
          log.debug('non-JSON stdout line', { preview: limited.slice(0, 100) });
          return;
        }

        const event = classifyMessage(raw, session.pid);

        // Update liveSession timestamps and token deltas
        session.liveSession.last_codex_event = event.event;
        session.liveSession.last_codex_timestamp = event.timestamp;
        if (event.message) session.liveSession.last_codex_message = event.message;
        if (event.usage) {
          updateTokenDeltas(session.liveSession, event.usage);
        }
        if (event.rate_limits != null) {
          // Forward to caller via event; orchestrator tracks rate_limits
        }

        onEvent(event);

        // Handle dynamic tool calls (item/tool/call)
        handleToolCall(raw, session, opts).catch((err) => {
          log.error('tool call error', { error: String(err) });
        });

        // Handle approval requests: auto-approve (S10.5 high-trust posture)
        handleApproval(raw, session, log);

        // Check for user input required — hard fail (S10.5)
        if (event.event === 'turn_input_required') {
          log.warn('user input required — failing turn');
          settle('input_required');
          return;
        }

        if (isTurnTerminal(event)) {
          settle(event.event === 'turn_completed' ? 'completed' : 'failed');
        }
      });

      session.process.on('close', () => {
        if (!settled) {
          log.warn('codex process exited during turn');
          settle('failed');
        }
      });
    },
  );
}

/**
 * Stop the session by killing the subprocess.
 */
export function stopSession(session: CodexSession): void {
  try {
    if (!session.process.killed) {
      session.process.kill('SIGTERM');
      setTimeout(() => {
        if (!session.process.killed) session.process.kill('SIGKILL');
      }, 3_000);
    }
  } catch {
    // Ignore; process may already be gone
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function sendMessage(proc: ChildProcess, msg: unknown): void {
  const line = JSON.stringify(msg) + '\n';
  proc.stdin?.write(line);
}

/**
 * Read a single JSON-RPC response matching a given request ID.
 * Times out after `timeoutMs`.
 */
async function readResponse(
  proc: ChildProcess,
  id: number,
  timeoutMs: number,
  label: string,
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const rl = createInterface({ input: proc.stdout!, crlfDelay: Infinity });
    let done = false;

    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        rl.close();
        reject(new SymphonyError('response_timeout', `Timeout waiting for ${label} response`));
      }
    }, timeoutMs);

    rl.on('line', (line: string) => {
      if (done || !line.trim()) return;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        return; // Skip non-JSON lines
      }
      if (
        typeof raw === 'object' &&
        raw !== null &&
        !Array.isArray(raw) &&
        (raw as Record<string, unknown>)['id'] === id
      ) {
        done = true;
        clearTimeout(timer);
        rl.close();
        resolve(raw);
      }
    });

    proc.on('close', () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        rl.close();
        reject(new SymphonyError('port_exit', `Process exited while waiting for ${label}`));
      }
    });
  });
}

function makeEmptySession(pid: string | null): LiveSession {
  return {
    session_id: '',
    thread_id: '',
    turn_id: '',
    codex_app_server_pid: pid,
    last_codex_event: null,
    last_codex_timestamp: null,
    last_codex_message: '',
    codex_input_tokens: 0,
    codex_output_tokens: 0,
    codex_total_tokens: 0,
    last_reported_input_tokens: 0,
    last_reported_output_tokens: 0,
    last_reported_total_tokens: 0,
    turn_count: 0,
  };
}

/**
 * Update token counters using delta from absolute totals (S13.5).
 * Only adds the *new* tokens since last report to avoid double-counting.
 */
function updateTokenDeltas(
  session: LiveSession,
  usage: { input_tokens: number; output_tokens: number; total_tokens: number },
): void {
  const deltaIn = Math.max(0, usage.input_tokens - session.last_reported_input_tokens);
  const deltaOut = Math.max(0, usage.output_tokens - session.last_reported_output_tokens);
  const deltaTotal = Math.max(0, usage.total_tokens - session.last_reported_total_tokens);

  session.codex_input_tokens += deltaIn;
  session.codex_output_tokens += deltaOut;
  session.codex_total_tokens += deltaTotal;

  session.last_reported_input_tokens = usage.input_tokens;
  session.last_reported_output_tokens = usage.output_tokens;
  session.last_reported_total_tokens = usage.total_tokens;
}

/** Handle a potential approval request from the app-server (auto-approve) */
function handleApproval(raw: unknown, session: CodexSession, log: ReturnType<typeof logger.child>): void {
  if (typeof raw !== 'object' || raw === null) return;
  const obj = raw as Record<string, unknown>;
  if (obj['method'] !== 'approval/request') return;

  const id = obj['id'];
  if (id == null) return;

  log.debug('auto-approving codex approval request', { id: String(id) });
  sendMessage(session.process, {
    id,
    result: { approved: true },
  });
}

/** Handle item/tool/call messages from the app-server */
async function handleToolCall(
  raw: unknown,
  session: CodexSession,
  opts: CodexSessionOptions,
): Promise<void> {
  if (typeof raw !== 'object' || raw === null) return;
  const obj = raw as Record<string, unknown>;
  if (obj['method'] !== 'item/tool/call') return;

  const params = obj['params'] as Record<string, unknown> | undefined;
  if (!params) return;

  const callId = obj['id'] ?? params['id'];
  const toolName = String(params['name'] ?? '');
  const input = params['input'] ?? params['arguments'];

  const result = await dispatchToolCall(
    { callId: callId as string | number, toolName, input },
    opts.linearClient,
  );

  sendMessage(session.process, {
    id: result.callId,
    result: result.result,
  });
}
