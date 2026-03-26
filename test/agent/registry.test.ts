/**
 * Agent registry routing tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveBackend, resetBackendCache } from '../../src/agent/registry.js';
import { CodexBackend } from '../../src/agent/codex-backend.js';
import { ShellBackend } from '../../src/agent/shell-backend.js';
import type { Issue, ServiceConfig, AgentBackendConfig, AgentRoutingConfig } from '../../src/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'i-1', identifier: 'MT-1', title: 'Test', description: null,
    priority: null, state: 'Todo', branch_name: null, url: null,
    labels: [], blocked_by: [], created_at: null, updated_at: null,
    ...overrides,
  };
}

const CODEX_CFG: AgentBackendConfig = {
  kind: 'codex', command: 'codex app-server', stall_timeout_ms: 300000,
  turn_timeout_ms: 3600000, env: {}, approval_policy: 'never',
  thread_sandbox: 'workspaceWrite', turn_sandbox_policy: {}, read_timeout_ms: 5000,
};

const SHELL_CFG: AgentBackendConfig = {
  kind: 'shell', command: 'echo hi', stall_timeout_ms: 60000,
  turn_timeout_ms: 300000, env: {},
};

function makeConfig(
  agents: Record<string, AgentBackendConfig>,
  routing: Partial<AgentRoutingConfig> = {},
): ServiceConfig {
  return {
    tracker: { kind: 'linear', endpoint: '', api_key: 'k', project_slug: 'p',
               active_states: ['Todo'], terminal_states: ['Done'] },
    polling: { interval_ms: 30000 },
    workspace: { root: '/tmp' },
    hooks: { after_create: null, before_run: null, after_run: null, before_remove: null, timeout_ms: 60000 },
    agent: { max_concurrent_agents: 10, max_turns: 20, max_retry_backoff_ms: 300000,
             max_concurrent_agents_by_state: {} },
    agents,
    agent_routing: { by_label: {}, by_state: {}, default: 'default', ...routing },
    server: { port: null },
  };
}

beforeEach(() => resetBackendCache());
afterEach(() => resetBackendCache());

// ---------------------------------------------------------------------------
// Default fallback
// ---------------------------------------------------------------------------

describe('resolveBackend default', () => {
  it('returns default codex backend when no routing matches', () => {
    const cfg = makeConfig({ default: CODEX_CFG });
    const backend = resolveBackend(makeIssue(), cfg);
    expect(backend.name).toBe('default');
    expect(backend).toBeInstanceOf(CodexBackend);
  });

  it('returns default shell backend when configured as shell', () => {
    const cfg = makeConfig({ default: SHELL_CFG });
    const backend = resolveBackend(makeIssue(), cfg);
    expect(backend).toBeInstanceOf(ShellBackend);
  });
});

// ---------------------------------------------------------------------------
// Label routing
// ---------------------------------------------------------------------------

describe('resolveBackend by_label', () => {
  it('routes by exact label match', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG, claude: SHELL_CFG },
      { by_label: { 'agent:claude': 'claude' } },
    );
    const issue = makeIssue({ labels: ['bug', 'agent:claude'] });
    const backend = resolveBackend(issue, cfg);
    expect(backend.name).toBe('claude');
    expect(backend).toBeInstanceOf(ShellBackend);
  });

  it('falls through to default when label not found in routing', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG, claude: SHELL_CFG },
      { by_label: { 'agent:claude': 'claude' } },
    );
    const issue = makeIssue({ labels: ['bug', 'backend'] });
    expect(resolveBackend(issue, cfg).name).toBe('default');
  });

  it('falls through when label maps to unknown agent name', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG },
      { by_label: { 'agent:ghost': 'ghost' } },  // 'ghost' not in agents
    );
    const issue = makeIssue({ labels: ['agent:ghost'] });
    expect(resolveBackend(issue, cfg).name).toBe('default');
  });

  it('uses first matching label when multiple labels present', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG, claude: SHELL_CFG, fast: SHELL_CFG },
      { by_label: { 'agent:claude': 'claude', 'agent:fast': 'fast' } },
    );
    // Labels are iterated in order; 'agent:fast' comes first
    const issue = makeIssue({ labels: ['agent:fast', 'agent:claude'] });
    expect(resolveBackend(issue, cfg).name).toBe('fast');
  });
});

// ---------------------------------------------------------------------------
// State routing
// ---------------------------------------------------------------------------

describe('resolveBackend by_state', () => {
  it('routes by lowercase state match', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG, quick: SHELL_CFG },
      { by_state: { 'in progress': 'quick' } },
    );
    const issue = makeIssue({ state: 'In Progress' });
    expect(resolveBackend(issue, cfg).name).toBe('quick');
  });

  it('label routing takes priority over state routing', () => {
    const cfg = makeConfig(
      { default: CODEX_CFG, claude: SHELL_CFG, quick: SHELL_CFG },
      { by_label: { 'agent:claude': 'claude' }, by_state: { 'todo': 'quick' } },
    );
    const issue = makeIssue({ state: 'Todo', labels: ['agent:claude'] });
    expect(resolveBackend(issue, cfg).name).toBe('claude');
  });
});

// ---------------------------------------------------------------------------
// Backend instance caching
// ---------------------------------------------------------------------------

describe('backend caching', () => {
  it('returns the same instance on repeated calls', () => {
    const cfg = makeConfig({ default: CODEX_CFG });
    const b1 = resolveBackend(makeIssue(), cfg);
    const b2 = resolveBackend(makeIssue(), cfg);
    expect(b1).toBe(b2);
  });

  it('different names return different instances', () => {
    const cfg = makeConfig({ default: CODEX_CFG, other: SHELL_CFG });
    const b1 = resolveBackend(makeIssue(), cfg);
    const b2 = resolveBackend(makeIssue({ labels: ['agent:other'] }), { ...cfg, agent_routing: { by_label: { 'agent:other': 'other' }, by_state: {}, default: 'default' } });
    expect(b1).not.toBe(b2);
  });

  it('resetBackendCache clears the cache', () => {
    const cfg = makeConfig({ default: CODEX_CFG });
    const b1 = resolveBackend(makeIssue(), cfg);
    resetBackendCache();
    const b2 = resolveBackend(makeIssue(), cfg);
    expect(b1).not.toBe(b2);
  });
});
