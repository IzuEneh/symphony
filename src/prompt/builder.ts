/**
 * Prompt template builder using Liquid (S5.4, S12.1–S12.4).
 *
 * Strict mode: unknown variables AND unknown filters both throw.
 * Variables:
 *   issue   – all normalized issue fields (Date fields converted to ISO strings)
 *   attempt – integer or null
 */

import { Liquid } from 'liquidjs';
import type { Issue } from '../types.js';
import { SymphonyError, type TemplateErrorKind } from '../types.js';

const DEFAULT_PROMPT = 'You are working on an issue from Linear.';

// Build the Liquid engine once; strictVariables + strictFilters per spec S5.4
const engine = new Liquid({
  strictVariables: true,
  strictFilters: true,
  // Prevent filesystem access — templates are provided as strings
  relativeReference: false,
});

/**
 * Render a per-issue prompt from the workflow template.
 *
 * @param template  The Liquid template string (WORKFLOW.md body).
 * @param issue     Normalized issue object.
 * @param attempt   null for first run; integer for retries/continuations.
 * @returns         Rendered prompt string.
 * @throws          SymphonyError with kind template_parse_error or template_render_error.
 */
export async function buildPrompt(
  template: string,
  issue: Issue,
  attempt: number | null,
): Promise<string> {
  const body = template.trim();
  if (!body) return DEFAULT_PROMPT;

  // Convert issue to a template-safe object: Date fields → ISO strings (S12.2)
  const issueVars = issueToTemplateVars(issue);

  let tpl: ReturnType<typeof engine.parse>;
  try {
    tpl = engine.parse(body);
  } catch (err) {
    throw new SymphonyError(
      'template_parse_error' satisfies TemplateErrorKind,
      `Prompt template parse error: ${String(err)}`,
      err,
    );
  }

  try {
    return await engine.render(tpl, { issue: issueVars, attempt });
  } catch (err) {
    throw new SymphonyError(
      'template_render_error' satisfies TemplateErrorKind,
      `Prompt template render error: ${String(err)}`,
      err,
    );
  }
}

/**
 * Convert an Issue to a template-safe plain object.
 * Date fields become ISO-8601 strings; null stays null.
 */
function issueToTemplateVars(issue: Issue): Record<string, unknown> {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    description: issue.description,
    priority: issue.priority,
    state: issue.state,
    branch_name: issue.branch_name,
    url: issue.url,
    labels: issue.labels,
    blocked_by: issue.blocked_by.map((b) => ({
      id: b.id,
      identifier: b.identifier,
      state: b.state,
    })),
    created_at: issue.created_at?.toISOString() ?? null,
    updated_at: issue.updated_at?.toISOString() ?? null,
  };
}
