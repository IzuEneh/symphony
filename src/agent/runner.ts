/**
 * Agent runner (S10.7, S16.5).
 *
 * Orchestrates the per-issue work:
 *   1. Create/reuse workspace.
 *   2. Run before_run hook.
 *   3. Start Codex session.
 *   4. Turn loop: render prompt → run turn → check issue state → continue or exit.
 *   5. Always run after_run hook.
 *   6. Report WorkerResult to orchestrator.
 *
 * The agent runner is the unit of work for one run attempt.
 * The orchestrator calls this and handles retry on failure.
 */

import { logger } from '../logger.js';
import type {
  Issue,
  WorkerResult,
  WorkerEvent,
  ServiceConfig,
} from '../types.js';
import { SymphonyError } from '../types.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { runHook } from '../workspace/hooks.js';
import { buildPrompt } from '../prompt/builder.js';
import {
  startSession,
  runTurn,
  stopSession,
  type CodexSessionOptions,
} from '../codex/app-server.js';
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
  /** Called for every WorkerEvent from the Codex session */
  onEvent: (issueId: string, event: WorkerEvent) => void;
  /** AbortSignal — when aborted, the runner should exit cleanly */
  signal: AbortSignal;
}

/**
 * Run one attempt for an issue.
 *
 * Returns a WorkerResult indicating normal or error exit.
 * Does NOT throw; all errors are captured in WorkerResult.error.
 */
export async function runAgentAttempt(opts: RunnerOptions): Promise<WorkerResult> {
  const { issue, attempt, config, workspaceManager, trackerClient, promptTemplate, signal } = opts;
  const log = logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });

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

  if (signal.aborted) {
    return { issue_id: issue.id, reason: 'cancelled' };
  }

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
      // after_run is still run (spec S9.4 says after each attempt)
      await runAfterRunHook(config, workspace.path, log);
      return { issue_id: issue.id, reason: 'error', error: msg };
    }
  }

  if (signal.aborted) {
    await runAfterRunHook(config, workspace.path, log);
    return { issue_id: issue.id, reason: 'cancelled' };
  }

  // -----------------------------------------------------------------------
  // 3. Start Codex session
  // -----------------------------------------------------------------------
  log.info('starting codex session');
  const sessionOpts: CodexSessionOptions = {
    workspacePath: workspace.path,
    codexConfig: config.codex,
    linearClient: trackerClient,
    onEvent: (ev) => opts.onEvent(issue.id, ev),
    issue,
  };

  let session;
  try {
    session = await startSession(sessionOpts);
  } catch (err) {
    const msg = `codex session startup failed: ${String(err)}`;
    log.error(msg);
    await runAfterRunHook(config, workspace.path, log);
    return { issue_id: issue.id, reason: 'error', error: msg };
  }

  if (signal.aborted) {
    stopSession(session);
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
    if (signal.aborted) {
      exitReason = 'cancelled';
      break;
    }

    // Build prompt: full template on first turn, guidance on continuations (S7.1)
    let prompt: string;
    try {
      if (turnNumber === 1) {
        prompt = await buildPrompt(promptTemplate, currentIssue, attempt);
      } else {
        prompt = CONTINUATION_GUIDANCE;
      }
    } catch (err) {
      const msg = `prompt rendering failed: ${String(err)}`;
      log.error(msg);
      exitReason = 'error';
      exitError = msg;
      break;
    }

    log.info('running turn', { turn: turnNumber, max_turns: maxTurns });
    let turnResult: 'completed' | 'failed' | 'cancelled' | 'input_required' | 'timeout';
    try {
      turnResult = await runTurn(session, prompt, currentIssue, sessionOpts);
    } catch (err) {
      const msg = `turn error: ${String(err)}`;
      log.error(msg);
      exitReason = 'error';
      exitError = msg;
      break;
    }

    if (turnResult !== 'completed') {
      const msg = `turn ended with result=${turnResult}`;
      log.warn(msg);
      // turn_input_required is a hard fail (S10.5)
      exitReason = 'error';
      exitError = msg;
      break;
    }

    // Re-fetch issue state to decide whether to continue (S7.1, S16.5)
    let refreshed: Array<Pick<Issue, 'id' | 'identifier' | 'state'>>;
    try {
      refreshed = await trackerClient.fetchIssueStatesByIds([issue.id]);
    } catch (err) {
      const msg = `issue state refresh failed: ${String(err)}`;
      log.error(msg);
      exitReason = 'error';
      exitError = msg;
      break;
    }

    const updatedState = refreshed.find((i) => i.id === issue.id);
    if (updatedState) {
      currentIssue = { ...currentIssue, state: updatedState.state };
    }

    const activeStates = config.tracker.active_states.map((s) => s.toLowerCase());
    const isStillActive = activeStates.includes(currentIssue.state.toLowerCase());

    if (!isStillActive) {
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
  stopSession(session);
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
    if (!result.success) {
      log.warn('after_run hook failed — ignored');
    }
  } catch (err) {
    log.warn('after_run hook threw — ignored', { error: String(err) });
  }
}
