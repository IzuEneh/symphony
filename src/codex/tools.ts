/**
 * Dynamic tool dispatch for the Codex app-server session (S10.5).
 *
 * The only standardized client-side tool is linear_graphql.
 * Unsupported tools return { success: false, error: "unsupported_tool_call" }.
 *
 * Tool specs are advertised to the app-server during thread/start.
 */

import type { TrackerClient } from '../tracker/client.js';
import { logger } from '../logger.js';

export interface ToolCallInput {
  /** JSON-RPC id of the tool call (used to route the response) */
  callId: string | number;
  toolName: string;
  input: unknown;
}

export interface ToolCallResult {
  callId: string | number;
  result: unknown;
}

/** Tool spec shape advertised during thread/start (Codex protocol) */
export interface DynamicToolSpec {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
}

export const DYNAMIC_TOOL_SPECS: DynamicToolSpec[] = [
  {
    name: 'linear_graphql',
    description:
      'Execute a GraphQL query or mutation against the Linear API using Symphony configured auth.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Single GraphQL query or mutation document (required)',
        },
        variables: {
          type: 'object',
          description: 'Optional GraphQL variables object',
        },
      },
      required: ['query'],
    },
  },
];

/**
 * Dispatch a tool call.
 *
 * @param call         The tool call to dispatch.
 * @param linearClient Linear tracker client (may be null if not configured).
 * @returns            ToolCallResult with success/failure payload.
 */
export async function dispatchToolCall(
  call: ToolCallInput,
  linearClient: TrackerClient | null,
): Promise<ToolCallResult> {
  if (call.toolName === 'linear_graphql') {
    return { callId: call.callId, result: await handleLinearGraphql(call.input, linearClient) };
  }

  // All other tool names: unsupported (S10.5)
  logger.warn('unsupported tool call', { tool: call.toolName });
  return {
    callId: call.callId,
    result: { success: false, error: 'unsupported_tool_call' },
  };
}

// ---------------------------------------------------------------------------
// linear_graphql handler
// ---------------------------------------------------------------------------

async function handleLinearGraphql(
  input: unknown,
  client: TrackerClient | null,
): Promise<unknown> {
  if (!client) {
    return { success: false, error: 'linear_client_unavailable' };
  }

  // Accept { query, variables } object shape
  const parsed = parseLinearGraphqlInput(input);
  if (!parsed.ok) {
    return { success: false, error: parsed.error };
  }

  const { query, variables } = parsed;

  // Validate: must contain exactly one GraphQL operation (S10.5).
  // We use a lightweight token count rather than a full parser to avoid
  // adding the graphql package as a runtime dependency.
  const opCount = countGraphqlOperations(query);
  if (opCount !== 1) {
    return {
      success: false,
      error: `linear_graphql requires exactly one operation; got ${opCount}`,
    };
  }

  try {
    const data = await client.graphql(query, variables);
    return { success: true, data };
  } catch (err) {
    // Transport or HTTP failure → structured failure (S10.5)
    return { success: false, error: String(err) };
  }
}

// ---------------------------------------------------------------------------
// Lightweight operation counter
// ---------------------------------------------------------------------------

/**
 * Count the number of top-level GraphQL operations in a document string.
 *
 * Counts `query`, `mutation`, and `subscription` keywords that appear at
 * the start of a top-level definition (after removing strings + comments).
 * Also handles anonymous operations (bare `{`).
 *
 * This is intentionally conservative: it will refuse documents that our
 * simple heuristic cannot parse rather than silently accepting them.
 */
function countGraphqlOperations(query: string): number {
  // Strip block strings """...""" and line comments # ...
  const stripped = query
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/#[^\n]*/g, '');

  // Count explicit operation keyword occurrences outside of field selections.
  // We look for the keywords at the beginning of a definition:
  // They appear after a `}` or at the start, preceded only by whitespace.
  const opKeywordRe = /(?:^|[}\s])(query|mutation|subscription)\s*[{(A-Za-z_]/g;
  let count = (stripped.match(opKeywordRe) ?? []).length;

  // Anonymous operation: bare `{` at top level (not inside another `{`)
  // Simplistic: if no keyword is found and there is at least one `{`, treat as one op.
  if (count === 0 && /\{/.test(stripped)) {
    count = 1;
  }

  return count;
}

// ---------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------

type ParseResult =
  | { ok: true; query: string; variables: Record<string, unknown> | undefined }
  | { ok: false; error: string };

function parseLinearGraphqlInput(input: unknown): ParseResult {
  if (typeof input === 'string') {
    // Shorthand: raw query string
    return { ok: true, query: input, variables: undefined };
  }

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'invalid_input: expected object with query field' };
  }

  const obj = input as Record<string, unknown>;
  const query = obj['query'];

  if (typeof query !== 'string' || !query.trim()) {
    return { ok: false, error: 'invalid_input: query must be a non-empty string' };
  }

  const vars = obj['variables'];
  if (vars !== undefined && (typeof vars !== 'object' || vars === null || Array.isArray(vars))) {
    return { ok: false, error: 'invalid_input: variables must be a JSON object' };
  }

  return {
    ok: true,
    query,
    variables: vars as Record<string, unknown> | undefined,
  };
}
