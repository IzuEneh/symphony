/**
 * Linear GraphQL tracker client (S11.2).
 *
 * Implements the TrackerClient interface using the Linear GraphQL API.
 * All network calls use Node built-in fetch with a 30-second timeout.
 *
 * Error categories (S11.4):
 *   linear_api_request  – transport failure (fetch threw)
 *   linear_api_status   – non-200 HTTP status
 *   linear_graphql_errors – GraphQL errors array present
 *   linear_unknown_payload – unexpected response shape
 *   linear_missing_end_cursor – pagination integrity failure
 */

import type { Issue } from '../types.js';
import { SymphonyError, type TrackerErrorKind } from '../types.js';
import type { TrackerClient } from './client.js';
import {
  CANDIDATE_ISSUES_QUERY,
  ISSUES_BY_IDS_QUERY,
  TERMINAL_ISSUES_QUERY,
} from './linear-queries.js';
import {
  normalizeIssue,
  normalizeMinimalIssue,
  type LinearIssueNode,
  type LinearMinimalIssue,
} from './normalize.js';
import type { TrackerConfig } from '../types.js';

const NETWORK_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 50;

export class LinearClient implements TrackerClient {
  constructor(private readonly cfg: TrackerConfig) {}

  // -------------------------------------------------------------------------
  // Public interface methods
  // -------------------------------------------------------------------------

  async fetchCandidateIssues(): Promise<Issue[]> {
    const issues: Issue[] = [];
    let cursor: string | null = null;

    while (true) {
      const data: CandidateIssuesResponse = await this.query<CandidateIssuesResponse>(CANDIDATE_ISSUES_QUERY, {
        projectSlug: this.cfg.project_slug,
        states: this.cfg.active_states,
        after: cursor ?? undefined,
      });

      const issuesData: CandidateIssuesResponse['issues'] = data?.issues;
      if (!issuesData) {
        throw new SymphonyError(
          'linear_unknown_payload' satisfies TrackerErrorKind,
          'Linear response missing "issues" field',
        );
      }

      for (const node of issuesData.nodes ?? []) {
        issues.push(normalizeIssue(node as LinearIssueNode));
      }

      const pageInfo: { hasNextPage: boolean; endCursor?: string | null } | undefined = issuesData!.pageInfo;
      if (!pageInfo?.hasNextPage) break;

      if (!pageInfo.endCursor) {
        throw new SymphonyError(
          'linear_missing_end_cursor' satisfies TrackerErrorKind,
          'Linear pagination: hasNextPage=true but endCursor is missing',
        );
      }

      cursor = pageInfo.endCursor;
    }

    return issues;
  }

  async fetchIssueStatesByIds(ids: string[]): Promise<Array<Pick<Issue, 'id' | 'identifier' | 'state'>>> {
    if (ids.length === 0) return [];

    const data = await this.query<IssuesByIdsResponse>(ISSUES_BY_IDS_QUERY, { ids });
    const nodes = data?.issues?.nodes;
    if (!Array.isArray(nodes)) {
      throw new SymphonyError(
        'linear_unknown_payload' satisfies TrackerErrorKind,
        'Linear response missing "issues.nodes" field in ID query',
      );
    }

    return nodes.map((n) => normalizeMinimalIssue(n as LinearMinimalIssue));
  }

  async fetchIssuesByStates(states: string[]): Promise<Array<Pick<Issue, 'id' | 'identifier' | 'state'>>> {
    if (states.length === 0) return [];

    const data = await this.query<TerminalIssuesResponse>(TERMINAL_ISSUES_QUERY, {
      projectSlug: this.cfg.project_slug,
      states,
    });

    const nodes = data?.issues?.nodes;
    if (!Array.isArray(nodes)) {
      throw new SymphonyError(
        'linear_unknown_payload' satisfies TrackerErrorKind,
        'Linear response missing "issues.nodes" field in terminal query',
      );
    }

    return nodes.map((n) => normalizeMinimalIssue(n as LinearMinimalIssue));
  }

  async graphql(query: string, variables?: Record<string, unknown>): Promise<unknown> {
    return this.query(query, variables);
  }

  // -------------------------------------------------------------------------
  // Internal: execute a GraphQL request
  // -------------------------------------------------------------------------

  private async query<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(this.cfg.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: this.cfg.api_key,
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new SymphonyError(
        'linear_api_request' satisfies TrackerErrorKind,
        `Linear API request failed: ${String(err)}`,
        err,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new SymphonyError(
        'linear_api_status' satisfies TrackerErrorKind,
        `Linear API returned HTTP ${response.status}: ${body.slice(0, 200)}`,
      );
    }

    let json: { data?: unknown; errors?: unknown[] };
    try {
      json = await response.json() as typeof json;
    } catch (err) {
      throw new SymphonyError(
        'linear_unknown_payload' satisfies TrackerErrorKind,
        `Linear API response is not valid JSON: ${String(err)}`,
        err,
      );
    }

    if (json.errors && Array.isArray(json.errors) && json.errors.length > 0) {
      throw new SymphonyError(
        'linear_graphql_errors' satisfies TrackerErrorKind,
        `Linear GraphQL errors: ${JSON.stringify(json.errors).slice(0, 300)}`,
      );
    }

    return json.data as T;
  }
}

// ---------------------------------------------------------------------------
// Response shape hints (used only for internal type narrowing)
// ---------------------------------------------------------------------------

interface CandidateIssuesResponse {
  issues?: {
    pageInfo?: { hasNextPage: boolean; endCursor?: string | null };
    nodes?: unknown[];
  };
}

interface IssuesByIdsResponse {
  issues?: { nodes?: unknown[] };
}

interface TerminalIssuesResponse {
  issues?: { nodes?: unknown[] };
}
