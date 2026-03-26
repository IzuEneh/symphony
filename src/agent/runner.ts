/**
 * Agent runner (S10.7, S16.5) — backend-agnostic.
 *
 * Orchestrates the per-issue work:
 *   1. Resolve which AgentBackend handles this issue.
 *   2. Create/reuse workspace.
 *   3. Run before_run hook.
 *   4. Start backend session.
 *   5. Turn loop: render prompt → runTurn → check issue state → continue or exit.
 *   6. Always run after_run hook.
 *   7. Report WorkerResult to orchestrator.
 *
 * The runner does not know anything about JSON-RPC, stdin/stdout, or any
 * other protocol detail.  Those are the backend's concern.
 */

import { logger } from '../logger.js';
import type {
  Issue,
  WorkerResult,
  WorkerEvent,
  ServiceConfig,
} from '../types.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { runHook } from '../workspace/hooks.js';
import { buildPrompt } from '../prompt/builder.js';
import { resolveBackend } from './registry.js';
import type { AgentBackend, BackendStartOptions } from './backend.js';
import type { TrackerClient } from '../tracker/client.js';

const CONTINUATION_GUIDANCE =
  'Continue working on the issue. Check the current state and proceed with the next steps.';

export interface RunnerOptions {
  issue: Issue;
  attempt: number | null;
  config: ServiceConfig;
  workspaceManager: WorkspaceManager;
  trackerClient: TrackerClient;
  promptTemplate: string;
  /** Called for every WorkerEvent emitted by the backend session */
  onEvent: (issueId: string, event: WorkerEvent) => void;
  /** AbortSignal — when aborted the runner exits cleanly on the next safe point */
  signal: AbortSignal;
}

/**
 * Run one attempt for one issue.
 *
 * Returns a WorkerResult indicating normal or error exit.
 * Never throws — all errors are captured in WorkerResult.error.
 */
