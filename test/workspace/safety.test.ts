/**
 * Workspace safety invariants tests (S17.2, S9.5)
 */

import { describe, it, expect } from 'vitest';
import { sanitizeWorkspaceKey, buildWorkspacePath, assertPathInRoot } from '../../src/workspace/safety.js';

describe('sanitizeWorkspaceKey', () => {
  it('preserves alphanumeric and allowed chars', () => {
    expect(sanitizeWorkspaceKey('ABC-123')).toBe('ABC-123');
    expect(sanitizeWorkspaceKey('my.project_work')).toBe('my.project_work');
  });

  it('replaces disallowed characters with _', () => {
    expect(sanitizeWorkspaceKey('issue #42')).toBe('issue__42');
    expect(sanitizeWorkspaceKey('foo/bar')).toBe('foo_bar');
    expect(sanitizeWorkspaceKey('a@b:c')).toBe('a_b_c');
  });

  it('produces deterministic output for the same input', () => {
    const key = 'MT-649';
    expect(sanitizeWorkspaceKey(key)).toBe(sanitizeWorkspaceKey(key));
  });

  it('handles empty string', () => {
    expect(sanitizeWorkspaceKey('')).toBe('');
  });
});

describe('buildWorkspacePath', () => {
  it('builds deterministic absolute path', () => {
    const root = '/tmp/workspaces';
    const path1 = buildWorkspacePath(root, 'ABC-1');
    const path2 = buildWorkspacePath(root, 'ABC-1');
    expect(path1).toBe(path2);
    expect(path1).toMatch(/^\/tmp\/workspaces\/ABC-1$/);
  });

  it('sanitizes identifier in path', () => {
    const path = buildWorkspacePath('/tmp/ws', 'issue #42');
    expect(path).toMatch(/issue__42/);
  });
});

describe('assertPathInRoot', () => {
  it('accepts a path directly inside root', () => {
    expect(() => assertPathInRoot('/tmp/ws/ABC-1', '/tmp/ws')).not.toThrow();
  });

  it('accepts a nested path inside root', () => {
    expect(() => assertPathInRoot('/tmp/ws/ABC-1/subdir', '/tmp/ws')).not.toThrow();
  });

  it('rejects a path outside root', () => {
    expect(() => assertPathInRoot('/etc/passwd', '/tmp/ws')).toThrow();
  });

  it('rejects a path that is a sibling of root (prefix attack)', () => {
    // /tmp/symphony_workspaces_evil should NOT be inside /tmp/symphony_workspaces
    expect(() =>
      assertPathInRoot('/tmp/symphony_workspaces_evil', '/tmp/symphony_workspaces'),
    ).toThrow();
  });

  it('accepts root path itself', () => {
    expect(() => assertPathInRoot('/tmp/ws', '/tmp/ws')).not.toThrow();
  });
});
