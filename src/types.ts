/**
 * Core domain model for Symphony.
 * All types here are derived from the Symphony spec (S4).
 * These types are passed across module boundaries; keep them stable.
 */

// ---------------------------------------------------------------------------
// Issue model (S4.1.1)
// ---------------------------------------------------------------------------

export interface BlockerRef {
  id: string | null;
  identifier: string | null;
  /** Raw tracker state name; null if unknown */
  state: string | null;
}

export interface Issue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  priority: number | null;
  /** Raw tracker state name, e.g. "In Progress" */
  state: string;
  branch_name: string | null;
  url: string | null;
  /** Normalized to lowercase */
  labels: string[];
  blocked_by: BlockerRef[];
  created_at: Date | null;
  updated_at: Date | null;
}

// ---------------------------------------------------------------------------
// Workflow definition (S4.1.2)
// ---------------------------------------------------------------------------

export interface WorkflowDefinition {
  /** YAML front matter root object (raw, unvalidated) */
  config: Record<string, unknown>;
  /** Trimmed Markdown body after the front matter */
  prompt_template: string;
}

// ---------------------------------------------------------------------------
// Service config (S4.1.3 / S6.4) — typed, validated, defaults applied
// ---------------------------------------------------------------------------

export interface TrackerConfig {
  kind: 'linear';
  endpoint: string;
  api_key: string;
  project_slug: string;
  active_states: string[];
  terminal_states: string[];
}

export interface PollingConfig {
  interval_ms: number;
}

export interface WorkspaceConfig {
  root: string;
}

export interface HooksConfig {
  after_create: string | null;
  before_run: string | null;
  after_run: string | null;
  before_remove: string | null;
  timeout_ms: number;
}

export interface AgentConfig {
  max_concurrent_agents: number;
  max_turns: number;
  max_retry_backoff_ms: number;
  /** State name (already lowercased) → positive concurrency cap */
  max_concurrent_agents_by_state: Record<string, number>;
}

export interface CodexConfig {
  command: string;
  approval_policy: string;
  thread_sandbox: string;
  turn_sandbox_policy: unknown;
  turn_timeout_ms: number;
  read_timeout_ms: number;
  stall_timeout_ms: number;
}

export interface ServerConfig {
  port: number | null;
}

export interface ServiceConfig {
  tracker: TrackerConfig;
  polling: PollingConfig;
  workspace: WorkspaceConfig;
  hooks: HooksConfig;
  agent: AgentConfig;
  codex: CodexConfig;
  server: ServerConfig;
}

// ---------------------------------------------------------------------------
// Workspace (S4.1.4)
// ---------------------------------------------------------------------------

export interface Workspace {
  path: string;
  workspace_key: string;
  /** True only when the directory was newly created during this call */
  created_now: boolean;
}

// ---------------------------------------------------------------------------
// Run attempt (S4.1.5)
// ---------------------------------------------------------------------------

export type RunAttemptStatus =
  | 'PreparingWorkspace'
  | 'BuildingPrompt'
  | 'LaunchingAgentProcess'
  | 'InitializingSession'
  | 'StreamingTurn'
  | 'Finishing'
  | 'Succeeded'
  | 'Failed'
  | 'TimedOut'
  | 'Stalled'
  | 'CanceledByReconciliation';

export interface RunAttempt {
  issue_id: string;
  issue_identifier: string;
  /** null for first run; >=1 for retries/continuations */
  attempt: number | null;
  workspace_path: string;
  started_at: Date;
  status: RunAttemptStatus;
  error?: string;
}

// ---------------------------------------------------------------------------
// Live session (S4.1.6)
// ---------------------------------------------------------------------------

export interface LiveSession {
  /** "<thread_id>-<turn_id>" */
  session_id: string;
  thread_id: string;
  turn_id: string;
  codex_app_server_pid: string | null;
  last_codex_event: string | null;
  last_codex_timestamp: Date | null;
  last_codex_message: string;
  codex_input_tokens: number;
  codex_output_tokens: number;
  codex_total_tokens: number;
  /** Track last-reported absolute totals to compute deltas (S13.5) */
  last_reported_input_tokens: number;
  last_reported_output_tokens: number;
  last_reported_total_tokens: number;
  /** Number of coding-agent turns started within this worker run */
  turn_count: number;
}

// ---------------------------------------------------------------------------
// Retry entry (S4.1.7)
// ---------------------------------------------------------------------------

export interface RetryEntry {
  issue_id: string;
  identifier: string;
  /** 1-based retry attempt number */
  attempt: number;
  due_at_ms: number;
  timer_handle: ReturnType<typeof setTimeout>;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Orchestrator runtime state (S4.1.8)
// ---------------------------------------------------------------------------

export interface RunningEntry {
  issue_id: string;
  identifier: string;
  issue: Issue;
  session: LiveSession | null;
  /** Retry attempt number (null = first dispatch, >=1 for retries/continuations) */
  retry_attempt: number | null;
  started_at: Date;
  /** Worker abort controller – used to cancel the running promise */
  abort_controller: AbortController;
}

export interface CodexTotals {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  /** Cumulative seconds from completed sessions (active sessions add elapsed at snapshot time) */
  seconds_running: number;
}

export interface OrchestratorState {
  poll_interval_ms: number;
  max_concurrent_agents: number;
  /** issue_id → RunningEntry */
  running: Map<string, RunningEntry>;
  /** issue IDs that are reserved (running or in retry queue) */
  claimed: Set<string>;
  /** issue_id → RetryEntry */
  retry_attempts: Map<string, RetryEntry>;
  /** Bookkeeping only; not used for dispatch gating */
  completed: Set<string>;
  codex_totals: CodexTotals;
  codex_rate_limits: unknown;
}

// ---------------------------------------------------------------------------
// Worker events emitted back to orchestrator
// ---------------------------------------------------------------------------

export type WorkerEventKind =
  | 'session_started'
  | 'startup_failed'
  | 'turn_completed'
  | 'turn_failed'
  | 'turn_cancelled'
  | 'turn_ended_with_error'
  | 'turn_input_required'
  | 'approval_auto_approved'
  | 'unsupported_tool_call'
  | 'notification'
  | 'other_message'
  | 'malformed';

export interface WorkerEvent {
  event: WorkerEventKind;
  timestamp: Date;
  codex_app_server_pid: string | null;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
  rate_limits?: unknown;
  message?: string;
  raw?: unknown;
}

// ---------------------------------------------------------------------------
// Worker exit result
// ---------------------------------------------------------------------------

export type WorkerExitReason = 'normal' | 'error' | 'cancelled';

export interface WorkerResult {
  issue_id: string;
  reason: WorkerExitReason;
  error?: string;
}

// ---------------------------------------------------------------------------
// Typed error kinds
// ---------------------------------------------------------------------------

export type WorkflowErrorKind =
  | 'missing_workflow_file'
  | 'workflow_parse_error'
  | 'workflow_front_matter_not_a_map';

export type ConfigErrorKind =
  | 'unsupported_tracker_kind'
  | 'missing_tracker_api_key'
  | 'missing_tracker_project_slug'
  | 'missing_codex_command';

export type TrackerErrorKind =
  | 'linear_api_request'
  | 'linear_api_status'
  | 'linear_graphql_errors'
  | 'linear_unknown_payload'
  | 'linear_missing_end_cursor'
  | 'unsupported_tracker_kind';

export type TemplateErrorKind = 'template_parse_error' | 'template_render_error';

export class SymphonyError extends Error {
  constructor(
    public readonly kind: string,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'SymphonyError';
  }
}
