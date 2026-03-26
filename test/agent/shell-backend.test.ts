/**
 * ShellBackend turn execution tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShellBackend } from '../../src/agent/shell-backend.js';
import type { Issue, WorkerEvent, ShellAgentConfig } from '../../src/types.js';
import type { BackendStartOptions } from '../../src/agent/backend.js';

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'symphony-shell-'));
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

function makeIssue(): Issue {
  return {
    id: 'i-1', identifier: 'MT-1', title: 'Test', description: null,
    priority: null, state: 'Todo', branch_name: null, url: null,
    labels: [], blocked_by: [], created_at: null, updated_at: null,
  };
}

function makeConfig(command: string, timeoutMs = 5000): ShellAgentConfig {
  return { kind: 'shell', command, stall_timeout_ms: 60000, turn_timeout_ms: timeoutMs, env: {} };
}

function makeOpts(command: string, events: WorkerEvent[], timeoutMs = 5000): BackendStartOptions {
  return {
    workspacePath: testDir,
    issue: makeIssue(),
    config: makeConfig(command, timeoutMs),
    linearClient: null,
    onEvent: (e) => events.push(e),
  };
}

describe('ShellBackend.startSession', () => {
  it('emits session_started event', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo hi', events);
    await backend.startSession(opts);
    expect(events.some((e) => e.event === 'session_started')).toBe(true);
  });

  it('getLiveSession returns null before any turn', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const session = await backend.startSession(makeOpts('echo hi', events));
    expect(backend.getLiveSession(session)).toBeNull();
  });
});

describe('ShellBackend.runTurn', () => {
  it('returns completed for exit 0', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo "hello from agent"', events);
    const session = await backend.startSession(opts);
    const result = await backend.runTurn(session, 'Do something', makeIssue(), opts, new AbortController().signal);
    expect(result).toBe('completed');
  });

  it('returns failed for non-zero exit', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('exit 1', events);
    const session = await backend.startSession(opts);
    const result = await backend.runTurn(session, 'Do something', makeIssue(), opts, new AbortController().signal);
    expect(result).toBe('failed');
  });

  it('receives prompt on stdin', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    // Script reads stdin and writes it back
    const opts = makeOpts('cat', events);
    const session = await backend.startSession(opts);
    const result = await backend.runTurn(session, 'hello prompt', makeIssue(), opts, new AbortController().signal);
    expect(result).toBe('completed');
    const notifications = events.filter((e) => e.event === 'notification');
    expect(notifications.some((e) => e.message?.includes('hello prompt'))).toBe(true);
  });

  it('emits notification events for stdout lines', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('printf "line1\\nline2\\nline3\\n"', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'prompt', makeIssue(), opts, new AbortController().signal);
    const notifications = events.filter((e) => e.event === 'notification');
    expect(notifications.length).toBeGreaterThanOrEqual(3);
  });

  it('emits turn_completed event on success', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo ok', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    expect(events.some((e) => e.event === 'turn_completed')).toBe(true);
  });

  it('emits turn_failed event on failure', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('exit 2', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    expect(events.some((e) => e.event === 'turn_failed')).toBe(true);
  });

  it('returns timeout when turn exceeds timeout_ms', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('sleep 10', events, 150);
    const session = await backend.startSession(opts);
    const result = await backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    expect(result).toBe('timeout');
  }, 5000);

  it('returns cancelled when AbortSignal is fired', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('sleep 10', events, 30000);
    const session = await backend.startSession(opts);
    const ctrl = new AbortController();
    const resultP = backend.runTurn(session, 'p', makeIssue(), opts, ctrl.signal);
    setTimeout(() => ctrl.abort(), 50);
    const result = await resultP;
    expect(result).toBe('cancelled');
  }, 5000);

  it('getLiveSession returns live session after a turn', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo done', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    const ls = backend.getLiveSession(session);
    expect(ls).not.toBeNull();
    expect(ls!.turn_count).toBe(1);
  });

  it('increments turn_count on each turn', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo x', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'p1', makeIssue(), opts, new AbortController().signal);
    await backend.runTurn(session, 'p2', makeIssue(), opts, new AbortController().signal);
    expect(backend.getLiveSession(session)!.turn_count).toBe(2);
  });

  it('events carry live_session snapshot', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('echo hi', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'prompt', makeIssue(), opts, new AbortController().signal);
    const withSession = events.filter((e) => e.live_session != null);
    expect(withSession.length).toBeGreaterThan(0);
  });

  it('runs in workspace cwd', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('touch agent-was-here.txt', events);
    const session = await backend.startSession(opts);
    await backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    const { stat } = await import('node:fs/promises');
    const s = await stat(join(testDir, 'agent-was-here.txt'));
    expect(s.isFile()).toBe(true);
  });
});

describe('ShellBackend.stopSession', () => {
  it('kills a running process', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const opts = makeOpts('sleep 30', events, 60000);
    const session = await backend.startSession(opts);
    const resultP = backend.runTurn(session, 'p', makeIssue(), opts, new AbortController().signal);
    setTimeout(() => backend.stopSession(session), 50);
    const result = await resultP;
    expect(['failed', 'cancelled']).toContain(result);
  }, 5000);

  it('is safe to call when no process is running', async () => {
    const backend = new ShellBackend('test');
    const events: WorkerEvent[] = [];
    const session = await backend.startSession(makeOpts('echo hi', events));
    expect(() => backend.stopSession(session)).not.toThrow();
  });
});
