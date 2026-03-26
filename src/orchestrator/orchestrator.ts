/**
 * Orchestrator (S8.1–S8.5, S16.1–S16.6).
 *
 * Single authoritative coordinator for issue dispatch, retry, and reconciliation.
 * Owns the poll loop and all in-memory orchestrator state.
 *
 * State is mutated only here; dispatch.ts and retry.ts are pure helpers.
 */

import { logger } from '../logger.js';
import type {
  OrchestratorState,
  Issue,
  RunningEntry,
  WorkerEvent,
  ServiceConfig,
} from '../types.js';
import type { TrackerClient } from '../tracker/client.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { validateConfig, getConfig, getWorkflow } from '../config/store.js';
import {
  createInitialState,
  addRunningEntry,
  removeRunningEntry,
  releaseClaim,
  markCompleted,
  applyWorkerEvent,
  updateRunningIssue,
} from './state.js';
import { isEligible, sortForDispatch, availableGlobalSlots } from './dispatch.js';
import { scheduleRetry, cancelRetry, nextAttempt, computeRetryDelay } from './retry.js';
import { runAgentAttempt } from '../agent/runner.js';

export type OrchestratorObserver = (state: OrchestratorState) => void;

export class Orchestrator {
  private state!: OrchestratorState;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private immediateRefreshPending = false;
  private observers: OrchestratorObserver[] = [];

  constructor(
    private readonly trackerClient: TrackerClient,
    private readonly workspaceManager: WorkspaceManager,
  ) {}

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    const cfg = getConfig();
    this.state = createInitialState(cfg.polling.interval_ms, cfg.agent.max_concurrent_agents);
    this.running = true;

    // Startup terminal workspace cleanup (S8.6)
    await this.startupTerminalCleanup();

