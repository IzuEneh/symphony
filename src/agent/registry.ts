/**
 * Agent backend registry and routing (S8.2 extension).
 *
 * Resolves the correct named AgentBackend for a given issue using:
 *   1. Issue labels — any label matching a key in routing.by_label.
 *      Convention: label "agent:<name>" maps to backend <name>.
 *      Example: issue label "agent:claude" → use backend named "claude".
 *   2. Issue state (normalized lowercase) matching routing.by_state.
 *   3. routing.default fallback.
 *
 * Backends are instantiated once per name and cached for the process lifetime.
 * Each backend instance is stateless at construction — sessions are created
 * per-issue via startSession().
 */

import type { Issue, AgentBackendConfig, AgentRoutingConfig, ServiceConfig } from '../types.js';
import type { AgentBackend } from './backend.js';
import { CodexBackend } from './codex-backend.js';
import { ShellBackend } from './shell-backend.js';
import { logger } from '../logger.js';

// ---------------------------------------------------------------------------
// Backend cache (process-lifetime singletons keyed by backend name)
// ---------------------------------------------------------------------------

const cache = new Map<string, AgentBackend>();

/** Flush the cache (useful in tests between config reloads) */
export function resetBackendCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Resolve the backend for an issue
// ---------------------------------------------------------------------------

/**
 * Return the AgentBackend that should handle the given issue.
 *
 * Resolution order:
 *   1. by_label: first issue label (already lowercase) found in routing.by_label
 *   2. by_state: issue state (lowercase) in routing.by_state
 *   3. routing.default
 *
 * Falls back to the default backend if the resolved name is not in `agents`.
 */
export function resolveBackend(issue: Issue, config: ServiceConfig): AgentBackend {
  const routing = config.agent_routing;
  const agents = config.agents;

  const name = resolveAgentName(issue, routing, agents);
  return getOrCreate(name, agents[name]);
}

/**
 * Return the named backend directly (bypasses routing).
 * Useful for testing or explicit override.
 */
export function getBackendByName(name: string, config: ServiceConfig): AgentBackend {
  const cfg = config.agents[name];
  if (!cfg) throw new Error(`Unknown agent backend: "${name}"`);
  return getOrCreate(name, cfg);
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

function resolveAgentName(
  issue: Issue,
  routing: AgentRoutingConfig,
  agents: Record<string, AgentBackendConfig>,
): string {
  // 1. Label matching (labels are already lowercase, spec S4.1.1)
  for (const label of issue.labels) {
    const mapped = routing.by_label[label];
    if (mapped && agents[mapped]) return mapped;
  }

  // 2. State matching (normalize to lowercase)
  const stateLower = issue.state.toLowerCase();
  const stateRouted = routing.by_state[stateLower];
  if (stateRouted && agents[stateRouted]) return stateRouted;

  // 3. Default
  const def = routing.default;
  if (agents[def]) return def;

  // Emergency fallback: first available agent
  const first = Object.keys(agents)[0];
  if (first) {
    logger.warn('agent routing default not found — using first available', {
      wanted: def,
      using: first,
    });
    return first;
  }

  throw new Error('No agent backends configured');
}

function getOrCreate(name: string, cfg: AgentBackendConfig): AgentBackend {
  const existing = cache.get(name);
  if (existing) return existing;

  const backend = instantiate(name, cfg);
  cache.set(name, backend);
  return backend;
}

function instantiate(name: string, cfg: AgentBackendConfig): AgentBackend {
  switch (cfg.kind) {
    case 'codex':
      return new CodexBackend(name);
    case 'shell':
      return new ShellBackend(name);
    default: {
      // Exhaustive check — if a new kind is added to the union without
      // a case here, TypeScript will error.
      const _exhaustive: never = cfg;
      throw new Error(`Unknown agent backend kind: ${(_exhaustive as AgentBackendConfig).kind}`);
    }
  }
}
