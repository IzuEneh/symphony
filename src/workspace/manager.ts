/**
 * Workspace manager (S9.1, S9.2).
 *
 * Maps issue identifiers to deterministic workspace paths, creates missing
 * directories, runs lifecycle hooks, and removes workspaces on cleanup.
 */

import { mkdir, rm, stat } from 'node:fs/promises';
import { logger } from '../logger.js';
import { runHook } from './hooks.js';
import { sanitizeWorkspaceKey, buildWorkspacePath, assertPathInRoot } from './safety.js';
import type { Workspace, HooksConfig } from '../types.js';
import { SymphonyError } from '../types.js';

export interface WorkspaceManagerOptions {
  workspaceRoot: string;
  hooks: HooksConfig;
}

export class WorkspaceManager {
  constructor(private readonly opts: WorkspaceManagerOptions) {}

  /**
   * Create or reuse the workspace for an issue.
   *
   * Algorithm (S9.2):
   * 1. Sanitize identifier → workspace_key.
   * 2. Compute path under workspace root.
   * 3. Validate path containment.
   * 4. Ensure directory exists; set created_now flag.
   * 5. If created_now, run after_create hook.
   *
   * @throws SymphonyError on hook failure or path containment violation.
   */
  async createForIssue(identifier: string): Promise<Workspace> {
    const workspace_key = sanitizeWorkspaceKey(identifier);
    const path = buildWorkspacePath(this.opts.workspaceRoot, identifier);

    // Safety invariant 2 (S9.5): must be under configured root
    assertPathInRoot(path, this.opts.workspaceRoot);

    // Check whether the directory already exists
    let created_now = false;
    try {
      const s = await stat(path);
      if (!s.isDirectory()) {
        throw new SymphonyError(
          'invalid_workspace_path',
          `Workspace path exists but is not a directory: ${path}`,
        );
      }
      // Directory already exists — reuse
      created_now = false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        // Create the directory
        await mkdir(path, { recursive: true });
        created_now = true;
      } else if (err instanceof SymphonyError) {
        throw err;
      } else {
        throw new SymphonyError(
          'workspace_create_error',
          `Failed to stat workspace directory: ${path}: ${String(err)}`,
          err,
        );
      }
    }

    const workspace: Workspace = { path, workspace_key, created_now };

    // Run after_create only on fresh creation
    if (created_now && this.opts.hooks.after_create) {
      const result = await runHook(
        this.opts.hooks.after_create,
        path,
        this.opts.hooks.timeout_ms,
        'after_create',
      );
      if (!result.success) {
        // after_create failure is fatal to workspace creation (S9.4)
        // Clean up the partially-created directory (S9.3)
        await rm(path, { recursive: true, force: true });
        throw new SymphonyError(
          'hook_failed',
          `after_create hook failed for ${identifier}`,
        );
      }
    }

    return workspace;
  }

  /**
   * Remove a workspace directory, optionally running before_remove first.
   * Hook failures are logged and ignored (S9.4).
   */
  async removeWorkspace(workspacePath: string): Promise<void> {
    const log = logger.child({ workspace: workspacePath });

    // Check path containment before deletion
    try {
      assertPathInRoot(workspacePath, this.opts.workspaceRoot);
    } catch (err) {
      log.error('workspace removal rejected — path outside root', {
        error: String(err),
      });
      return;
    }

    // Check directory exists before running hook
    try {
      const s = await stat(workspacePath);
      if (!s.isDirectory()) {
        log.warn('workspace path is not a directory, skipping removal');
        return;
      }
    } catch {
      // Already gone; nothing to do
      return;
    }

    // before_remove hook — failure is logged and ignored (S9.4)
    if (this.opts.hooks.before_remove) {
      const result = await runHook(
        this.opts.hooks.before_remove,
        workspacePath,
        this.opts.hooks.timeout_ms,
        'before_remove',
      );
      if (!result.success) {
        log.warn('before_remove hook failed — proceeding with removal anyway');
      }
    }

    try {
      await rm(workspacePath, { recursive: true, force: true });
      log.info('workspace removed');
    } catch (err) {
      log.error('workspace removal failed', { error: String(err) });
    }
  }

  /** Compute the deterministic workspace path for an identifier without touching the filesystem. */
  getWorkspacePath(identifier: string): string {
    return buildWorkspacePath(this.opts.workspaceRoot, identifier);
  }

  /** Exposed for tests */
  getRoot(): string {
    return this.opts.workspaceRoot;
  }
}
