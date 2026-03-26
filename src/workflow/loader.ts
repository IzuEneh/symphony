/**
 * WORKFLOW.md loader (S5.1, S5.2).
 *
 * Reads the file, splits optional YAML front matter from the prompt body,
 * parses the YAML, validates it is a map, and returns a WorkflowDefinition.
 *
 * All errors are typed so callers can surface them accurately (S5.5).
 */

import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { SymphonyError, type WorkflowDefinition, type WorkflowErrorKind } from '../types.js';

/**
 * Load and parse a WORKFLOW.md file.
 *
 * @param filePath  Absolute or relative path to the workflow file.
 * @returns         Parsed workflow definition.
 * @throws          SymphonyError with kind `missing_workflow_file`,
 *                  `workflow_parse_error`, or `workflow_front_matter_not_a_map`.
 */
export async function loadWorkflow(filePath: string): Promise<WorkflowDefinition> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (err) {
    throw new SymphonyError(
      'missing_workflow_file' satisfies WorkflowErrorKind,
      `Cannot read workflow file: ${filePath}`,
      err,
    );
  }

  return parseWorkflowContent(content);
}

/**
 * Parse raw WORKFLOW.md content (separated for testing without filesystem).
 */
export function parseWorkflowContent(content: string): WorkflowDefinition {
  // Detect YAML front matter: file starts with "---\n" (or "---\r\n")
  if (!content.startsWith('---')) {
    // No front matter — entire file is the prompt body
    return { config: {}, prompt_template: content.trim() };
  }

  // Find the closing "---" fence (must be on its own line)
  const afterFirstFence = content.slice(3); // skip opening "---"
  const closingMatch = /\r?\n---(\r?\n|$)/.exec(afterFirstFence);

  if (!closingMatch) {
    // No closing fence found; treat content as prompt body only
    return { config: {}, prompt_template: content.trim() };
  }

  const fenceYaml = afterFirstFence.slice(0, closingMatch.index);
  const afterFence = afterFirstFence.slice(closingMatch.index + closingMatch[0].length);

  let parsed: unknown;
  try {
    parsed = parseYaml(fenceYaml);
  } catch (err) {
    throw new SymphonyError(
      'workflow_parse_error' satisfies WorkflowErrorKind,
      `YAML front matter parse error: ${String(err)}`,
      err,
    );
  }

  // null or missing front matter is treated as an empty config
  if (parsed === null || parsed === undefined) {
    return { config: {}, prompt_template: afterFence.trim() };
  }

  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SymphonyError(
      'workflow_front_matter_not_a_map' satisfies WorkflowErrorKind,
      'WORKFLOW.md front matter must be a YAML map/object, not a scalar or array',
    );
  }

  return {
    config: parsed as Record<string, unknown>,
    prompt_template: afterFence.trim(),
  };
}
