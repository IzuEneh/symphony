/**
 * Agent backend interface.
 *
 * All agent integrations implement this interface.  The orchestrator and
 * runner are written against it; concrete backends live alongside.
 *
 * Two built-in backends:
 *   codex  — JSON-RPC stdio app-server protocol (src/agent/codex-backend.ts)
 *   shell  — simple stdin/stdout: prompt→stdin, process exit = turn end
 *            (src/agent/shell-backend.ts)
 *
 * Custom backends can be added by implementing this interface and registering
 * them in src/agent/registry.ts.
 */

import type { Issue, WorkerEvent, LiveSession } from '../types.js';
import type { CodexAgentConfig, ShellAgentConfig } from '../types.js';
import type { TrackerClient } from '../tracker/client.js';

// ---------------------------------------------------------------------------
// Turn outcome
// ---------------------------------------------------------------------------

export type TurnOutcome =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'input_required'
  | 'timeout';

// ---------------------------------------------------------------------------
// Session (opaque to the runner; internals are backend-specific)
// ---------------------------------------------------------------------------

export interface AgentSession {
  /** Unique session identifier for logging */
  readonly id: string;
  /** Name of the backend that created this session */
  readonly backendName: string;
}

// ---------------------------------------------------------------------------
// Options passed to startSession
// ---------------------------------------------------------------------------

export interface BackendStartOptions {
  workspacePath: string;
  issue: Issue;
  /** Resolved backend config for this session */
  config: CodexAgentConfig | ShellAgentConfig;
  linearClient: TrackerClient | null;
  onEvent: (event: WorkerEvent) => void;
}

// ---------------------------------------------------------------------------
// AgentBackend interface
// ---------------------------------------------------------------------------

export interface AgentBackend {
  readonly name: string;

  /**
   * Start a new agent session in the given workspace.
   * For stateful backends (Codex) this spawns the subprocess and completes
   * the startup handshake.  For stateless backends (shell) this is a no-op
   * that returns an empty session object.
   *
   * @throws SymphonyError on startup failure.
   */
  startSession(opts: BackendStartOptions): Promise<AgentSession>;

  /**
   * Run one turn in the session.
   *
   * For stateful backends, a turn corresponds to one app-server turn on the
   * live thread.  For stateless backends, this spawns a new process.
   *
   * The `onEvent` callback in `opts` is called for every event emitted
   * during the turn, including live_session updates.
   *
   * @returns Outcome of the turn.
   */
  runTurn(
    session: AgentSession,
    prompt: string,
    issue: Issue,
    opts: BackendStartOptions,
    signal: AbortSignal,
  ): Promise<TurnOutcome>;

  /**
   * Stop the session and release resources.
   * Must be safe to call more than once and on already-stopped sessions.
   */
  stopSession(session: AgentSession): void;

  /**
   * Return current live session metadata for observability.
   * Returns null for sessions that have not started a turn yet.
   */
  getLiveSession(session: AgentSession): LiveSession | null;
}
