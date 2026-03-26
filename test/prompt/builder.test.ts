/**
 * Prompt builder tests (S17.1 partial)
 */

import { describe, it, expect } from 'vitest';
import { buildPrompt } from '../../src/prompt/builder.js';
import type { Issue } from '../../src/types.js';
import { SymphonyError } from '../../src/types.js';

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-1',
    identifier: 'MT-1',
    title: 'Fix the bug',
    description: 'Something is broken',
    priority: 1,
    state: 'In Progress',
    branch_name: null,
    url: 'https://linear.app/mt-1',
    labels: ['bug', 'backend'],
    blocked_by: [],
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: null,
    ...overrides,
  };
}

describe('buildPrompt', () => {
  it('renders issue fields in the template', async () => {
    const template = 'Issue: {{ issue.identifier }} - {{ issue.title }}';
    const result = await buildPrompt(template, makeIssue(), null);
    expect(result).toBe('Issue: MT-1 - Fix the bug');
  });

  it('renders attempt variable', async () => {
    const template = 'Attempt: {{ attempt }}';
    expect(await buildPrompt(template, makeIssue(), 2)).toBe('Attempt: 2');
  });

  it('renders null attempt as empty string (Liquid undefined)', async () => {
    const template = 'Attempt: {{ attempt }}';
    const result = await buildPrompt(template, makeIssue(), null);
    expect(result).toBe('Attempt: ');
  });

  it('returns default prompt when template is empty', async () => {
    const result = await buildPrompt('', makeIssue(), null);
    expect(result).toBe('You are working on an issue from Linear.');
  });

  it('returns default prompt when template is only whitespace', async () => {
    const result = await buildPrompt('   \n  ', makeIssue(), null);
    expect(result).toBe('You are working on an issue from Linear.');
  });

  it('throws template_render_error on unknown variable (strict mode)', async () => {
    const template = '{{ issue.nonexistent_field_xyz }}';
    await expect(buildPrompt(template, makeIssue(), null)).rejects.toThrow(SymphonyError);
    try {
      await buildPrompt(template, makeIssue(), null);
    } catch (e) {
      expect((e as SymphonyError).kind).toBe('template_render_error');
    }
  });

  it('throws template_render_error on unknown filter (strict mode)', async () => {
    const template = '{{ issue.title | unknown_filter }}';
    await expect(buildPrompt(template, makeIssue(), null)).rejects.toThrow(SymphonyError);
  });

  it('renders labels array', async () => {
    const template = '{% for label in issue.labels %}{{ label }} {% endfor %}';
    const result = await buildPrompt(template, makeIssue(), null);
    expect(result).toContain('bug');
    expect(result).toContain('backend');
  });

  it('converts Date fields to ISO strings', async () => {
    const template = '{{ issue.created_at }}';
    const result = await buildPrompt(template, makeIssue(), null);
    expect(result).toContain('2026-01-01');
  });

  it('renders null description as empty string', async () => {
    const template = '{{ issue.description }}';
    const result = await buildPrompt(template, makeIssue({ description: null }), null);
    expect(result).toBe('');
  });
});
