/**
 * Workspace hook execution tests (S17.2)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHook } from '../../src/workspace/hooks.js';

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'symphony-hooks-'));
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

describe('runHook', () => {
  it('returns success=true for a passing hook', async () => {
    const result = await runHook('echo hello', testDir, 5000, 'test');
    expect(result.success).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(0);
  });

  it('returns success=false for a failing hook', async () => {
    const result = await runHook('exit 1', testDir, 5000, 'test');
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it('runs hook with cwd set to workspace path', async () => {
    const markerPath = join(testDir, 'marker.txt');
    const result = await runHook('touch marker.txt', testDir, 5000, 'test');
    expect(result.success).toBe(true);
    const s = await stat(markerPath);
    expect(s.isFile()).toBe(true);
  });

  it('returns timedOut=true when hook exceeds timeout', async () => {
    const result = await runHook('sleep 10', testDir, 200, 'test');
    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(true);
  }, 5000);

  it('captures stdout in result', async () => {
    const result = await runHook('echo "hello world"', testDir, 5000, 'test');
    expect(result.stdout).toContain('hello world');
  });
});
