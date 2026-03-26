/**
 * Retry queue tests (S17.4)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { computeRetryDelay, scheduleRetry, cancelRetry, nextAttempt } from '../../src/orchestrator/retry.js';
import type { OrchestratorState } from '../../src/types.js';

function makeState(): OrchestratorState {
  return {
    poll_interval_ms: 30000,
    max_concurrent_agents: 10,
    running: new Map(),
    claimed: new Set(),
    retry_attempts: new Map(),
    completed: new Set(),
    codex_totals: { input_tokens: 0, output_tokens: 0, total_tokens: 0, seconds_running: 0 },
    codex_rate_limits: null,
  };
}

describe('computeRetryDelay', () => {
  it('returns 1000ms for continuation', () => {
    expect(computeRetryDelay(1, 'continuation', 300000)).toBe(1000);
    expect(computeRetryDelay(5, 'continuation', 300000)).toBe(1000);
  });

  it('uses exponential backoff for failure', () => {
    expect(computeRetryDelay(1, 'failure', 300000)).toBe(10000);
    expect(computeRetryDelay(2, 'failure', 300000)).toBe(20000);
    expect(computeRetryDelay(3, 'failure', 300000)).toBe(40000);
    expect(computeRetryDelay(4, 'failure', 300000)).toBe(80000);
    expect(computeRetryDelay(5, 'failure', 300000)).toBe(160000);
  });

  it('caps at max_retry_backoff_ms', () => {
    const max = 300000;
    expect(computeRetryDelay(10, 'failure', max)).toBe(max);
    expect(computeRetryDelay(100, 'failure', max)).toBe(max);
  });

  it('caps at configured max even when max is small', () => {
    expect(computeRetryDelay(3, 'failure', 15000)).toBe(15000);
  });
});

describe('nextAttempt', () => {
  it('maps null to 1', () => {
    expect(nextAttempt(null)).toBe(1);
  });

  it('increments from n to n+1', () => {
    expect(nextAttempt(1)).toBe(2);
    expect(nextAttempt(4)).toBe(5);
  });
});

describe('scheduleRetry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stores RetryEntry in state', () => {
    const state = makeState();
    const onFire = vi.fn();
    scheduleRetry(state, {
      issueId: 'x',
      identifier: 'MT-1',
      attempt: 1,
      delayType: 'continuation',
      maxRetryBackoffMs: 300000,
      onFire,
    });
    expect(state.retry_attempts.has('x')).toBe(true);
    expect(state.claimed.has('x')).toBe(true);
    const entry = state.retry_attempts.get('x')!;
    expect(entry.attempt).toBe(1);
  });

  it('fires the callback after delay', () => {
    const state = makeState();
    const onFire = vi.fn();
    scheduleRetry(state, {
      issueId: 'x',
      identifier: 'MT-1',
      attempt: 1,
      delayType: 'continuation',
      maxRetryBackoffMs: 300000,
      onFire,
    });
    vi.advanceTimersByTime(1001);
    expect(onFire).toHaveBeenCalledWith('x', 1);
  });

  it('cancels existing timer before scheduling new one', () => {
    const state = makeState();
    const onFire1 = vi.fn();
    const onFire2 = vi.fn();
    scheduleRetry(state, { issueId: 'x', identifier: 'MT-1', attempt: 1, delayType: 'continuation', maxRetryBackoffMs: 300000, onFire: onFire1 });
    scheduleRetry(state, { issueId: 'x', identifier: 'MT-1', attempt: 2, delayType: 'continuation', maxRetryBackoffMs: 300000, onFire: onFire2 });
    vi.advanceTimersByTime(2000);
    expect(onFire1).not.toHaveBeenCalled(); // cancelled
    expect(onFire2).toHaveBeenCalledOnce();
  });
});

describe('cancelRetry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('cancels a scheduled retry and removes from state', () => {
    const state = makeState();
    const onFire = vi.fn();
    scheduleRetry(state, { issueId: 'x', identifier: 'MT-1', attempt: 1, delayType: 'continuation', maxRetryBackoffMs: 300000, onFire });
    cancelRetry(state, 'x');
    expect(state.retry_attempts.has('x')).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(onFire).not.toHaveBeenCalled();
  });

  it('is safe when no retry exists', () => {
    const state = makeState();
    expect(() => cancelRetry(state, 'nonexistent')).not.toThrow();
  });
});
