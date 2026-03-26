/**
 * ShellBackend — simple stdin/stdout agent backend.
 *
 * Each turn spawns a fresh `bash -lc <command>` process:
 *   - The rendered prompt is written to stdin.
 *   - Stdout lines are emitted as notification events.
 *   - Process exit 0 → turn completed; non-zero → turn failed.
 *   - turn_timeout_ms enforced per turn.
 *
 * This works with any script-based agent:
 *   - Claude CLI:   claude --print --model claude-opus-4-5
 *   - Custom:       python3 ./agents/my_agent.py
 *   - Wrappers:     ./run-agent.sh
 *
 * Conversation continuity is the agent's responsibility.  The agent should
 * maintain its own context file (e.g. conversation.json) in the workspace
 * and read/append on each invocation.  Symphony preserves the workspace
 * across runs, so all prior state is available.
 *
 * The session is stateless from Symphony's perspective: startSession is a
 * no-op, each runTurn is independent.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { logger } from '../logger.js';
import type { Issue, WorkerEvent, LiveSession } from '../types.js';
import type { ShellAgentConfig } from '../types.js';
import type { AgentBackend, AgentSession, BackendStartOptions, TurnOutcome } from './backend.js';

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface ShellAgentSession extends AgentSession {
  readonly id: string;
  readonly backendName: string;
  liveSession: LiveSession;
  currentProcess: ChildProcess | null;
  turnCounter: number;
}

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

export class ShellBackend implements AgentBackend {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  async startSession(opts: BackendStartOptions): Promise<AgentSession> {
    const sessionId = randomUUID();
    const session: ShellAgentSession = {
      id: sessionId,
      backendName: this.name,
      liveSession: makeEmptyLiveSession(sessionId),
      currentProcess: null,
      turnCounter: 0,
    };

    // Emit session_started so the orchestrator knows a session exists
    opts.onEvent({
      event: 'session_started',
      timestamp: new Date(),
      codex_app_server_pid: null,
      message: `Shell session started id=${sessionId}`,
      live_session: { ...session.liveSession },
    });

    return session;
  }

  async runTurn(
    session: AgentSession,
    prompt: string,
    issue: Issue,
    opts: BackendStartOptions,
    signal: AbortSignal,
  ): Promise<TurnOutcome> {
    const s = session as ShellAgentSession;
    const cfg = opts.config as ShellAgentConfig;
    const log = logger.child({
      issue_id: issue.id,
      issue_identifier: issue.identifier,
      backend: this.name,
    });

    if (signal.aborted) return 'cancelled';

    s.turnCounter += 1;
    const turnId = `turn-${s.turnCounter}`;
    s.liveSession.turn_id = turnId;
    s.liveSession.session_id = `${s.id}-${turnId}`;
    s.liveSession.turn_count = s.turnCounter;
    s.liveSession.last_codex_event = null;
    s.liveSession.last_codex_timestamp = new Date();

    log.info('shell turn starting', { turn: s.turnCounter, command: cfg.command });

    return new Promise<TurnOutcome>((resolve) => {
      const proc = spawn('bash', ['-lc', cfg.command], {
        cwd: opts.workspacePath,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...cfg.env },
      });

      s.currentProcess = proc;

      const pid = proc.pid != null ? String(proc.pid) : null;
      s.liveSession.codex_app_server_pid = pid;

      let settled = false;
      const settle = (outcome: TurnOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        s.currentProcess = null;

        s.liveSession.last_codex_event =
          outcome === 'completed' ? 'turn_completed' : 'turn_failed';
        s.liveSession.last_codex_timestamp = new Date();

        opts.onEvent({
          event: outcome === 'completed' ? 'turn_completed' : 'turn_failed',
          timestamp: new Date(),
          codex_app_server_pid: pid,
          message: `Shell turn ${outcome}`,
          live_session: { ...s.liveSession },
        });

        resolve(outcome);
      };

      // Turn timeout
      const timer = setTimeout(() => {
        log.warn('shell turn timed out', { turn: s.turnCounter, timeout_ms: cfg.turn_timeout_ms });
        if (!proc.killed) proc.kill('SIGTERM');
        setTimeout(() => { if (!proc.killed) proc.kill('SIGKILL'); }, 2_000);
        settle('timeout');
      }, cfg.turn_timeout_ms);

      // Abort signal
      const abortHandler = () => {
        if (!proc.killed) proc.kill('SIGTERM');
        setTimeout(() => { if (!proc.killed) proc.kill('SIGKILL'); }, 2_000);
        settle('cancelled');
      };
      signal.addEventListener('abort', abortHandler, { once: true });

      // Write prompt to stdin then close it
      proc.stdin?.write(prompt, 'utf8');
      proc.stdin?.end();

      // Stream stdout as notification events
      let stdoutBuf = '';
      proc.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = line.slice(0, 500);
          s.liveSession.last_codex_message = msg;
          s.liveSession.last_codex_event = 'notification';
          s.liveSession.last_codex_timestamp = new Date();
          opts.onEvent({
            event: 'notification',
            timestamp: new Date(),
            codex_app_server_pid: pid,
            message: msg,
            live_session: { ...s.liveSession },
          });
        }
      });

      // Log stderr without parsing
      proc.stderr?.on('data', (chunk: Buffer) => {
        const lines = chunk.toString('utf8').split('\n');
        for (const line of lines) {
          if (line.trim()) log.debug('shell stderr', { line: line.slice(0, 500) });
        }
      });

      proc.on('close', (code) => {
        signal.removeEventListener('abort', abortHandler);
        // Flush any remaining buffered stdout content (no trailing newline)
        if (stdoutBuf.trim()) {
          const msg = stdoutBuf.slice(0, 500);
          s.liveSession.last_codex_message = msg;
          s.liveSession.last_codex_event = 'notification';
          s.liveSession.last_codex_timestamp = new Date();
          opts.onEvent({
            event: 'notification', timestamp: new Date(),
            codex_app_server_pid: pid, message: msg,
            live_session: { ...s.liveSession },
          });
          stdoutBuf = '';
        }
        if (!settled) {
          log.info('shell process exited', { code });
          settle(code === 0 ? 'completed' : 'failed');
        }
      });

      proc.on('error', (err) => {
        signal.removeEventListener('abort', abortHandler);
        log.error('shell process error', { error: err.message });
        if (!settled) settle('failed');
      });
    });
  }

  stopSession(session: AgentSession): void {
    const s = session as ShellAgentSession;
    if (s.currentProcess && !s.currentProcess.killed) {
      s.currentProcess.kill('SIGTERM');
      setTimeout(() => {
        if (s.currentProcess && !s.currentProcess.killed) s.currentProcess.kill('SIGKILL');
      }, 2_000);
    }
  }

  getLiveSession(session: AgentSession): LiveSession | null {
    const s = session as ShellAgentSession;
    return s.turnCounter > 0 ? { ...s.liveSession } : null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEmptyLiveSession(sessionId: string): LiveSession {
  return {
    session_id: sessionId,
    thread_id: sessionId,
    turn_id: '',
    codex_app_server_pid: null,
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
