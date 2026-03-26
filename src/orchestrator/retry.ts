/**
 * Retry queue management (S8.4).
 *
 * Backoff formula:
 *   continuation: 1000ms fixed delay
 *   failure:      min(10000 * 2^(attempt-1), max_retry_backoff_ms)
 *
 * All timer handles are stored in the orchestrator state's retry_attempts map.
 */

import type { OrchestratorState, RetryEntry } from '../types.js';
import { logger } from '../logger.js';

export type RetryDelayType = 'continuation' | 'failure';

export interface ScheduleRetryOptions {
  issueId: string;
  identifier: string;
  attempt: number;
  delayType: RetryDelayType;
  error?: string;
  maxRetryBackoffMs: number;
  /** Called when the timer fires */
  onFire: (issueId: string, attempt: number) => void;
}

/**
 * Schedule a retry for an issue.
 *
 * Cancels any existing retry timer for the same issue first.
 * Stores the RetryEntry in state.retry_attempts.
 */
export function scheduleRetry(
  state: OrchestratorState,
  opts: ScheduleRetryOptions,
): void {
  // Cancel existing retry for this issue
  cancelRetry(state, opts.issueId);

  const delayMs = computeRetryDelay(opts.attempt, opts.delayType, opts.maxRetryBackoffMs);
  const due_at_ms = Date.now() + delayMs;

  const handle = setTimeout(() => {
    // Remove from retry_attempts so the handler doesn't double-fire
    state.retry_attempts.delete(opts.issueId);
    opts.onFire(opts.issueId, opts.attempt);
  }, delayMs);

  // Keep Node.js from blocking exit on pending timers
  if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
    (handle as NodeJS.Timeout).unref();
  }

  const entry: RetryEntry = {
    issue_id: opts.issueId,
    identifier: opts.identifier,
    attempt: opts.attempt,
    due_at_ms,
    timer_handle: handle,
    error: opts.error ?? null,
  };

  state.retry_attempts.set(opts.issueId, entry);
  state.claimed.add(opts.issueId);

  logger.info('retry scheduled', {
    issue_identifier: opts.identifier,
    attempt: opts.attempt,
    delay_ms: delayMs,
    delay_type: opts.delayType,
    error: opts.error ?? null,
  });
}

/**
 * Cancel an existing retry timer for an issue (if any).
 */
export function cancelRetry(state: OrchestratorState, issueId: string): void {
  const existing = state.retry_attempts.get(issueId);
  if (existing) {
    clearTimeout(existing.timer_handle);
    state.retry_attempts.delete(issueId);
  }
}

/**
 * Compute the retry delay in milliseconds.
 *
 * @param attempt        1-based attempt number.
 * @param delayType      'continuation' for normal exit; 'failure' for error exit.
 * @param maxBackoffMs   Cap from config.agent.max_retry_backoff_ms.
 */
export function computeRetryDelay(
  attempt: number,
  delayType: RetryDelayType,
  maxBackoffMs: number,
): number {
  if (delayType === 'continuation') return 1_000;
  // Failure: min(10000 * 2^(attempt-1), max_retry_backoff_ms)
  const base = 10_000 * Math.pow(2, attempt - 1);
  return Math.min(base, maxBackoffMs);
}

/**
 * Increment the attempt counter for the next retry.
 * null (first dispatch) → 1 (first retry); n → n+1.
 */
export function nextAttempt(current: number | null): number {
  return current === null ? 1 : current + 1;
}
