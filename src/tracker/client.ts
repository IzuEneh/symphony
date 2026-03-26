/**
 * Tracker adapter interface (S11.1).
 *
 * The orchestrator calls these methods; the Linear implementation lives in
 * linear-client.ts.  This interface makes it easy to swap the tracker adapter
 * in tests without touching orchestration logic.
 */

import type { Issue } from '../types.js';

export interface TrackerClient {
  /**
   * Fetch candidate issues in the configured active states.
   * Returns an empty array when there are no candidates.
   * Throws on transport/API error.
   */
  fetchCandidateIssues(): Promise<Issue[]>;

  /**
   * Fetch current state for a set of issue IDs.
   * Returns only the id, identifier, and state fields.
   * Used by active-run reconciliation.
   * Throws on transport/API error.
   */
  fetchIssueStatesByIds(ids: string[]): Promise<Array<Pick<Issue, 'id' | 'identifier' | 'state'>>>;

  /**
   * Fetch issues that are currently in one of the given states.
   * Used for startup terminal workspace cleanup.
   * Returns an empty array when states is empty (no API call made).
   * Throws on transport/API error.
   */
  fetchIssuesByStates(states: string[]): Promise<Array<Pick<Issue, 'id' | 'identifier' | 'state'>>>;

  /**
   * Execute a raw GraphQL query/mutation against the tracker API.
   * Used by the optional linear_graphql dynamic tool extension (S10.5).
   */
  graphql(query: string, variables?: Record<string, unknown>): Promise<unknown>;
}
