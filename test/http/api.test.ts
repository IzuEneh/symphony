/**
 * HTTP API handler tests (S17.6 + extension S13.7)
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { OrchestratorState } from '../../src/types.js';
import { handleApi, type ApiContext } from '../../src/http/api.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

let server: Server;
let baseUrl: string;
let state: OrchestratorState;
let refreshCalledCount = 0;

beforeAll(async () => {
  state = makeState();
  const ctx: ApiContext = {
    getState: () => state,
    requestRefresh: () => { refreshCalledCount++; return true; },
  };

  server = createServer((req, res) => handleApi(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

// ---------------------------------------------------------------------------
// GET /api/v1/state
// ---------------------------------------------------------------------------

describe('GET /api/v1/state', () => {
  it('returns 200 with JSON state snapshot', async () => {
    const res = await fetch(`${baseUrl}/api/v1/state`);
    expect(res.status).toBe(200);
    const json = await res.json() as any;
    expect(json).toHaveProperty('counts');
    expect(json).toHaveProperty('running');
    expect(json).toHaveProperty('retrying');
    expect(json).toHaveProperty('codex_totals');
    expect(json.counts.running).toBe(0);
  });

  it('returns 405 for non-GET methods', async () => {
    const res = await fetch(`${baseUrl}/api/v1/state`, { method: 'POST' });
    expect(res.status).toBe(405);
    const json = await res.json() as any;
    expect(json.error.code).toBe('method_not_allowed');
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/refresh
// ---------------------------------------------------------------------------

describe('POST /api/v1/refresh', () => {
  it('returns 202 and queued=true', async () => {
    const before = refreshCalledCount;
    const res = await fetch(`${baseUrl}/api/v1/refresh`, { method: 'POST' });
    expect(res.status).toBe(202);
    const json = await res.json() as any;
    expect(json.queued).toBe(true);
    expect(refreshCalledCount).toBe(before + 1);
  });

  it('returns 405 for GET', async () => {
    const res = await fetch(`${baseUrl}/api/v1/refresh`);
    expect(res.status).toBe(405);
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/:identifier
// ---------------------------------------------------------------------------

describe('GET /api/v1/:identifier', () => {
  it('returns 404 for unknown issue', async () => {
    const res = await fetch(`${baseUrl}/api/v1/MT-9999`);
    expect(res.status).toBe(404);
    const json = await res.json() as any;
    expect(json.error.code).toBe('issue_not_found');
  });

  it('returns 405 for non-GET methods', async () => {
    const res = await fetch(`${baseUrl}/api/v1/MT-1`, { method: 'DELETE' });
    expect(res.status).toBe(405);
  });
});

// ---------------------------------------------------------------------------
// Unknown paths
// ---------------------------------------------------------------------------

describe('unknown API paths', () => {
  it('returns 404 for unrecognized sub-path', async () => {
    const res = await fetch(`${baseUrl}/api/v1/unknown/path/here`);
    expect(res.status).toBe(404);
  });
});
