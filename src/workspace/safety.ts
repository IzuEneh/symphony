/**
 * Workspace path safety invariants (S9.5).
 *
 * Invariant 1: cwd of agent must equal workspace_path.
 * Invariant 2: workspace_path must be under workspace_root.
 * Invariant 3: workspace key uses only [A-Za-z0-9._-].
 *
 * These checks run before every agent launch.
 */

import { resolve, normalize } from 'node:path';

/**
 * Sanitize an issue identifier to a safe directory name (S4.2, S9.5 Inv 3).
 * Replaces any character not in [A-Za-z0-9._-] with '_'.
 */
export function sanitizeWorkspaceKey(identifier: string): string {
  return identifier.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * Validate that workspacePath is inside workspaceRoot (S9.5 Inv 2).
 * Both paths are normalized to absolute paths before comparison.
 *
 * @throws Error when the path escapes the root.
 */
export function assertPathInRoot(workspacePath: string, workspaceRoot: string): void {
  const absRoot = normalize(resolve(workspaceRoot));
  const absPath = normalize(resolve(workspacePath));

  // The workspace must start with the root directory + path separator to
  // prevent "root = /tmp/foo" being satisfied by "/tmp/foobar".
  const rootWithSep = absRoot.endsWith('/') ? absRoot : absRoot + '/';

  if (absPath !== absRoot && !absPath.startsWith(rootWithSep)) {
    throw new Error(
      `Workspace path containment violation: ${absPath} is not under ${absRoot}`,
    );
  }
}

/**
 * Build the per-issue workspace path deterministically.
 * This does not check whether the directory exists.
 */
export function buildWorkspacePath(workspaceRoot: string, identifier: string): string {
  const key = sanitizeWorkspaceKey(identifier);
  return resolve(workspaceRoot, key);
}
