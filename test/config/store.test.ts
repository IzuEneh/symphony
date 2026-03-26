/**
 * Config store tests (S17.1)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initConfigStore, getConfig, reloadConfig, validateConfig, _resetConfigStore } from '../../src/config/store.js';

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'symphony-store-'));
  _resetConfigStore();
});

afterEach(async () => {
  _resetConfigStore();
  await rm(testDir, { recursive: true, force: true });
});

const VALID_WORKFLOW = `---
tracker:
  kind: linear
  api_key: test-key
  project_slug: my-project
---
Do work on {{ issue.title }}`;

describe('initConfigStore', () => {
  it('loads and parses a valid workflow file', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, VALID_WORKFLOW);
    await initConfigStore(path);
    const cfg = getConfig();
    expect(cfg.tracker.kind).toBe('linear');
    expect(cfg.tracker.api_key).toBe('test-key');
    expect(cfg.tracker.project_slug).toBe('my-project');
  });

  it('throws missing_workflow_file for nonexistent file', async () => {
    await expect(initConfigStore('/nonexistent/WORKFLOW.md')).rejects.toThrow();
  });
});

describe('reloadConfig', () => {
  it('reloads and updates config on valid change', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, VALID_WORKFLOW);
    await initConfigStore(path);

    const updated = VALID_WORKFLOW.replace('my-project', 'updated-project');
    await writeFile(path, updated);
    const ok = await reloadConfig();
    expect(ok).toBe(true);
    expect(getConfig().tracker.project_slug).toBe('updated-project');
  });

  it('keeps last good config on invalid reload', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, VALID_WORKFLOW);
    await initConfigStore(path);
    const originalSlug = getConfig().tracker.project_slug;

    // Write invalid YAML
    await writeFile(path, '---\n[invalid yaml\n---\nBody');
    const ok = await reloadConfig();
    expect(ok).toBe(false);
    // Config unchanged
    expect(getConfig().tracker.project_slug).toBe(originalSlug);
  });

  it('returns false when not initialized', async () => {
    const ok = await reloadConfig();
    expect(ok).toBe(false);
  });
});

describe('validateConfig', () => {
  it('returns null for valid config', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, VALID_WORKFLOW);
    await initConfigStore(path);
    expect(validateConfig()).toBeNull();
  });

  it('returns error for missing api_key', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, `---\ntracker:\n  kind: linear\n  project_slug: test\n---\nBody`);
    await initConfigStore(path);
    const err = validateConfig();
    expect(err).not.toBeNull();
    expect(err!.kind).toBe('missing_tracker_api_key');
  });

  it('returns error for missing project_slug', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, `---\ntracker:\n  kind: linear\n  api_key: key\n---\nBody`);
    await initConfigStore(path);
    const err = validateConfig();
    expect(err).not.toBeNull();
    expect(err!.kind).toBe('missing_tracker_project_slug');
  });

  it('returns error for unsupported tracker kind', async () => {
    const path = join(testDir, 'WORKFLOW.md');
    await writeFile(path, `---\ntracker:\n  kind: github\n  api_key: key\n  project_slug: test\n---\nBody`);
    await initConfigStore(path);
    const err = validateConfig();
    expect(err).not.toBeNull();
    expect(err!.kind).toBe('unsupported_tracker_kind');
  });
});