    // Immediate first tick
    this.scheduleNextTick(0);
    logger.info('orchestrator started');
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    // Abort all running workers
    for (const entry of this.state.running.values()) {
      entry.abort_controller.abort();
    }
    logger.info('orchestrator stopped');
  }

  /** Request an immediate extra poll cycle (idempotent, coalesced) */
  requestImmediateRefresh(): boolean {
    if (this.immediateRefreshPending) return false; // coalesced
    this.immediateRefreshPending = true;
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.scheduleNextTick(0);
    return true;
  }

  addObserver(fn: OrchestratorObserver): void {
    this.observers.push(fn);
  }

  getState(): OrchestratorState {
    return this.state;
  }

  // -------------------------------------------------------------------------
  // Poll tick (S16.2)
  // -------------------------------------------------------------------------

  private scheduleNextTick(delayMs: number): void {
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.immediateRefreshPending = false;
      this.tick().catch((err) => {
        logger.error('poll tick threw unexpectedly', { error: String(err) });
      }).finally(() => {
        if (this.running) {
          const interval = this.state.poll_interval_ms;
          this.scheduleNextTick(interval);
        }
      });
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (!this.running) return;

    // 1. Reconcile running issues
    await this.reconcileRunningIssues();

    // 2. Re-apply config from store (dynamic reload)
    const cfg = getConfig();
    this.state.poll_interval_ms = cfg.polling.interval_ms;
    this.state.max_concurrent_agents = cfg.agent.max_concurrent_agents;

    // 3. Dispatch preflight validation (S6.3)
    const validationError = validateConfig();
    if (validationError) {
      logger.error('dispatch validation failed — skipping dispatch', {
        error: validationError.message,
      });
      this.notifyObservers();
      return;
    }

    // 4. Fetch candidates
    let candidates: Issue[];
    try {
      candidates = await this.trackerClient.fetchCandidateIssues();
    } catch (err) {
      logger.error('candidate fetch failed — skipping dispatch', { error: String(err) });
      this.notifyObservers();
      return;
    }

    // 5. Sort and dispatch
    const sorted = sortForDispatch(candidates);
    for (const issue of sorted) {
      if (availableGlobalSlots(this.state, cfg) <= 0) break;
      if (!isEligible(issue, this.state, cfg)) continue;
      this.dispatchIssue(issue, null, cfg);
    }

    this.notifyObservers();
  }

  // -------------------------------------------------------------------------
  // Dispatch (S16.4)
  // -------------------------------------------------------------------------

  private dispatchIssue(issue: Issue, attempt: number | null, cfg: ServiceConfig): void {
    const abortController = new AbortController();
    const entry: RunningEntry = {
      issue_id: issue.id,
      identifier: issue.identifier,
      issue,
      session: null,
      retry_attempt: attempt,
      started_at: new Date(),
      // Resolve the backend name and stall timeout for this issue now so the
      // orchestrator doesn't need to re-resolve it on every reconcile tick.
      backend_name: resolveBackendNameForEntry(issue, cfg),
      effective_stall_timeout_ms: resolveStallTimeout(issue, cfg),
      abort_controller: abortController,
    };

    addRunningEntry(this.state, entry);

    const log = logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });
    log.info('dispatching issue', { attempt: attempt ?? 'first' });

    // Spawn the worker promise (not awaited — runs in background)
    runAgentAttempt({
      issue,
      attempt,
      config: cfg,
      workspaceManager: this.workspaceManager,
      trackerClient: this.trackerClient,
      promptTemplate: getWorkflow().prompt_template,
      onEvent: (issueId, event) => this.onWorkerEvent(issueId, event),
      signal: abortController.signal,
    })
      .then((result) => this.onWorkerExit(result.issue_id, result.reason, result.error))
      .catch((err) => {
        log.error('worker promise threw', { error: String(err) });
        this.onWorkerExit(issue.id, 'error', String(err));
      });
  }

  // -------------------------------------------------------------------------
  // Worker event handler (S7.3)
  // -------------------------------------------------------------------------

  private onWorkerEvent(issueId: string, event: WorkerEvent): void {
    applyWorkerEvent(this.state, issueId, event);
    this.notifyObservers();
  }

  // -------------------------------------------------------------------------
  // Worker exit handler (S16.6)
  // -------------------------------------------------------------------------

  private onWorkerExit(
    issueId: string,
    reason: 'normal' | 'error' | 'cancelled',
    error?: string,
  ): void {
    const entry = removeRunningEntry(this.state, issueId);
    if (!entry) return;

    const log = logger.child({ issue_id: issueId, issue_identifier: entry.identifier });
    log.info('worker exited', { reason, error: error ?? null });

    const cfg = getConfig();

    if (reason === 'normal' || reason === 'cancelled') {
      // Normal exit: schedule continuation retry (S8.4, S16.6)
      markCompleted(this.state, issueId);
      scheduleRetry(this.state, {
        issueId,
        identifier: entry.identifier,
        attempt: 1,
        delayType: 'continuation',
        maxRetryBackoffMs: cfg.agent.max_retry_backoff_ms,
        onFire: (id, attempt) => this.onRetryTimer(id, attempt),
      });
    } else {
      // Abnormal exit: exponential backoff retry
      const nextAtt = nextAttempt(entry.retry_attempt);
      scheduleRetry(this.state, {
        issueId,
        identifier: entry.identifier,
        attempt: nextAtt,
        delayType: 'failure',
        error,
        maxRetryBackoffMs: cfg.agent.max_retry_backoff_ms,
        onFire: (id, attempt) => this.onRetryTimer(id, attempt),
      });
    }

    this.notifyObservers();
  }

  // -------------------------------------------------------------------------
  // Retry timer handler (S16.6 on_retry_timer)
  // -------------------------------------------------------------------------

  private async onRetryTimer(issueId: string, attempt: number): Promise<void> {
    const retryEntry = this.state.retry_attempts.get(issueId);
    // Already removed by the setTimeout wrapper; check claimed
    if (!this.state.claimed.has(issueId)) return;

    const cfg = getConfig();
    let candidates: Issue[];
    try {
      candidates = await this.trackerClient.fetchCandidateIssues();
    } catch (err) {
      logger.error('retry poll failed — requeuing', { issue_id: issueId, error: String(err) });
      const identifier = retryEntry?.identifier ?? issueId;
      scheduleRetry(this.state, {
        issueId,
        identifier,
        attempt: attempt + 1,
        delayType: 'failure',
        error: 'retry poll failed',
        maxRetryBackoffMs: cfg.agent.max_retry_backoff_ms,
        onFire: (id, att) => this.onRetryTimer(id, att),
      });
      return;
    }

    const issue = candidates.find((c) => c.id === issueId) ?? null;

    if (!issue) {
      // No longer a candidate — release claim
      releaseClaim(this.state, issueId);
      logger.info('retry: issue not found in candidates — releasing claim', { issue_id: issueId });
      this.notifyObservers();
      return;
    }

    // Check active eligibility (state check — don't re-run full isEligible since we don't want
    // slot-check to block; handle slot exhaustion as a special requeue case)
    const activeSet = new Set(cfg.tracker.active_states.map((s) => s.toLowerCase()));
    if (!activeSet.has(issue.state.toLowerCase())) {
      releaseClaim(this.state, issueId);
      logger.info('retry: issue no longer active — releasing claim', {
        issue_id: issueId,
        state: issue.state,
      });
      this.notifyObservers();
      return;
    }

    // Check global slots
    if (availableGlobalSlots(this.state, cfg) <= 0) {
      // Requeue with explicit error (S8.4)
      logger.info('retry: no slots available — requeuing', { issue_id: issueId });
      scheduleRetry(this.state, {
        issueId,
        identifier: issue.identifier,
        attempt: attempt + 1,
        delayType: 'failure',
        error: 'no available orchestrator slots',
        maxRetryBackoffMs: cfg.agent.max_retry_backoff_ms,
        onFire: (id, att) => this.onRetryTimer(id, att),
      });
      this.notifyObservers();
      return;
    }

    // Dispatch
    this.dispatchIssue(issue, attempt, cfg);
    this.notifyObservers();
  }

  // -------------------------------------------------------------------------
  // Reconciliation (S8.5, S16.3)
  // -------------------------------------------------------------------------

  private async reconcileRunningIssues(): Promise<void> {
    const cfg = getConfig();

    // Part A: Stall detection — per-entry timeout (each backend can differ)
    {
      const now = Date.now();
      for (const [issueId, entry] of this.state.running) {
        if (entry.effective_stall_timeout_ms <= 0) continue; // disabled for this backend
        const lastEvent = entry.session?.last_codex_timestamp;
        const refTime = lastEvent ? lastEvent.getTime() : entry.started_at.getTime();
        const elapsed = now - refTime;
        if (elapsed > entry.effective_stall_timeout_ms) {
          logger.warn('stall detected — terminating worker', {
            issue_id: issueId,
            issue_identifier: entry.identifier,
            backend: entry.backend_name,
            elapsed_ms: elapsed,
          });
          entry.abort_controller.abort();
        }
      }
    }

    // Part B: Tracker state refresh
    const runningIds = [...this.state.running.keys()];
    if (runningIds.length === 0) return;

    let refreshed: Array<Pick<Issue, 'id' | 'identifier' | 'state'>>;
    try {
      refreshed = await this.trackerClient.fetchIssueStatesByIds(runningIds);
    } catch (err) {
      logger.warn('state refresh failed — keeping workers running', { error: String(err) });
      return;
    }

    const terminalSet = new Set(cfg.tracker.terminal_states.map((s) => s.toLowerCase()));
    const activeSet = new Set(cfg.tracker.active_states.map((s) => s.toLowerCase()));

    for (const refreshedIssue of refreshed) {
      const stateLower = refreshedIssue.state.toLowerCase();
      const entry = this.state.running.get(refreshedIssue.id);
      if (!entry) continue;

      if (terminalSet.has(stateLower)) {
        logger.info('reconciliation: terminal state — stopping worker and cleaning workspace', {
          issue_id: refreshedIssue.id,
          issue_identifier: refreshedIssue.identifier,
          state: refreshedIssue.state,
        });
        entry.abort_controller.abort();
        // Clean workspace asynchronously — don't block reconciliation
        this.workspaceManager
          .removeWorkspace(this.workspaceManager.getWorkspacePath(refreshedIssue.identifier))
          .catch((err) =>
            logger.error('workspace cleanup failed during reconciliation', { error: String(err) }),
          );
      } else if (activeSet.has(stateLower)) {
        // Still active: update snapshot
        updateRunningIssue(this.state, refreshedIssue.id, {
          ...entry.issue,
          state: refreshedIssue.state,
        });
      } else {
        // Non-active, non-terminal: stop without cleanup
        logger.info('reconciliation: non-active state — stopping worker (no cleanup)', {
          issue_id: refreshedIssue.id,
          issue_identifier: refreshedIssue.identifier,
          state: refreshedIssue.state,
        });
        entry.abort_controller.abort();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Startup terminal cleanup (S8.6)
  // -------------------------------------------------------------------------

  private async startupTerminalCleanup(): Promise<void> {
    const cfg = getConfig();
    try {
      const terminalIssues = await this.trackerClient.fetchIssuesByStates(
        cfg.tracker.terminal_states,
      );
      for (const issue of terminalIssues) {
        const wsPath = this.workspaceManager.getWorkspacePath(issue.identifier);
        await this.workspaceManager
          .removeWorkspace(wsPath)
          .catch((err) =>
            logger.warn('startup cleanup: workspace removal failed', {
              issue_identifier: issue.identifier,
              error: String(err),
            }),
          );
      }
      logger.info('startup terminal cleanup complete', { count: terminalIssues.length });
    } catch (err) {
      logger.warn('startup terminal cleanup failed — continuing', { error: String(err) });
    }
  }

  // -------------------------------------------------------------------------
  // Observers
  // -------------------------------------------------------------------------

  private notifyObservers(): void {
    for (const fn of this.observers) {
      try {
        fn(this.state);
      } catch {
        // Observer errors must not crash the orchestrator
      }
    }
  }
}


// ---------------------------------------------------------------------------
// Module-level helpers (not methods — no this required)
// ---------------------------------------------------------------------------

/**
 * Determine the backend name that will handle this issue, without constructing
 * the backend.  Mirrors registry.resolveBackend() but returns just the name.
 */
function resolveBackendNameForEntry(issue: Issue, cfg: ServiceConfig): string {
  const routing = cfg.agent_routing;
  const agents = cfg.agents;

  for (const label of issue.labels) {
    const mapped = routing.by_label[label];
    if (mapped && agents[mapped]) return mapped;
  }
  const stateRouted = routing.by_state[issue.state.toLowerCase()];
  if (stateRouted && agents[stateRouted]) return stateRouted;
  if (agents[routing.default]) return routing.default;
  return Object.keys(agents)[0] ?? 'default';
}

/** Return the stall_timeout_ms for the backend that will handle this issue. */
function resolveStallTimeout(issue: Issue, cfg: ServiceConfig): number {
  const name = resolveBackendNameForEntry(issue, cfg);
  const backendCfg = cfg.agents[name] ?? cfg.agents['default'];
  return backendCfg?.stall_timeout_ms ?? 0;
}