/**
 * Issue normalization tests (S17.3)
 */

import { describe, it, expect } from 'vitest';
import { normalizeIssue, normalizeMinimalIssue, type LinearIssueNode } from '../../src/tracker/normalize.js';

const baseNode: LinearIssueNode = {
  id: 'issue-1',
  identifier: 'MT-1',
  title: 'Test Issue',
  description: 'A description',
  priority: 1,
  branchName: 'feature/mt-1',
  url: 'https://linear.app/mt-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  state: { name: 'In Progress' },
  labels: { nodes: [{ name: 'Bug' }, { name: 'Frontend' }] },
  inverseRelations: { nodes: [] },
};

describe('normalizeIssue', () => {
  it('maps all basic fields correctly', () => {
    const issue = normalizeIssue(baseNode);
    expect(issue.id).toBe('issue-1');
    expect(issue.identifier).toBe('MT-1');
    expect(issue.title).toBe('Test Issue');
    expect(issue.description).toBe('A description');
    expect(issue.priority).toBe(1);
    expect(issue.state).toBe('In Progress');
    expect(issue.branch_name).toBe('feature/mt-1');
    expect(issue.url).toBe('https://linear.app/mt-1');
  });

  it('normalizes labels to lowercase', () => {
    const issue = normalizeIssue(baseNode);
    expect(issue.labels).toEqual(['bug', 'frontend']);
  });

  it('derives blocked_by from inverseRelations of type "blocks"', () => {
    const node: LinearIssueNode = {
      ...baseNode,
      inverseRelations: {
        nodes: [
          { type: 'blocks', issue: { id: 'b-1', identifier: 'MT-0', state: { name: 'Todo' } } },
          { type: 'depends_on', issue: { id: 'b-2', identifier: 'MT-2', state: { name: 'Done' } } },
        ],
      },
    };
    const issue = normalizeIssue(node);
    expect(issue.blocked_by).toHaveLength(1);
    expect(issue.blocked_by[0].id).toBe('b-1');
    expect(issue.blocked_by[0].identifier).toBe('MT-0');
    expect(issue.blocked_by[0].state).toBe('Todo');
  });

  it('ignores blockers with null issue', () => {
    const node: LinearIssueNode = {
      ...baseNode,
      inverseRelations: { nodes: [{ type: 'blocks', issue: null }] },
    };
    const issue = normalizeIssue(node);
    expect(issue.blocked_by).toHaveLength(0);
  });

  it('sets priority to null for non-integer values', () => {
    const issue = normalizeIssue({ ...baseNode, priority: undefined });
    expect(issue.priority).toBeNull();
  });

  it('parses created_at and updated_at as Date objects', () => {
    const issue = normalizeIssue(baseNode);
    expect(issue.created_at).toBeInstanceOf(Date);
    expect(issue.updated_at).toBeInstanceOf(Date);
  });

  it('sets timestamps to null for missing values', () => {
    const issue = normalizeIssue({ ...baseNode, createdAt: null, updatedAt: undefined });
    expect(issue.created_at).toBeNull();
    expect(issue.updated_at).toBeNull();
  });

  it('handles missing optional fields gracefully', () => {
    const minimal: LinearIssueNode = {
      id: 'x',
      identifier: 'X-1',
      title: 'Min',
      state: { name: 'Todo' },
    };
    const issue = normalizeIssue(minimal);
    expect(issue.description).toBeNull();
    expect(issue.labels).toEqual([]);
    expect(issue.blocked_by).toEqual([]);
    expect(issue.branch_name).toBeNull();
  });
});

describe('normalizeMinimalIssue', () => {
  it('maps id, identifier, state', () => {
    const result = normalizeMinimalIssue({ id: 'abc', identifier: 'MT-5', state: { name: 'Done' } });
    expect(result).toEqual({ id: 'abc', identifier: 'MT-5', state: 'Done' });
  });

  it('uses empty string for missing state', () => {
    const result = normalizeMinimalIssue({ id: 'abc', identifier: 'MT-5' });
    expect(result.state).toBe('');
  });
});