export async function runAgentAttempt(opts: RunnerOptions): Promise<WorkerResult> {
  const { issue, attempt, config, workspaceManager, trackerClient, promptTemplate, signal } = opts;
  const log = logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });

  // -----------------------------------------------------------------------
  // 0. Resolve backend for this issue
  // -----------------------------------------------------------------------
  let backend: AgentBackend;
  try {
    backend = resolveBackend(issue, config);
    log.info('using agent backend', { backend: backend.name });
  } catch (err) {
    const msg = `backend resolution failed: ${String(err)}`;
    log.error(msg);
    return { issue_id: issue.id, reason: 'error', error: msg };
  }

  // Resolved config for this backend
  const backendCfg = config.agents[backend.name] ?? config.agents['default'];
  if (!backendCfg) {
    const msg = `no backend config found for "${backend.name}"`;
    log.error(msg);
    return { issue_id: issue.id, reason: 'error', error: msg };
  }

  // -----------------------------------------------------------------------
  // 1. Create / reuse workspace
  // -----------------------------------------------------------------------
  log.info('preparing workspace');
  let workspace;
  try {
    workspace = await workspaceManager.createForIssue(issue.identifier);
  } catch (err) {
    const msg = `workspace preparation failed: ${String(err)}`;
    log.error(msg);
    return { issue_id: issue.id, reason: 'error', error: msg };
  }

  if (signal.aborted) return { issue_id: issue.id, reason: 'cancelled' };

  // -----------------------------------------------------------------------
  // 2. before_run hook
  // -----------------------------------------------------------------------
  if (config.hooks.before_run) {
    log.info('running before_run hook');
    const result = await runHook(
      config.hooks.before_run,
      workspace.path,
      config.hooks.timeout_ms,
      'before_run',
    );
    if (!result.success) {
      const msg = 'before_run hook failed';
      log.error(msg);
      await runAfterRunHook(config, workspace.path, log);
      return { issue_id: issue.id, reason: 'error', error: msg };
    }
  }

  if (signal.aborted) {
    await runAfterRunHook(config, workspace.path, log);
    return { issue_id: issue.id, reason: 'cancelled' };
  }

  // -----------------------------------------------------------------------
  // 3. Start backend session
  // -----------------------------------------------------------------------
  log.info('starting agent session', { backend: backend.name });
  const backendOpts: BackendStartOptions = {
    workspacePath: workspace.path,
    issue,
    config: backendCfg,
    linearClient: trackerClient,
    onEvent: (ev) => opts.onEvent(issue.id, ev),
  };

  let session;
  try {
    session = await backend.startSession(backendOpts);
  } catch (err) {
    const msg = `agent session startup failed: ${String(err)}`;
    log.error(msg);
    await runAfterRunHook(config, workspace.path, log);
    return { issue_id: issue.id, reason: 'error', error: msg };
  }

  if (signal.aborted) {
    backend.stopSession(session);
    await runAfterRunHook(config, workspace.path, log);
    return { issue_id: issue.id, reason: 'cancelled' };
  }

  // -----------------------------------------------------------------------
  // 4. Turn loop
  // -----------------------------------------------------------------------
  const maxTurns = config.agent.max_turns;
  let currentIssue = issue;
  let turnNumber = 1;
  let exitReason: WorkerResult['reason'] = 'normal';
  let exitError: string | undefined;

  while (true) {
    if (signal.aborted) { exitReason = 'cancelled'; break; }

    // Build prompt: full template on first turn, guidance on continuations (S7.1)
    let prompt: string;
    try {
      prompt = turnNumber === 1
        ? await buildPrompt(promptTemplate, currentIssue, attempt)
        : CONTINUATION_GUIDANCE;
    } catch (err) {
      const msg = `prompt rendering failed: ${String(err)}`;
      log.error(msg);
      exitReason = 'error'; exitError = msg; break;
    }

    log.info('running turn', { turn: turnNumber, max_turns: maxTurns, backend: backend.name });
    let turnOutcome: 'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout';
    try {
      turnOutcome = await backend.runTurn(session, prompt, currentIssue, backendOpts, signal);
    } catch (err) {
      const msg = `turn error: ${String(err)}`;
      log.error(msg);
      exitReason = 'error'; exitError = msg; break;
    }

    if (turnOutcome !== 'completed') {
      const msg = `turn ended with outcome=${turnOutcome}`;
      log.warn(msg);
      exitReason = 'error'; exitError = msg; break;
    }

    // Re-fetch issue state to decide whether to continue (S7.1, S16.5)
    let refreshed: Array<Pick<Issue, 'id' | 'identifier' | 'state'>>;
    try {
      refreshed = await trackerClient.fetchIssueStatesByIds([issue.id]);
    } catch (err) {
      const msg = `issue state refresh failed: ${String(err)}`;
      log.error(msg);
      exitReason = 'error'; exitError = msg; break;
    }

    const updatedState = refreshed.find((i) => i.id === issue.id);
    if (updatedState) currentIssue = { ...currentIssue, state: updatedState.state };

    const activeStates = config.tracker.active_states.map((s) => s.toLowerCase());
    if (!activeStates.includes(currentIssue.state.toLowerCase())) {
      log.info('issue no longer active after turn — stopping', { state: currentIssue.state });
      break;
    }

    if (turnNumber >= maxTurns) {
      log.info('max turns reached', { max_turns: maxTurns });
      break;
    }

    turnNumber += 1;
  }

  // -----------------------------------------------------------------------
  // 5. Stop session + run after_run hook (always, S9.4)
  // -----------------------------------------------------------------------
  backend.stopSession(session);
  await runAfterRunHook(config, workspace.path, log);

  return exitError
    ? { issue_id: issue.id, reason: exitReason, error: exitError }
    : { issue_id: issue.id, reason: exitReason };
}

// ---------------------------------------------------------------------------
// Helper: after_run hook (failure is logged and ignored, S9.4)
// ---------------------------------------------------------------------------

async function runAfterRunHook(
  config: ServiceConfig,
  workspacePath: string,
  log: ReturnType<typeof logger.child>,
): Promise<void> {
  if (!config.hooks.after_run) return;
  try {
    const result = await runHook(
      config.hooks.after_run,
      workspacePath,
      config.hooks.timeout_ms,
      'after_run',
    );
    if (!result.success) log.warn('after_run hook failed — ignored');
  } catch (err) {
    log.warn('after_run hook threw — ignored', { error: String(err) });
  }
}
