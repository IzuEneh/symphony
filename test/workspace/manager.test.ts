/**
 * Workspace manager tests (S17.2)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceManager } from '../../src/workspace/manager.js';
import type { HooksConfig } from '../../src/types.js';

const NO_HOOKS: HooksConfig = {
  after_create: null,
  before_run: null,
  after_run: null,
  before_remove: null,
  timeout_ms: 5000,
};

let testRoot: string;

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'symphony-test-'));
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

describe('WorkspaceManager.createForIssue', () => {
  it('creates workspace directory for new issue', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const ws = await mgr.createForIssue('MT-1');
    expect(ws.created_now).toBe(true);
    expect(ws.workspace_key).toBe('MT-1');
    const s = await stat(ws.path);
    expect(s.isDirectory()).toBe(true);
  });

  it('reuses existing workspace directory', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const ws1 = await mgr.createForIssue('MT-2');
    expect(ws1.created_now).toBe(true);
    const ws2 = await mgr.createForIssue('MT-2');
    expect(ws2.created_now).toBe(false);
    expect(ws1.path).toBe(ws2.path);
  });

  it('sanitizes identifier in workspace key', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const ws = await mgr.createForIssue('issue #42');
    expect(ws.workspace_key).toBe('issue__42');
    expect(ws.path).toContain('issue__42');
  });

  it('produces deterministic paths per identifier', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const path1 = mgr.getWorkspacePath('ABC-100');
    const path2 = mgr.getWorkspacePath('ABC-100');
    expect(path1).toBe(path2);
  });

  it('runs after_create hook only on new workspace creation', async () => {
    const markerPath = join(testRoot, 'hook-ran');
    const hooks: HooksConfig = {
      ...NO_HOOKS,
      after_create: `touch ${markerPath}`,
    };
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks });

    const ws1 = await mgr.createForIssue('MT-3');
    expect(ws1.created_now).toBe(true);
    const s1 = await stat(markerPath);
    expect(s1.isFile()).toBe(true);

    // Second creation: hook should NOT run again (workspace already exists)
    await rm(markerPath);
    const ws2 = await mgr.createForIssue('MT-3');
    expect(ws2.created_now).toBe(false);
    let markerExists = false;
    try { await stat(markerPath); markerExists = true; } catch { /* expected */ }
    expect(markerExists).toBe(false);
  });
});

describe('WorkspaceManager.removeWorkspace', () => {
  it('removes an existing workspace directory', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const ws = await mgr.createForIssue('MT-4');
    await mgr.removeWorkspace(ws.path);
    let existed = false;
    try { await stat(ws.path); existed = true; } catch { /* expected */ }
    expect(existed).toBe(false);
  });

  it('does nothing when workspace does not exist', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    const nonExistentPath = join(testRoot, 'MT-9999');
    await expect(mgr.removeWorkspace(nonExistentPath)).resolves.not.toThrow();
  });

  it('rejects removal of path outside root (safety invariant)', async () => {
    const mgr = new WorkspaceManager({ workspaceRoot: testRoot, hooks: NO_HOOKS });
    // Should log and return silently (no throw) but also not delete anything
    await expect(mgr.removeWorkspace('/etc')).resolves.not.toThrow();
  });
});
