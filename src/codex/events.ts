/**
 * Codex app-server event classification and token extraction (S10.3, S10.4, S13.5).
 *
 * The app-server sends JSON-RPC-like line-delimited messages.  We classify
 * each message into a WorkerEventKind and extract token/rate-limit data.
 *
 * Token accounting rules (S13.5):
 * - Prefer absolute thread totals from thread/tokenUsage/updated payloads.
 * - Track last-reported totals and compute deltas to avoid double-counting.
 * - Do NOT treat generic `usage` maps as cumulative unless the event type
 *   defines them that way.
 */

import type { WorkerEvent, WorkerEventKind } from '../types.js';

// ---------------------------------------------------------------------------
// Classify a raw JSON-RPC message into a WorkerEvent
// ---------------------------------------------------------------------------

export function classifyMessage(raw: unknown, pid: string | null): WorkerEvent {
  const timestamp = new Date();
  const base: Omit<WorkerEvent, 'event'> = {
    timestamp,
    codex_app_server_pid: pid,
    raw,
  };

  if (!isObject(raw)) {
    return { ...base, event: 'malformed', message: 'Non-object message' };
  }

  const method = asString(raw['method']);
  const resultId = raw['id'];
  const result = raw['result'];
  const params = raw['params'];

  // --- turn lifecycle ---
  if (method === 'turn/completed' || (resultId != null && isObject(result) && isObject(result['turn']) && asString(result['turn']['status']) === 'completed')) {
    return { ...base, event: 'turn_completed', message: 'Turn completed' };
  }
  if (method === 'turn/failed') {
    return { ...base, event: 'turn_failed', message: extractMessage(params) };
  }
  if (method === 'turn/cancelled') {
    return { ...base, event: 'turn_cancelled', message: extractMessage(params) };
  }

  // --- session started (response to thread/start) ---
  if (isObject(result) && isObject(result['thread'])) {
    return { ...base, event: 'session_started', message: 'Session started' };
  }

  // --- approval auto-approved ---
  if (isObject(result) && result['approved'] === true) {
    return { ...base, event: 'approval_auto_approved', message: 'Approval auto-approved' };
  }

  // --- user input required ---
  if (
    method === 'item/tool/requestUserInput' ||
    method === 'turn/userInputRequired' ||
    (isObject(params) && params['type'] === 'user_input_required')
  ) {
    return { ...base, event: 'turn_input_required', message: 'User input required' };
  }

  // --- unsupported tool call response ---
  if (isObject(result) && result['success'] === false && asString(result['error']) === 'unsupported_tool_call') {
    return { ...base, event: 'unsupported_tool_call', message: 'Unsupported tool call' };
  }

  // --- token usage (thread/tokenUsage/updated) ---
  if (method === 'thread/tokenUsage/updated') {
    const usage = extractAbsoluteTokens(params);
    return {
      ...base,
      event: 'notification',
      usage,
      message: 'Token usage updated',
    };
  }

  // --- generic notification ---
  if (method === 'notification' || method === 'thread/notification') {
    const usage = extractAbsoluteTokens(params ?? result);
    return {
      ...base,
      event: 'notification',
      usage,
      message: extractMessage(params),
    };
  }

  // --- turn/start result (contains turn_id) ---
  if (isObject(result) && isObject(result['turn']) && asString(result['turn']['id'])) {
    const usage = extractAbsoluteTokens(result);
    return { ...base, event: 'turn_completed', usage, message: 'Turn result received' };
  }

  // --- rate limit info ---
  if (method === 'rateLimit' || (isObject(params) && params['rateLimit'])) {
    const rateLimits = isObject(params) ? params['rateLimit'] : null;
    return { ...base, event: 'notification', rate_limits: rateLimits, message: 'Rate limit' };
  }

  return { ...base, event: 'other_message', message: `method=${method ?? '(none)'}` };
}

// ---------------------------------------------------------------------------
// Token extraction helpers (S13.5)
// ---------------------------------------------------------------------------

export interface TokenCounts {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

/**
 * Extract absolute token counts from a payload.
 * Returns undefined when no token data is found.
 */
export function extractAbsoluteTokens(payload: unknown): TokenCounts | undefined {
  if (!isObject(payload)) return undefined;

  // thread/tokenUsage/updated shape: { total_token_usage: { input_tokens, output_tokens, total_tokens } }
  const ttu = payload['total_token_usage'];
  if (isObject(ttu)) {
    const counts = readTokenCounts(ttu);
    if (counts) return counts;
  }

  // Direct fields on the payload
  const direct = readTokenCounts(payload);
  if (direct) return direct;

  // Nested under usage key
  const usage = payload['usage'];
  if (isObject(usage)) {
    const nested = readTokenCounts(usage);
    if (nested) return nested;
  }

  return undefined;
}

function readTokenCounts(obj: Record<string, unknown>): TokenCounts | undefined {
  const input = asNumber(obj['input_tokens']);
  const output = asNumber(obj['output_tokens']);
  const total = asNumber(obj['total_tokens']);
  if (input === null && output === null && total === null) return undefined;
  return {
    input_tokens: input ?? 0,
    output_tokens: output ?? 0,
    total_tokens: total ?? (input ?? 0) + (output ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractMessage(params: unknown): string {
  if (!isObject(params)) return '';
  const msg = params['message'] ?? params['text'] ?? params['description'] ?? '';
  return String(msg).slice(0, 500);
}

/**
 * Extract thread_id from a thread/start response.
 * Returns null when not found.
 */
export function extractThreadId(msg: unknown): string | null {
  if (!isObject(msg)) return null;
  const result = msg['result'];
  if (isObject(result)) {
    const thread = result['thread'];
    if (isObject(thread)) return asString(thread['id']) ?? null;
  }
  return null;
}

/**
 * Extract turn_id from a turn/start response.
 * Returns null when not found.
 */
export function extractTurnId(msg: unknown): string | null {
  if (!isObject(msg)) return null;
  const result = msg['result'];
  if (isObject(result)) {
    const turn = result['turn'];
    if (isObject(turn)) return asString(turn['id']) ?? null;
  }
  return null;
}

/**
 * Check whether a message signals turn completion (any terminal state).
 */
export function isTurnTerminal(event: WorkerEvent): boolean {
  return (
    event.event === 'turn_completed' ||
    event.event === 'turn_failed' ||
    event.event === 'turn_cancelled' ||
    event.event === 'turn_input_required'
  );
}

/**
 * Check whether a message is a turn/start result containing a turn_id.
 */
export function isTurnStartResult(raw: unknown): boolean {
  if (!isObject(raw)) return false;
  const result = raw['result'];
  if (!isObject(result)) return false;
  const turn = result['turn'];
  return isObject(turn) && typeof turn['id'] === 'string';
}
