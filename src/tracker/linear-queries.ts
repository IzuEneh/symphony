/**
 * GraphQL query strings for the Linear API (S11.2).
 *
 * Kept isolated so changes to Linear's schema only affect this file.
 */

/**
 * Paginated candidate issues query.
 * Variables: $projectSlug (String!), $states ([String!]!), $after (String)
 */
export const CANDIDATE_ISSUES_QUERY = `
query CandidateIssues($projectSlug: String!, $states: [String!]!, $after: String) {
  issues(
    filter: {
      project: { slugId: { eq: $projectSlug } }
      state: { name: { in: $states } }
    }
    first: 50
    after: $after
    orderBy: createdAt
  ) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      identifier
      title
      description
      priority
      branchName
      url
      createdAt
      updatedAt
      state {
        name
      }
      labels {
        nodes {
          name
        }
      }
      inverseRelations {
        nodes {
          type
          issue {
            id
            identifier
            state {
              name
            }
          }
        }
      }
    }
  }
}
`;

/**
 * Batch state refresh query for reconciliation.
 * Variables: $ids ([ID!]!)
 */
export const ISSUES_BY_IDS_QUERY = `
query IssuesByIds($ids: [ID!]!) {
  issues(filter: { id: { in: $ids } }, first: 100) {
    nodes {
      id
      identifier
      state {
        name
      }
    }
  }
}
`;

/**
 * Query for terminal-state issues in a project (startup cleanup).
 * Variables: $projectSlug (String!), $states ([String!]!)
 */
export const TERMINAL_ISSUES_QUERY = `
query TerminalIssues($projectSlug: String!, $states: [String!]!) {
  issues(
    filter: {
      project: { slugId: { eq: $projectSlug } }
      state: { name: { in: $states } }
    }
    first: 100
  ) {
    nodes {
      id
      identifier
      state {
        name
      }
    }
  }
}
`;
