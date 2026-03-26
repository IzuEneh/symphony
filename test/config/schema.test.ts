/**
 * Config schema and resolve tests (S17.1)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildServiceConfig, DEFAULT_ACTIVE_STATES, DEFAULT_TERMINAL_STATES, DEFAULT_POLL_INTERVAL_MS, DEFAULT_MAX_CONCURRENT_AGENTS, DEFAULT_HOOKS_TIMEOUT_MS, DEFAULT_CODEX_COMMAND, DEFAULT_TURN_TIMEOUT_MS, DEFAULT_READ_TIMEOUT_MS, DEFAULT_STALL_TIMEOUT_MS, DEFAULT_MAX_TURNS, DEFAULT_MAX_RETRY_BACKOFF_MS } from '../../src/config/schema.js';
import { resolveEnvVar, expandPath, coerceInt } from '../../src/config/resolve.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('buildServiceConfig defaults', () => {
  it('applies all defaults when config is empty', () => {
    const cfg = buildServiceConfig({});
    expect(cfg.tracker.kind).toBe('linear');
    expect(cfg.tracker.active_states).toEqual(DEFAULT_ACTIVE_STATES);
    expect(cfg.tracker.terminal_states).toEqual(DEFAULT_TERMINAL_STATES);
    expect(cfg.polling.interval_ms).toBe(DEFAULT_POLL_INTERVAL_MS);
    expect(cfg.workspace.root).toBe(join(tmpdir(), 'symphony_workspaces'));
    expect(cfg.hooks.timeout_ms).toBe(DEFAULT_HOOKS_TIMEOUT_MS);
    expect(cfg.hooks.after_create).toBeNull();
    expect(cfg.agent.max_concurrent_agents).toBe(DEFAULT_MAX_CONCURRENT_AGENTS);
    expect(cfg.agent.max_turns).toBe(DEFAULT_MAX_TURNS);
    expect(cfg.agent.max_retry_backoff_ms).toBe(DEFAULT_MAX_RETRY_BACKOFF_MS);
    expect(cfg.agents['default'].command).toBe(DEFAULT_CODEX_COMMAND);
    expect((cfg.agents['default'] as any).turn_timeout_ms).toBe(DEFAULT_TURN_TIMEOUT_MS);
    expect((cfg.agents['default'] as any).read_timeout_ms).toBe(DEFAULT_READ_TIMEOUT_MS);
    expect((cfg.agents['default'] as any).stall_timeout_ms).toBe(DEFAULT_STALL_TIMEOUT_MS);
    expect(cfg.server.port).toBeNull();
  });

  it('coerces string integer for polling.interval_ms', () => {
    const cfg = buildServiceConfig({ polling: { interval_ms: '15000' } });
    expect(cfg.polling.interval_ms).toBe(15000);
  });

  it('coerces string integer for max_concurrent_agents', () => {
    const cfg = buildServiceConfig({ agent: { max_concurrent_agents: '5' } });
    expect(cfg.agent.max_concurrent_agents).toBe(5);
  });

  it('falls back to default for non-positive hooks.timeout_ms', () => {
    const cfg = buildServiceConfig({ hooks: { timeout_ms: 0 } });
    expect(cfg.hooks.timeout_ms).toBe(DEFAULT_HOOKS_TIMEOUT_MS);
    const cfg2 = buildServiceConfig({ hooks: { timeout_ms: -100 } });
    expect(cfg2.hooks.timeout_ms).toBe(DEFAULT_HOOKS_TIMEOUT_MS);
  });

  it('normalizes per-state concurrency map to lowercase', () => {
    const cfg = buildServiceConfig({
      agent: {
        max_concurrent_agents_by_state: {
          'In Progress': 3,
          TODO: 2,
          Invalid: 'not-a-number',
          NegOne: -1,
        },
      },
    });
    expect(cfg.agent.max_concurrent_agents_by_state['in progress']).toBe(3);
    expect(cfg.agent.max_concurrent_agents_by_state['todo']).toBe(2);
    expect(cfg.agent.max_concurrent_agents_by_state['invalid']).toBeUndefined();
    expect(cfg.agent.max_concurrent_agents_by_state['negone']).toBeUndefined();
  });

  it('allows stall_timeout_ms <= 0 to disable stall detection', () => {
    const cfg = buildServiceConfig({ codex: { stall_timeout_ms: 0 } });
    expect((cfg.agents['default'] as any).stall_timeout_ms).toBe(0);
    const cfg2 = buildServiceConfig({ codex: { stall_timeout_ms: -1 } });
    expect((cfg2.agents['default'] as any).stall_timeout_ms).toBe(-1);
  });

  it('preserves codex.command as a shell command string via backward compat', () => {
    const cfg = buildServiceConfig({ codex: { command: 'my-codex --flag' } });
    expect(cfg.agents['default'].command).toBe('my-codex --flag');
  });

  it('ignores unknown top-level keys', () => {
    expect(() => buildServiceConfig({ unknown_key: 'value' })).not.toThrow();
  });
});

describe('$VAR resolution', () => {
  beforeEach(() => {
    process.env['TEST_LINEAR_KEY'] = 'test-key-123';
    process.env['EMPTY_VAR'] = '';
  });

  afterEach(() => {
    delete process.env['TEST_LINEAR_KEY'];
    delete process.env['EMPTY_VAR'];
  });

  it('resolves $VAR in tracker.api_key', () => {
    const cfg = buildServiceConfig({ tracker: { api_key: '$TEST_LINEAR_KEY' } });
    expect(cfg.tracker.api_key).toBe('test-key-123');
  });

  it('resolves to empty string when $VAR is empty', () => {
    const cfg = buildServiceConfig({ tracker: { api_key: '$EMPTY_VAR' } });
    expect(cfg.tracker.api_key).toBe('');
  });

  it('resolves to empty string for undefined $VAR', () => {
    const cfg = buildServiceConfig({ tracker: { api_key: '$NONEXISTENT_VAR_XYZ' } });
    expect(cfg.tracker.api_key).toBe('');
  });
});

describe('resolveEnvVar', () => {
  beforeEach(() => { process.env['MY_TEST_VAR'] = 'hello'; });
  afterEach(() => { delete process.env['MY_TEST_VAR']; });

  it('resolves $VAR_NAME', () => {
    expect(resolveEnvVar('$MY_TEST_VAR')).toBe('hello');
  });

  it('returns null for unset var', () => {
    expect(resolveEnvVar('$UNSET_VAR_XYZ')).toBeNull();
  });

  it('returns literal value when not a $VAR', () => {
    expect(resolveEnvVar('literal-value')).toBe('literal-value');
  });
});

describe('expandPath', () => {
  it('expands ~ to home dir', () => {
    const result = expandPath('~/foo/bar');
    expect(result).not.toContain('~');
    expect(result).toContain('foo/bar');
  });

  it('returns null for null input', () => {
    expect(expandPath(null)).toBeNull();
    expect(expandPath(undefined)).toBeNull();
  });

  it('preserves bare names without path separators', () => {
    expect(expandPath('workspaces')).toBe('workspaces');
  });
});

describe('coerceInt', () => {
  it('coerces string to int', () => {
    expect(coerceInt('42')).toBe(42);
  });

  it('returns null for non-numeric', () => {
    expect(coerceInt('abc')).toBeNull();
    expect(coerceInt(null)).toBeNull();
    expect(coerceInt(undefined)).toBeNull();
  });

  it('returns the number for numeric input', () => {
    expect(coerceInt(100)).toBe(100);
  });
});
