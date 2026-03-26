/**
 * Zod schemas for all WORKFLOW.md config sections (S5.3, S6.4).
 *
 * Validation is intentionally permissive (unknown keys silently ignored, per
 * spec S5.3 forward-compatibility note).  Required fields that are missing
 * after defaults are surfaced in validate() (S6.3), not here.
 */

import { z } from 'zod';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveOptionalEnvVar, expandPath, coerceInt } from './resolve.js';
import type {
  TrackerConfig,
  PollingConfig,
  WorkspaceConfig,
  HooksConfig,
  AgentConfig,
  CodexConfig,
  ServerConfig,
  ServiceConfig,
} from '../types.js';

// ---------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------

const trackerSchema = z
  .object({
    kind: z.string().optional(),
    endpoint: z.string().optional(),
    api_key: z.string().optional(),
    project_slug: z.string().optional(),
    active_states: z.array(z.string()).optional(),
    terminal_states: z.array(z.string()).optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

const pollingSchema = z
  .object({ interval_ms: z.union([z.number(), z.string()]).optional() })
  .passthrough();

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

const workspaceSchema = z
  .object({ root: z.string().optional() })
  .passthrough();

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

const hooksSchema = z
  .object({
    after_create: z.string().nullable().optional(),
    before_run: z.string().nullable().optional(),
    after_run: z.string().nullable().optional(),
    before_remove: z.string().nullable().optional(),
    timeout_ms: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

const agentSchema = z
  .object({
    max_concurrent_agents: z.union([z.number(), z.string()]).optional(),
    max_turns: z.union([z.number(), z.string()]).optional(),
    max_retry_backoff_ms: z.union([z.number(), z.string()]).optional(),
    max_concurrent_agents_by_state: z.record(z.unknown()).optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

const codexSchema = z
  .object({
    command: z.string().optional(),
    approval_policy: z.string().optional(),
    thread_sandbox: z.string().optional(),
    turn_sandbox_policy: z.unknown().optional(),
    turn_timeout_ms: z.number().optional(),
    read_timeout_ms: z.number().optional(),
    stall_timeout_ms: z.number().optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Server (extension, S13.7)
// ---------------------------------------------------------------------------

const serverSchema = z
  .object({ port: z.union([z.number(), z.string()]).nullable().optional() })
  .passthrough();

// ---------------------------------------------------------------------------
// Root front-matter schema
// ---------------------------------------------------------------------------

const frontMatterSchema = z
  .object({
    tracker: trackerSchema.optional(),
    polling: pollingSchema.optional(),
    workspace: workspaceSchema.optional(),
    hooks: hooksSchema.optional(),
    agent: agentSchema.optional(),
    codex: codexSchema.optional(),
    server: serverSchema.optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Build typed ServiceConfig from raw parsed front matter
// ---------------------------------------------------------------------------

const DEFAULT_HOOKS_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 30_000;
const DEFAULT_WORKSPACE_ROOT = join(tmpdir(), 'symphony_workspaces');
const DEFAULT_MAX_CONCURRENT_AGENTS = 10;
const DEFAULT_MAX_TURNS = 20;
const DEFAULT_MAX_RETRY_BACKOFF_MS = 300_000;
const DEFAULT_CODEX_COMMAND = 'codex app-server';
const DEFAULT_TURN_TIMEOUT_MS = 3_600_000;
const DEFAULT_READ_TIMEOUT_MS = 5_000;
const DEFAULT_STALL_TIMEOUT_MS = 300_000;
const DEFAULT_ACTIVE_STATES = ['Todo', 'In Progress'];
const DEFAULT_TERMINAL_STATES = ['Closed', 'Cancelled', 'Canceled', 'Duplicate', 'Done'];
const DEFAULT_LINEAR_ENDPOINT = 'https://api.linear.app/graphql';

export function buildServiceConfig(rawConfig: Record<string, unknown>): ServiceConfig {
  const parsed = frontMatterSchema.parse(rawConfig);

  // --- tracker ---
  const t = parsed.tracker ?? {};
  const rawApiKey = String(t.api_key ?? '');
  const resolvedApiKey = rawApiKey.startsWith('$')
    ? (resolveOptionalEnvVar(rawApiKey) ?? '')
    : rawApiKey;

  const tracker: TrackerConfig = {
    kind: (t.kind as 'linear') ?? 'linear',
    endpoint: String(t.endpoint ?? DEFAULT_LINEAR_ENDPOINT),
    api_key: resolvedApiKey,
    project_slug: String(t.project_slug ?? ''),
    active_states: Array.isArray(t.active_states)
      ? (t.active_states as string[])
      : DEFAULT_ACTIVE_STATES,
    terminal_states: Array.isArray(t.terminal_states)
      ? (t.terminal_states as string[])
      : DEFAULT_TERMINAL_STATES,
  };

  // --- polling ---
  const p = parsed.polling ?? {};
  const rawInterval = coerceInt(p.interval_ms);
  const polling: PollingConfig = {
    interval_ms: rawInterval !== null && rawInterval > 0 ? rawInterval : DEFAULT_POLL_INTERVAL_MS,
  };

  // --- workspace ---
  const w = parsed.workspace ?? {};
  const rawRoot = w.root != null ? String(w.root) : null;
  const expandedRoot = rawRoot !== null ? expandPath(rawRoot) : null;
  const workspace: WorkspaceConfig = {
    root: expandedRoot ?? DEFAULT_WORKSPACE_ROOT,
  };

  // --- hooks ---
  const h = parsed.hooks ?? {};
  const rawHookTimeout = coerceInt(h.timeout_ms);
  const hooks: HooksConfig = {
    after_create: h.after_create != null ? String(h.after_create) : null,
    before_run: h.before_run != null ? String(h.before_run) : null,
    after_run: h.after_run != null ? String(h.after_run) : null,
    before_remove: h.before_remove != null ? String(h.before_remove) : null,
    timeout_ms:
      rawHookTimeout !== null && rawHookTimeout > 0
        ? rawHookTimeout
        : DEFAULT_HOOKS_TIMEOUT_MS,
  };

  // --- agent ---
  const a = parsed.agent ?? {};
  const maxConcurrent = coerceInt(a.max_concurrent_agents);
  const maxTurns = coerceInt(a.max_turns);
  const maxBackoff = coerceInt(a.max_retry_backoff_ms);

  // Build per-state concurrency map: normalize state names to lowercase,
  // drop non-positive/non-numeric entries (spec S5.3.5)
  const rawByState = (a.max_concurrent_agents_by_state ?? {}) as Record<string, unknown>;
  const byState: Record<string, number> = {};
  for (const [state, cap] of Object.entries(rawByState)) {
    const n = coerceInt(cap);
    if (n !== null && n > 0) {
      byState[state.toLowerCase()] = n;
    }
  }

  const agent: AgentConfig = {
    max_concurrent_agents:
      maxConcurrent !== null && maxConcurrent > 0
        ? maxConcurrent
        : DEFAULT_MAX_CONCURRENT_AGENTS,
    max_turns: maxTurns !== null && maxTurns > 0 ? maxTurns : DEFAULT_MAX_TURNS,
    max_retry_backoff_ms:
      maxBackoff !== null && maxBackoff > 0 ? maxBackoff : DEFAULT_MAX_RETRY_BACKOFF_MS,
    max_concurrent_agents_by_state: byState,
  };

  // --- codex ---
  const c = parsed.codex ?? {};
  const codex: CodexConfig = {
    command: c.command ? String(c.command) : DEFAULT_CODEX_COMMAND,
    approval_policy: c.approval_policy ? String(c.approval_policy) : 'never',
    thread_sandbox: c.thread_sandbox ? String(c.thread_sandbox) : 'workspaceWrite',
    turn_sandbox_policy: c.turn_sandbox_policy ?? {
      type: 'workspaceWrite',
      networkAccess: true,
    },
    turn_timeout_ms:
      typeof c.turn_timeout_ms === 'number' && c.turn_timeout_ms > 0
        ? c.turn_timeout_ms
        : DEFAULT_TURN_TIMEOUT_MS,
    read_timeout_ms:
      typeof c.read_timeout_ms === 'number' && c.read_timeout_ms > 0
        ? c.read_timeout_ms
        : DEFAULT_READ_TIMEOUT_MS,
    stall_timeout_ms:
      typeof c.stall_timeout_ms === 'number'
        ? c.stall_timeout_ms  // allow <= 0 to disable stall detection (spec S5.3.6)
        : DEFAULT_STALL_TIMEOUT_MS,
  };

  // --- server (extension) ---
  const s = parsed.server ?? {};
  const rawPort = coerceInt(s.port);
  const server: ServerConfig = {
    port: rawPort !== null ? rawPort : null,
  };

  return { tracker, polling, workspace, hooks, agent, codex, server };
}

export {
  DEFAULT_HOOKS_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_WORKSPACE_ROOT,
  DEFAULT_MAX_CONCURRENT_AGENTS,
  DEFAULT_MAX_TURNS,
  DEFAULT_MAX_RETRY_BACKOFF_MS,
  DEFAULT_CODEX_COMMAND,
  DEFAULT_TURN_TIMEOUT_MS,
  DEFAULT_READ_TIMEOUT_MS,
  DEFAULT_STALL_TIMEOUT_MS,
  DEFAULT_ACTIVE_STATES,
  DEFAULT_TERMINAL_STATES,
  DEFAULT_LINEAR_ENDPOINT,
};
