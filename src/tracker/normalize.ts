/**
 * Linear payload → Issue domain type normalization (S11.3).
 *
 * Rules:
 * - labels → lowercase strings
 * - blocked_by → derived from inverseRelations where type === "blocks"
 * - priority → integer only (non-integers become null)
 * - created_at / updated_at → parse ISO-8601 to Date (null on failure)
 */

import type { Issue, BlockerRef } from '../types.js';

/** Raw shape returned by the Linear GraphQL API for a full issue node */
export interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  priority?: number | null;
  branchName?: string | null;
  url?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  state?: { name: string } | null;
  labels?: { nodes: Array<{ name: string }> };
  inverseRelations?: { nodes: Array<LinearInverseRelation> };
}

interface LinearInverseRelation {
  type: string;
  issue: {
    id: string;
    identifier: string;
    state?: { name: string } | null;
  } | null;
}

/** Minimal shape returned by the state-refresh query */
export interface LinearMinimalIssue {
  id: string;
  identifier: string;
  state?: { name: string } | null;
}

/**
 * Normalize a full Linear issue node into the domain Issue type.
 */
export function normalizeIssue(node: LinearIssueNode): Issue {
  const labels = (node.labels?.nodes ?? [])
    .map((l) => l.name.toLowerCase());

  const blocked_by: BlockerRef[] = (node.inverseRelations?.nodes ?? [])
    .filter((r) => r.type === 'blocks' && r.issue !== null)
    .map((r) => ({
      id: r.issue!.id ?? null,
      identifier: r.issue!.identifier ?? null,
      state: r.issue!.state?.name ?? null,
    }));

  const priority = normalizePriority(node.priority);

  return {
    id: node.id,
    identifier: node.identifier,
    title: node.title,
    description: node.description ?? null,
    priority,
    state: node.state?.name ?? '',
    branch_name: node.branchName ?? null,
    url: node.url ?? null,
    labels,
    blocked_by,
    created_at: parseTimestamp(node.createdAt),
    updated_at: parseTimestamp(node.updatedAt),
  };
}

/**
 * Normalize a minimal issue node (id + identifier + state only).
 * Used for reconciliation state refreshes.
 */
export function normalizeMinimalIssue(node: LinearMinimalIssue): Pick<Issue, 'id' | 'identifier' | 'state'> {
  return {
    id: node.id,
    identifier: node.identifier,
    state: node.state?.name ?? '',
  };
}

function normalizePriority(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  return Number.isFinite(n) ? n : null;
}

function parseTimestamp(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
