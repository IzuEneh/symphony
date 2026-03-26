/**
 * Config value resolution helpers (S6.1).
 *
 * Handles:
 * - $VAR_NAME → process.env[VAR_NAME]  (for API keys and path fields)
 * - ~ expansion for filesystem path fields
 *
 * Rules from spec:
 *   - Apply expansion only to values intended to be local filesystem paths.
 *   - Do NOT rewrite URIs or arbitrary shell command strings.
 *   - $VAR resolving to empty string is treated as missing (null).
 */

import { homedir } from 'node:os';

/** Pattern: bare $UPPER_CASE_VAR (may be whole value or prefix of nothing) */
const ENV_VAR_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)$/;

/**
 * Resolve a string that may be a `$VAR_NAME` reference.
 * Returns null if the variable is unset or resolves to an empty string.
 * Returns the original value if it is not a `$VAR` reference.
 */
export function resolveEnvVar(value: string): string | null {
  const match = ENV_VAR_RE.exec(value);
  if (!match) return value;
  const resolved = process.env[match[1]] ?? '';
  return resolved === '' ? null : resolved;
}

/**
 * Resolve an optional `$VAR` reference. Returns the literal value when the
 * input is not a `$VAR` reference. Returns null when the variable is missing
 * or empty.
 */
export function resolveOptionalEnvVar(value: string | null | undefined): string | null {
  if (value == null) return null;
  return resolveEnvVar(value);
}

/**
 * Expand a path value:
 * 1. If the value is `$VAR_NAME`, resolve from environment.
 * 2. Expand a leading `~` to the user's home directory.
 *
 * Returns null when $VAR is present but resolves to empty.
 * Preserves bare names without path separators (relative roots, spec S5.3.3).
 */
export function expandPath(value: string | null | undefined): string | null {
  if (value == null || value === '') return null;

  // $VAR indirection first
  if (ENV_VAR_RE.test(value)) {
    const resolved = resolveEnvVar(value);
    if (resolved === null) return null;
    return expandTilde(resolved);
  }

  return expandTilde(value);
}

function expandTilde(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return homedir() + p.slice(1);
  }
  return p;
}

/**
 * Coerce a value that may be a string integer to a number.
 * Returns null when the value is null/undefined/NaN.
 */
export function coerceInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : parseInt(String(value), 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * Coerce to a positive integer; returns the fallback when invalid.
 */
export function coercePositiveInt(value: unknown, fallback: number): number {
  const n = coerceInt(value);
  return n !== null && n > 0 ? n : fallback;
}
