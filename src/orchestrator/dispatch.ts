/**
 * Dispatch eligibility and sorting (S8.2, S8.3).
 *
 * Pure functions — no side effects, no state mutation.
 * The orchestrator calls these to decide which issues to dispatch.
 */

import type { Issue, OrchestratorState } from '../types.js';
import type { ServiceConfig } from '../types.js';

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

/**
 * Returns true when an issue is eligible to be dispatched.
 *
 * Rules (S8.2):
 * 1. Has id, identifier, title, state.
 * 2. State is in active_states and NOT in terminal_states (case-insensitive).
 * 3. Not already in running.
 * 4. Not already in claimed.
 * 5. Global concurrency slots available.
 * 6. Per-state concurrency slots available.
 * 7. Blocker rule for "todo" state.
 */
export function isEligible(
  issue: Issue,
  state: OrchestratorState,
  config: ServiceConfig,
): boolean {
  // 1. Required fields
  if (!issue.id || !issue.identifier || !issue.title || !issue.state) return false;

  const issueLower = issue.state.toLowerCase();

  // 2. State membership (case-insensitive)
  const activeSet = new Set(config.tracker.active_states.map((s) => s.toLowerCase()));
  const terminalSet = new Set(config.tracker.terminal_states.map((s) => s.toLowerCase()));
  if (!activeSet.has(issueLower)) return false;
  if (terminalSet.has(issueLower)) return false;

  // 3. Not running
  if (state.running.has(issue.id)) return false;

  // 4. Not claimed
  if (state.claimed.has(issue.id)) return false;

  // 5. Global slots
  if (availableGlobalSlots(state, config) <= 0) return false;

  // 6. Per-state slots
  if (!hasPerStateSlot(issue.state, state, config)) return false;

  // 7. Blocker rule for "todo" state (S8.2)
  if (issueLower === 'todo') {
    const terminalStatesLower = new Set(config.tracker.terminal_states.map((s) => s.toLowerCase()));
    const hasNonTerminalBlocker = issue.blocked_by.some(
      // null state means unknown — treat as non-terminal (conservative)
      (b) => b.state === null || !terminalStatesLower.has(b.state.toLowerCase()),
    );
    if (hasNonTerminalBlocker) return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

/**
 * Sort issues for dispatch (S8.2):
 * 1. priority ascending (null sorts last)
 * 2. created_at oldest first (null sorts last)
 * 3. identifier lexicographic tie-breaker
 */
export function sortForDispatch(issues: Issue[]): Issue[] {
  return [...issues].sort((a, b) => {
    // Priority: lower numbers = higher priority; null sorts last
    const aPri = a.priority;
    const bPri = b.priority;
    if (aPri !== bPri) {
      if (aPri === null) return 1;
      if (bPri === null) return -1;
      return aPri - bPri;
    }

    // Created at: oldest first (null sorts last)
    const aTime = a.created_at?.getTime() ?? null;
    const bTime = b.created_at?.getTime() ?? null;
    if (aTime !== bTime) {
      if (aTime === null) return 1;
      if (bTime === null) return -1;
      return aTime - bTime;
    }

    // Identifier lexicographic tie-breaker
    return a.identifier.localeCompare(b.identifier);
  });
}

// ---------------------------------------------------------------------------
// Slot accounting (S8.3)
// ---------------------------------------------------------------------------

export function availableGlobalSlots(
  state: OrchestratorState,
  config: ServiceConfig,
): number {
  return Math.max(0, config.agent.max_concurrent_agents - state.running.size);
}

export function hasPerStateSlot(
  issueState: string,
  state: OrchestratorState,
  config: ServiceConfig,
): boolean {
  const normalized = issueState.toLowerCase();
  const cap = config.agent.max_concurrent_agents_by_state[normalized];
  if (cap === undefined) return true; // No per-state limit — falls back to global

  // Count running issues in this state
  let count = 0;
  for (const entry of state.running.values()) {
    if (entry.issue.state.toLowerCase() === normalized) count++;
  }
  return count < cap;
}
