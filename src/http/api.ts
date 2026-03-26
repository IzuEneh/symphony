/**
 * JSON REST API handlers (S13.7.2).
 *
 * GET  /api/v1/state          – system state snapshot
 * GET  /api/v1/:identifier    – issue-specific detail
 * POST /api/v1/refresh        – trigger immediate poll
 *
 * All handlers receive the current OrchestratorState (read-only) and a
 * refresh callback for the POST /refresh endpoint.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OrchestratorState } from '../types.js';
import { computeLiveSecondsRunning } from '../orchestrator/state.js';

export interface ApiContext {
  getState: () => OrchestratorState;
  /** Returns true when the refresh was queued; false when coalesced */
  requestRefresh: () => boolean;
}

export function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ApiContext,
): void {
  const url = req.url ?? '/';
  const method = req.method ?? 'GET';

  // Strip query string
  const path = url.split('?')[0];

  // --- GET /api/v1/state ---
  if (path === '/api/v1/state') {
    if (method !== 'GET') return sendMethodNotAllowed(res, ['GET']);
    return sendJson(res, 200, buildStateSnapshot(ctx.getState()));
  }

  // --- POST /api/v1/refresh ---
  if (path === '/api/v1/refresh') {
    if (method !== 'POST') return sendMethodNotAllowed(res, ['POST']);
    const queued = ctx.requestRefresh();
    return sendJson(res, 202, {
      queued: true,
      coalesced: !queued,
      requested_at: new Date().toISOString(),
      operations: ['poll', 'reconcile'],
    });
  }

  // --- GET /api/v1/:identifier ---
  const identifierMatch = /^\/api\/v1\/([^/]+)$/.exec(path);
  if (identifierMatch) {
    if (method !== 'GET') return sendMethodNotAllowed(res, ['GET']);
    const identifier = decodeURIComponent(identifierMatch[1]);
    return handleIssueDetail(res, ctx.getState(), identifier);
  }

  // 404 for unknown API paths
  sendJson(res, 404, {
    error: { code: 'not_found', message: `Unknown API path: ${path}` },
  });
}

// ---------------------------------------------------------------------------
// State snapshot (S13.3)
// ---------------------------------------------------------------------------

function buildStateSnapshot(state: OrchestratorState): unknown {
  const now = Date.now();
  const running = [...state.running.values()].map((entry) => ({
    issue_id: entry.issue_id,
    issue_identifier: entry.identifier,
    state: entry.issue.state,
    session_id: entry.session?.session_id ?? null,
    turn_count: entry.session?.turn_count ?? 0,
    last_event: entry.session?.last_codex_event ?? null,
    last_message: entry.session?.last_codex_message ?? '',
    started_at: entry.started_at.toISOString(),
    last_event_at: entry.session?.last_codex_timestamp?.toISOString() ?? null,
    tokens: {
      input_tokens: entry.session?.codex_input_tokens ?? 0,
      output_tokens: entry.session?.codex_output_tokens ?? 0,
      total_tokens: entry.session?.codex_total_tokens ?? 0,
    },
  }));

  const retrying = [...state.retry_attempts.values()].map((entry) => ({
    issue_id: entry.issue_id,
    issue_identifier: entry.identifier,
    attempt: entry.attempt,
    due_at: new Date(entry.due_at_ms).toISOString(),
    error: entry.error,
  }));

  const liveSeconds = computeLiveSecondsRunning(state);

  return {
    counts: {
      running: running.length,
      retrying: retrying.length,
    },
    running,
    retrying,
    codex_totals: {
      input_tokens: state.codex_totals.input_tokens,
      output_tokens: state.codex_totals.output_tokens,
      total_tokens: state.codex_totals.total_tokens,
      seconds_running: parseFloat(liveSeconds.toFixed(1)),
    },
    rate_limits: state.codex_rate_limits,
  };
}

// ---------------------------------------------------------------------------
// Issue detail
// ---------------------------------------------------------------------------

function handleIssueDetail(
  res: ServerResponse,
  state: OrchestratorState,
  identifier: string,
): void {
  // Find by identifier across running + retry maps
  let found = false;

  for (const entry of state.running.values()) {
    if (entry.identifier === identifier) {
      found = true;
      const session = entry.session;
      sendJson(res, 200, {
        issue_identifier: entry.identifier,
        issue_id: entry.issue_id,
        status: 'running',
        workspace: {
          path: null, // workspace path not stored in orchestrator state; available from manager
        },
        attempts: {
          current_retry_attempt: entry.retry_attempt,
        },
        running: {
          session_id: session?.session_id ?? null,
          turn_count: session?.turn_count ?? 0,
          state: entry.issue.state,
          started_at: entry.started_at.toISOString(),
          last_event: session?.last_codex_event ?? null,
          last_message: session?.last_codex_message ?? '',
          last_event_at: session?.last_codex_timestamp?.toISOString() ?? null,
          tokens: {
            input_tokens: session?.codex_input_tokens ?? 0,
            output_tokens: session?.codex_output_tokens ?? 0,
            total_tokens: session?.codex_total_tokens ?? 0,
          },
        },
        retry: null,
        last_error: null,
      });
      return;
    }
  }

  for (const entry of state.retry_attempts.values()) {
    if (entry.identifier === identifier) {
      found = true;
      sendJson(res, 200, {
        issue_identifier: entry.identifier,
        issue_id: entry.issue_id,
        status: 'retrying',
        workspace: { path: null },
        attempts: { current_retry_attempt: entry.attempt },
        running: null,
        retry: {
          attempt: entry.attempt,
          due_at: new Date(entry.due_at_ms).toISOString(),
          error: entry.error,
        },
        last_error: entry.error,
      });
      return;
    }
  }

  if (!found) {
    sendJson(res, 404, {
      error: { code: 'issue_not_found', message: `Issue not found: ${identifier}` },
    });
  }
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function sendMethodNotAllowed(res: ServerResponse, allowed: string[]): void {
  res.setHeader('Allow', allowed.join(', '));
  sendJson(res, 405, {
    error: { code: 'method_not_allowed', message: `Method not allowed. Allowed: ${allowed.join(', ')}` },
  });
}
