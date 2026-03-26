/**
 * Core domain model for Symphony.
 * All types here are derived from the Symphony spec (S4) plus extensions.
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
// Agent backend configs
// ---------------------------------------------------------------------------

/**
 * Fields common to all agent backends.
 */
interface BaseAgentConfig {
  /** Shell command invoked via `bash -lc <command>` */
  command: string;
  /**
   * Stall timeout in ms (used by orchestrator reconciliation).
   * <= 0 disables stall detection for this backend.
   */
  stall_timeout_ms: number;
  /** Maximum time allowed for one turn in ms */
  turn_timeout_ms: number;
  /** Additional env vars merged into the subprocess environment */
  env: Record<string, string>;
}

/**
 * Codex app-server JSON-RPC stdio backend.
 * Keeps the subprocess alive across turns; supports dynamic tools.
 */
export interface CodexAgentConfig extends BaseAgentConfig {
  kind: 'codex';
  approval_policy: string;
  thread_sandbox: string;
  turn_sandbox_policy: unknown;
  read_timeout_ms: number;
}

/**
 * Shell backend: each turn spawns a fresh process.
 * Prompt is passed on stdin; process exit code determines success.
 * Works with Claude CLI, any Python/bash script, custom wrappers.
 */
export interface ShellAgentConfig extends BaseAgentConfig {
  kind: 'shell';
}

export type AgentBackendConfig = CodexAgentConfig | ShellAgentConfig;

/**
 * Routing config: determines which named agent handles each issue.
 *
 * Priority: by_label → by_state → default
 *
 * Label matching: if the issue has a label matching a key in by_label
 * (exact lowercase match), the mapped agent name is used.
 * Convention: use "agent:<name>" labels in Linear (e.g. "agent:claude").
 *
 * State matching: normalized lowercase issue state → agent name.
 */
export interface AgentRoutingConfig {
  /** label (lowercase) → agent name, e.g. { "agent:claude": "claude" } */
  by_label: Record<string, string>;
  /** lowercase state → agent name, e.g. { "in progress": "fast" } */
  by_state: Record<string, string>;
  /** Agent name to use when no label/state rule matches */
  default: string;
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

export interface ServerConfig {
  port: number | null;
}

export interface ServiceConfig {
  tracker: TrackerConfig;
  polling: PollingConfig;
  workspace: WorkspaceConfig;
  hooks: HooksConfig;
  agent: AgentConfig;
  /**
   * Named agent backend configs.
   * Always contains at least a "default" entry.
   *
   * WORKFLOW.md example:
   *   agents:
   *     default:
   *       kind: codex
   *       command: codex app-server
   *     claude:
   *       kind: shell
   *       command: claude --print --model claude-opus-4-5
   *
   * Backward compat: a `codex:` top-level block is treated as agents.default.
   */
  agents: Record<string, AgentBackendConfig>;
  agent_routing: AgentRoutingConfig;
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
  /** "<thread_id>-<turn_id>" or backend-specific equivalent */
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
  /** Number of agent turns started within this worker run */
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
  /** Which named agent backend is handling this issue */
  backend_name: string;
  /** Effective stall timeout in ms from the resolved backend config; <=0 = disabled */
  effective_stall_timeout_ms: number;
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
  /**
   * Current live session snapshot from the backend.
   * When present, the orchestrator replaces entry.session with this value.
   */
  live_session?: LiveSession;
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
  | 'missing_default_agent_command';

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
