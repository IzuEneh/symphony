/**
 * Workflow loader tests (S17.1)
 */

import { describe, it, expect } from 'vitest';
import { parseWorkflowContent } from '../../src/workflow/loader.js';
import { SymphonyError } from '../../src/types.js';

describe('parseWorkflowContent', () => {
  it('returns empty config + full body when no front matter', () => {
    const result = parseWorkflowContent('Hello world');
    expect(result.config).toEqual({});
    expect(result.prompt_template).toBe('Hello world');
  });

  it('trims the prompt body', () => {
    const result = parseWorkflowContent('\n\n  Hello  \n\n');
    expect(result.prompt_template).toBe('Hello');
  });

  it('parses YAML front matter and splits from body', () => {
    const content = `---
tracker:
  kind: linear
  project_slug: my-project
---
Do some work`;
    const result = parseWorkflowContent(content);
    expect(result.config).toEqual({
      tracker: { kind: 'linear', project_slug: 'my-project' },
    });
    expect(result.prompt_template).toBe('Do some work');
  });

  it('returns empty body when body is empty after front matter', () => {
    const content = `---
tracker:
  kind: linear
---`;
    const result = parseWorkflowContent(content);
    expect(result.prompt_template).toBe('');
  });

  it('returns empty config when front matter is empty', () => {
    const content = `---
---
Body text`;
    const result = parseWorkflowContent(content);
    expect(result.config).toEqual({});
    expect(result.prompt_template).toBe('Body text');
  });

  it('throws workflow_parse_error on invalid YAML', () => {
    const content = `---
key: [unclosed
---
Body`;
    expect(() => parseWorkflowContent(content)).toThrow(SymphonyError);
    try {
      parseWorkflowContent(content);
    } catch (e) {
      expect((e as SymphonyError).kind).toBe('workflow_parse_error');
    }
  });

  it('throws workflow_front_matter_not_a_map when front matter is a scalar', () => {
    const content = `---
just a string
---
Body`;
    expect(() => parseWorkflowContent(content)).toThrow(SymphonyError);
    try {
      parseWorkflowContent(content);
    } catch (e) {
      expect((e as SymphonyError).kind).toBe('workflow_front_matter_not_a_map');
    }
  });

  it('throws workflow_front_matter_not_a_map when front matter is an array', () => {
    const content = `---
- item1
- item2
---
Body`;
    expect(() => parseWorkflowContent(content)).toThrow(SymphonyError);
    try {
      parseWorkflowContent(content);
    } catch (e) {
      expect((e as SymphonyError).kind).toBe('workflow_front_matter_not_a_map');
    }
  });

  it('treats no closing fence as no front matter', () => {
    const content = `---
This looks like front matter but has no closing fence`;
    const result = parseWorkflowContent(content);
    expect(result.config).toEqual({});
  });

  it('handles windows line endings in front matter', () => {
    const content = '---\r\nkey: value\r\n---\r\nBody';
    const result = parseWorkflowContent(content);
    expect(result.config).toEqual({ key: 'value' });
    expect(result.prompt_template).toBe('Body');
  });
});
