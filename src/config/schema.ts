/**
 * Zod schemas and ServiceConfig builder (S5.3, S6.4).
 *
 * WORKFLOW.md front matter is parsed into a typed ServiceConfig.
 *
 * Agent backend config (new):
 *   agents:                        # named backends
 *     default:
 *       kind: codex
 *       command: codex app-server
 *     claude:
 *       kind: shell
 *       command: claude --print --model claude-opus-4-5
 *   agent_routing:
 *     by_label:                    # "agent:claude" label → use "claude" backend
 *       "agent:claude": claude
 *     by_state:
 *       "in progress": claude
 *     default: default
 *
 * Backward compat:
 *   A `codex:` top-level block is treated as agents.default (kind: codex).
 *   Existing WORKFLOW.md files work without changes.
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
  CodexAgentConfig,
  ShellAgentConfig,
  AgentBackendConfig,
  AgentRoutingConfig,
  ServerConfig,
  ServiceConfig,
} from '../types.js';

// ---------------------------------------------------------------------------
// Zod schemas (permissive — unknown keys ignored for forward compat)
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

const pollingSchema = z
  .object({ interval_ms: z.union([z.number(), z.string()]).optional() })
  .passthrough();

const workspaceSchema = z
  .object({ root: z.string().optional() })
  .passthrough();

const hooksSchema = z
  .object({
    after_create: z.string().nullable().optional(),
    before_run: z.string().nullable().optional(),
    after_run: z.string().nullable().optional(),
    before_remove: z.string().nullable().optional(),
    timeout_ms: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

const agentSchema = z
  .object({
    max_concurrent_agents: z.union([z.number(), z.string()]).optional(),
    max_turns: z.union([z.number(), z.string()]).optional(),
    max_retry_backoff_ms: z.union([z.number(), z.string()]).optional(),
    max_concurrent_agents_by_state: z.record(z.unknown()).optional(),
  })
  .passthrough();

// Legacy codex block (backward compat)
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

// Per-agent backend entry
const agentBackendEntrySchema = z
  .object({
    kind: z.string().optional(),
    command: z.string().optional(),
    stall_timeout_ms: z.union([z.number(), z.string()]).optional(),
    turn_timeout_ms: z.union([z.number(), z.string()]).optional(),
    env: z.record(z.string()).optional(),
    // codex-specific
    approval_policy: z.string().optional(),
    thread_sandbox: z.string().optional(),
    turn_sandbox_policy: z.unknown().optional(),
    read_timeout_ms: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

const agentRoutingSchema = z
  .object({
    by_label: z.record(z.string()).optional(),
    by_state: z.record(z.string()).optional(),
    default: z.string().optional(),
  })
  .passthrough();

const serverSchema = z
  .object({ port: z.union([z.number(), z.string()]).nullable().optional() })
  .passthrough();

const frontMatterSchema = z
  .object({
    tracker: trackerSchema.optional(),
    polling: pollingSchema.optional(),
    workspace: workspaceSchema.optional(),
    hooks: hooksSchema.optional(),
    agent: agentSchema.optional(),
    // Legacy single-backend config
    codex: codexSchema.optional(),
    // New multi-backend config
    agents: z.record(agentBackendEntrySchema).optional(),
    agent_routing: agentRoutingSchema.optional(),
    server: serverSchema.optional(),
  })
  .passthrough();

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const DEFAULT_HOOKS_TIMEOUT_MS = 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 30_000;
export const DEFAULT_WORKSPACE_ROOT = join(tmpdir(), 'symphony_workspaces');
export const DEFAULT_MAX_CONCURRENT_AGENTS = 10;
export const DEFAULT_MAX_TURNS = 20;
export const DEFAULT_MAX_RETRY_BACKOFF_MS = 300_000;
export const DEFAULT_CODEX_COMMAND = 'codex app-server';
export const DEFAULT_TURN_TIMEOUT_MS = 3_600_000;
export const DEFAULT_READ_TIMEOUT_MS = 5_000;
export const DEFAULT_STALL_TIMEOUT_MS = 300_000;
export const DEFAULT_ACTIVE_STATES = ['Todo', 'In Progress'];
export const DEFAULT_TERMINAL_STATES = ['Closed', 'Cancelled', 'Canceled', 'Duplicate', 'Done'];
export const DEFAULT_LINEAR_ENDPOINT = 'https://api.linear.app/graphql';
export const DEFAULT_AGENT_NAME = 'default';

// ---------------------------------------------------------------------------
// Build typed ServiceConfig from raw parsed front matter
// ---------------------------------------------------------------------------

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

  // --- agent (concurrency, retries) ---
  const a = parsed.agent ?? {};
  const maxConcurrent = coerceInt(a.max_concurrent_agents);
  const maxTurns = coerceInt(a.max_turns);
  const maxBackoff = coerceInt(a.max_retry_backoff_ms);

  const rawByState = (a.max_concurrent_agents_by_state ?? {}) as Record<string, unknown>;
  const byState: Record<string, number> = {};
  for (const [state, cap] of Object.entries(rawByState)) {
    const n = coerceInt(cap);
    if (n !== null && n > 0) byState[state.toLowerCase()] = n;
  }

  const agent: AgentConfig = {
    max_concurrent_agents:
      maxConcurrent !== null && maxConcurrent > 0 ? maxConcurrent : DEFAULT_MAX_CONCURRENT_AGENTS,
    max_turns: maxTurns !== null && maxTurns > 0 ? maxTurns : DEFAULT_MAX_TURNS,
    max_retry_backoff_ms:
      maxBackoff !== null && maxBackoff > 0 ? maxBackoff : DEFAULT_MAX_RETRY_BACKOFF_MS,
    max_concurrent_agents_by_state: byState,
  };

  // --- agent backends ---
  // Priority: explicit `agents:` map > legacy `codex:` block > built-in default
  const agents: Record<string, AgentBackendConfig> = {};

  if (parsed.agents && Object.keys(parsed.agents).length > 0) {
    // New explicit agents map
    for (const [name, raw] of Object.entries(parsed.agents)) {
      const bc = buildBackendConfig(raw as Record<string, unknown>);
      agents[name] = bc;
    }
    // Ensure 'default' exists — if the user didn't define it, add it from
    // the legacy codex block (or hardcoded defaults)
    if (!agents[DEFAULT_AGENT_NAME]) {
      agents[DEFAULT_AGENT_NAME] = buildDefaultCodexConfig(parsed.codex ?? {});
    }
  } else {
    // Backward compat: use codex: block as agents.default
    agents[DEFAULT_AGENT_NAME] = buildDefaultCodexConfig(parsed.codex ?? {});
  }

  // --- agent routing ---
  const r = parsed.agent_routing ?? {};
  const rawByLabel = (r.by_label ?? {}) as Record<string, string>;
  const rawByStateRouting = (r.by_state ?? {}) as Record<string, string>;

  // Normalize keys to lowercase
  const routingByLabel: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawByLabel)) {
    routingByLabel[k.toLowerCase()] = v;
  }
  const routingByState: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawByStateRouting)) {
    routingByState[k.toLowerCase()] = v;
  }

  const agent_routing: AgentRoutingConfig = {
    by_label: routingByLabel,
    by_state: routingByState,
    default: r.default ? String(r.default) : DEFAULT_AGENT_NAME,
  };

  // --- server (extension) ---
  const s = parsed.server ?? {};
  const rawPort = coerceInt(s.port);
  const serverCfg: ServerConfig = { port: rawPort !== null ? rawPort : null };

  return { tracker, polling, workspace, hooks, agent, agents, agent_routing, server: serverCfg };
}

// ---------------------------------------------------------------------------
// Backend config builders
// ---------------------------------------------------------------------------

function buildBackendConfig(raw: Record<string, unknown>): AgentBackendConfig {
  const kind = raw['kind'] ? String(raw['kind']) : 'codex';
  const envRaw = raw['env'];
  const env = typeof envRaw === 'object' && envRaw !== null && !Array.isArray(envRaw)
    ? resolveEnvMap(envRaw as Record<string, unknown>)
    : {};

  if (kind === 'shell') {
    const shellCfg: ShellAgentConfig = {
      kind: 'shell',
      command: raw['command'] ? String(raw['command']) : 'echo "no command configured"',
      stall_timeout_ms: coerceStallTimeout(raw['stall_timeout_ms']),
      turn_timeout_ms: coerceTurnTimeout(raw['turn_timeout_ms']),
      env,
    };
    return shellCfg;
  }

  // Default: codex
  return buildCodexConfig(raw, env);
}

function buildDefaultCodexConfig(raw: Record<string, unknown>): CodexAgentConfig {
  return buildCodexConfig(raw, {});
}

function buildCodexConfig(raw: Record<string, unknown>, env: Record<string, string>): CodexAgentConfig {
  return {
    kind: 'codex',
    command: raw['command'] ? String(raw['command']) : DEFAULT_CODEX_COMMAND,
    approval_policy: raw['approval_policy'] ? String(raw['approval_policy']) : 'never',
    thread_sandbox: raw['thread_sandbox'] ? String(raw['thread_sandbox']) : 'workspaceWrite',
    turn_sandbox_policy: raw['turn_sandbox_policy'] ?? { type: 'workspaceWrite', networkAccess: true },
    turn_timeout_ms: coerceTurnTimeout(raw['turn_timeout_ms']),
    read_timeout_ms:
      typeof raw['read_timeout_ms'] === 'number' && raw['read_timeout_ms'] > 0
        ? raw['read_timeout_ms']
        : DEFAULT_READ_TIMEOUT_MS,
    stall_timeout_ms: coerceStallTimeout(raw['stall_timeout_ms']),
    env,
  };
}

function coerceTurnTimeout(v: unknown): number {
  const n = coerceInt(v);
  return n !== null && n > 0 ? n : DEFAULT_TURN_TIMEOUT_MS;
}

function coerceStallTimeout(v: unknown): number {
  // Allow <= 0 to disable stall detection
  const n = coerceInt(v);
  return n !== null ? n : DEFAULT_STALL_TIMEOUT_MS;
}

/** Resolve $VAR references in env map values */
function resolveEnvMap(raw: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const str = String(v ?? '');
    const resolved = str.startsWith('$')
      ? (resolveOptionalEnvVar(str) ?? str)
      : str;
    result[k] = resolved;
  }
  return result;
}
