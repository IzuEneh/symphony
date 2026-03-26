/**
 * OrchestratorState helpers (S4.1.8).
 *
 * Provides pure factory and mutation helpers for the single authoritative
 * in-memory state owned by the orchestrator.  Nothing in this module
 * spawns workers or fires timers; those side effects live in orchestrator.ts.
 */

import type {
  OrchestratorState,
  RunningEntry,
  CodexTotals,
  LiveSession,
  WorkerEvent,
  Issue,
} from '../types.js';

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createInitialState(
  pollIntervalMs: number,
  maxConcurrentAgents: number,
): OrchestratorState {
  return {
    poll_interval_ms: pollIntervalMs,
    max_concurrent_agents: maxConcurrentAgents,
    running: new Map(),
    claimed: new Set(),
    retry_attempts: new Map(),
    completed: new Set(),
    codex_totals: {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      seconds_running: 0,
    },
    codex_rate_limits: null,
  };
}

// ---------------------------------------------------------------------------
// Running entry management
// ---------------------------------------------------------------------------

export function addRunningEntry(
  state: OrchestratorState,
  entry: RunningEntry,
): void {
  state.running.set(entry.issue_id, entry);
  state.claimed.add(entry.issue_id);
}

export function removeRunningEntry(
  state: OrchestratorState,
  issueId: string,
): RunningEntry | null {
  const entry = state.running.get(issueId) ?? null;
  if (entry) {
    state.running.delete(issueId);
    // Add elapsed seconds from this session to cumulative totals
    const elapsedMs = Date.now() - entry.started_at.getTime();
    state.codex_totals.seconds_running += elapsedMs / 1000;
  }
  return entry;
}

export function updateRunningIssue(
  state: OrchestratorState,
  issueId: string,
  issue: Issue,
): void {
  const entry = state.running.get(issueId);
  if (entry) entry.issue = issue;
}

export function updateRunningSession(
  state: OrchestratorState,
  issueId: string,
  session: LiveSession,
): void {
  const entry = state.running.get(issueId);
  if (entry) entry.session = session;
}

// ---------------------------------------------------------------------------
// Token + rate-limit accumulation
// ---------------------------------------------------------------------------

/**
 * Apply a WorkerEvent's usage deltas to the global codex_totals.
 * The deltas are already computed relative to last-reported totals in
 * app-server.ts; here we just accumulate them.
 */
export function applyWorkerEvent(
  state: OrchestratorState,
  issueId: string,
  event: WorkerEvent,
): void {
  const entry = state.running.get(issueId);
  if (!entry) return;

  // If the event carries a live_session snapshot, use it as the source of truth.
  // This is how all backends (Codex, Shell, future) propagate session state.
  if (event.live_session) {
    entry.session = { ...event.live_session };
  } else if (entry.session) {
    // Legacy path: update individual fields from event metadata
    entry.session.last_codex_event = event.event;
    entry.session.last_codex_timestamp = event.timestamp;
    if (event.message) entry.session.last_codex_message = event.message;
    if (event.codex_app_server_pid) {
      entry.session.codex_app_server_pid = event.codex_app_server_pid;
    }
  }

  // Accumulate absolute token totals when the event carries session-level usage
  if (event.usage && entry.session) {
    const s = entry.session;
    // Deltas relative to last reported totals are already applied in app-server.ts.
    // Here we just sync the totals from the live session to the global aggregate.
    const deltaIn = Math.max(0, event.usage.input_tokens - s.last_reported_input_tokens);
    const deltaOut = Math.max(0, event.usage.output_tokens - s.last_reported_output_tokens);
    const deltaTotal = Math.max(0, event.usage.total_tokens - s.last_reported_total_tokens);

    state.codex_totals.input_tokens += deltaIn;
    state.codex_totals.output_tokens += deltaOut;
    state.codex_totals.total_tokens += deltaTotal;

    s.last_reported_input_tokens = event.usage.input_tokens;
    s.last_reported_output_tokens = event.usage.output_tokens;
    s.last_reported_total_tokens = event.usage.total_tokens;
    s.codex_input_tokens = event.usage.input_tokens;
    s.codex_output_tokens = event.usage.output_tokens;
    s.codex_total_tokens = event.usage.total_tokens;
  }

  if (event.rate_limits != null) {
    state.codex_rate_limits = event.rate_limits;
  }
}

// ---------------------------------------------------------------------------
// Claim management
// ---------------------------------------------------------------------------

export function releaseClaim(state: OrchestratorState, issueId: string): void {
  state.claimed.delete(issueId);
  state.retry_attempts.delete(issueId);
}

export function markCompleted(state: OrchestratorState, issueId: string): void {
  state.completed.add(issueId);
}

// ---------------------------------------------------------------------------
// Snapshot helpers (for HTTP API)
// ---------------------------------------------------------------------------

/**
 * Compute the live seconds_running total including active sessions.
 */
export function computeLiveSecondsRunning(state: OrchestratorState): number {
  const now = Date.now();
  let live = state.codex_totals.seconds_running;
  for (const entry of state.running.values()) {
    live += (now - entry.started_at.getTime()) / 1000;
  }
  return live;
}
