/**
 * Dispatch logic tests (S17.4)
 */

import { describe, it, expect } from 'vitest';
import { isEligible, sortForDispatch, availableGlobalSlots } from '../../src/orchestrator/dispatch.js';
import type { Issue, OrchestratorState, ServiceConfig } from '../../src/types.js';

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-1',
    identifier: 'MT-1',
    title: 'Test',
    description: null,
    priority: null,
    state: 'Todo',
    branch_name: null,
    url: null,
    labels: [],
    blocked_by: [],
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: null,
    ...overrides,
  };
}

function makeState(overrides: Partial<OrchestratorState> = {}): OrchestratorState {
  return {
    poll_interval_ms: 30000,
    max_concurrent_agents: 10,
    running: new Map(),
    claimed: new Set(),
    retry_attempts: new Map(),
    completed: new Set(),
    codex_totals: { input_tokens: 0, output_tokens: 0, total_tokens: 0, seconds_running: 0 },
    codex_rate_limits: null,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ServiceConfig> = {}): ServiceConfig {
  return {
    tracker: {
      kind: 'linear',
      endpoint: 'https://api.linear.app/graphql',
      api_key: 'test',
      project_slug: 'test',
      active_states: ['Todo', 'In Progress'],
      terminal_states: ['Done', 'Cancelled', 'Canceled', 'Duplicate', 'Closed'],
    },
    polling: { interval_ms: 30000 },
    workspace: { root: '/tmp/ws' },
    hooks: { after_create: null, before_run: null, after_run: null, before_remove: null, timeout_ms: 60000 },
    agent: {
      max_concurrent_agents: 10,
      max_turns: 20,
      max_retry_backoff_ms: 300000,
      max_concurrent_agents_by_state: {},
    },
    codex: {
      command: 'codex app-server',
      approval_policy: 'never',
      thread_sandbox: 'workspaceWrite',
      turn_sandbox_policy: {},
      turn_timeout_ms: 3600000,
      read_timeout_ms: 5000,
      stall_timeout_ms: 300000,
    },
    server: { port: null },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// isEligible
// ---------------------------------------------------------------------------

describe('isEligible', () => {
  it('accepts a basic eligible issue', () => {
    expect(isEligible(makeIssue(), makeState(), makeConfig())).toBe(true);
  });

  it('rejects when missing id', () => {
    expect(isEligible(makeIssue({ id: '' }), makeState(), makeConfig())).toBe(false);
  });

  it('rejects when state is not in active_states', () => {
    const issue = makeIssue({ state: 'Done' });
    expect(isEligible(issue, makeState(), makeConfig())).toBe(false);
  });

  it('rejects when state is in terminal_states', () => {
    const issue = makeIssue({ state: 'Cancelled' });
    expect(isEligible(issue, makeState(), makeConfig())).toBe(false);
  });

  it('rejects when already running', () => {
    const state = makeState();
    state.running.set('issue-1', {} as any);
    expect(isEligible(makeIssue(), state, makeConfig())).toBe(false);
  });

  it('rejects when already claimed', () => {
    const state = makeState();
    state.claimed.add('issue-1');
    expect(isEligible(makeIssue(), state, makeConfig())).toBe(false);
  });

  it('rejects when no global slots available', () => {
    const state = makeState();
    const cfg = makeConfig({ agent: { max_concurrent_agents: 0, max_turns: 20, max_retry_backoff_ms: 300000, max_concurrent_agents_by_state: {} } });
    expect(isEligible(makeIssue(), state, cfg)).toBe(false);
  });

  it('rejects Todo issue with non-terminal blocker', () => {
    const issue = makeIssue({
      state: 'Todo',
      blocked_by: [{ id: 'b-1', identifier: 'MT-0', state: 'In Progress' }],
    });
    expect(isEligible(issue, makeState(), makeConfig())).toBe(false);
  });

  it('accepts Todo issue with terminal blocker', () => {
    const issue = makeIssue({
      state: 'Todo',
      blocked_by: [{ id: 'b-1', identifier: 'MT-0', state: 'Done' }],
    });
    expect(isEligible(issue, makeState(), makeConfig())).toBe(true);
  });

  it('accepts Todo issue with null blocker state', () => {
    // Blocker state null: treated as non-terminal (conservative — can't dispatch)
    const issue = makeIssue({
      state: 'Todo',
      blocked_by: [{ id: 'b-1', identifier: 'MT-0', state: null }],
    });
    // null state is neither in terminal set — should be blocked
    expect(isEligible(issue, makeState(), makeConfig())).toBe(false);
  });

  it('handles state comparison case-insensitively', () => {
    const issue = makeIssue({ state: 'in progress' });
    expect(isEligible(issue, makeState(), makeConfig())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sortForDispatch
// ---------------------------------------------------------------------------

describe('sortForDispatch', () => {
  it('sorts by priority ascending (null last)', () => {
    const issues = [
      makeIssue({ id: 'a', identifier: 'A', priority: null }),
      makeIssue({ id: 'b', identifier: 'B', priority: 2 }),
      makeIssue({ id: 'c', identifier: 'C', priority: 1 }),
    ];
    const sorted = sortForDispatch(issues);
    expect(sorted.map((i) => i.priority)).toEqual([1, 2, null]);
  });

  it('sorts by created_at oldest first as tiebreaker', () => {
    const issues = [
      makeIssue({ id: 'a', identifier: 'A', priority: 1, created_at: new Date('2026-01-03') }),
      makeIssue({ id: 'b', identifier: 'B', priority: 1, created_at: new Date('2026-01-01') }),
    ];
    const sorted = sortForDispatch(issues);
    expect(sorted[0].identifier).toBe('B');
  });

  it('uses identifier as final lexicographic tiebreaker', () => {
    const time = new Date('2026-01-01');
    const issues = [
      makeIssue({ id: 'b', identifier: 'MT-2', priority: 1, created_at: time }),
      makeIssue({ id: 'a', identifier: 'MT-1', priority: 1, created_at: time }),
    ];
    const sorted = sortForDispatch(issues);
    expect(sorted[0].identifier).toBe('MT-1');
  });

  it('does not mutate the input array', () => {
    const issues = [
      makeIssue({ id: 'b', identifier: 'B', priority: 2 }),
      makeIssue({ id: 'a', identifier: 'A', priority: 1 }),
    ];
    const copy = [...issues];
    sortForDispatch(issues);
    expect(issues).toEqual(copy);
  });
});

// ---------------------------------------------------------------------------
// availableGlobalSlots
// ---------------------------------------------------------------------------

describe('availableGlobalSlots', () => {
  it('returns max_concurrent_agents when nothing is running', () => {
    expect(availableGlobalSlots(makeState(), makeConfig())).toBe(10);
  });

  it('decrements by running count', () => {
    const state = makeState();
    state.running.set('x', {} as any);
    state.running.set('y', {} as any);
    expect(availableGlobalSlots(state, makeConfig())).toBe(8);
  });

  it('returns 0 when at capacity', () => {
    const cfg = makeConfig({ agent: { max_concurrent_agents: 2, max_turns: 20, max_retry_backoff_ms: 300000, max_concurrent_agents_by_state: {} } });
    const state = makeState();
    state.running.set('a', {} as any);
    state.running.set('b', {} as any);
    expect(availableGlobalSlots(state, cfg)).toBe(0);
  });
});
