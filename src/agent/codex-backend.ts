/**
 * CodexBackend — JSON-RPC stdio app-server implementation of AgentBackend.
 *
 * Wraps src/codex/app-server.ts.  Keeps the subprocess alive across turns
 * so the model sees full thread history.  Supports dynamic tools
 * (linear_graphql extension).
 */

import type { Issue, WorkerEvent, LiveSession } from '../types.js';
import type { CodexAgentConfig } from '../types.js';
import type { AgentBackend, AgentSession, BackendStartOptions, TurnOutcome } from './backend.js';
import {
  startSession as codexStart,
  runTurn as codexRunTurn,
  stopSession as codexStop,
  type CodexSession,
  type CodexSessionOptions,
} from '../codex/app-server.js';

// ---------------------------------------------------------------------------
// Session wrapper
// ---------------------------------------------------------------------------

interface CodexAgentSession extends AgentSession {
  readonly id: string;
  readonly backendName: string;
  inner: CodexSession;
}

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

export class CodexBackend implements AgentBackend {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  async startSession(opts: BackendStartOptions): Promise<AgentSession> {
    const cfg = opts.config as CodexAgentConfig;
    const sessionOpts: CodexSessionOptions = {
      workspacePath: opts.workspacePath,
      codexConfig: cfg,
      linearClient: opts.linearClient,
      onEvent: opts.onEvent,
      issue: opts.issue,
    };

    const inner = await codexStart(sessionOpts);

    const session: CodexAgentSession = {
      id: `codex-${inner.pid ?? Date.now()}`,
      backendName: this.name,
      inner,
    };

    return session;
  }

  async runTurn(
    session: AgentSession,
    prompt: string,
    issue: Issue,
    opts: BackendStartOptions,
    signal: AbortSignal,
  ): Promise<TurnOutcome> {
    const s = session as CodexAgentSession;
    const cfg = opts.config as CodexAgentConfig;
    const sessionOpts: CodexSessionOptions = {
      workspacePath: opts.workspacePath,
      codexConfig: cfg,
      linearClient: opts.linearClient,
      onEvent: (ev: WorkerEvent) => {
        // Attach the current live session snapshot to every event so the
        // orchestrator can keep entry.session up to date.
        const enriched: WorkerEvent = {
          ...ev,
          live_session: this.getLiveSession(session) ?? undefined,
        };
        opts.onEvent(enriched);
      },
      issue,
    };

    // Wire abort signal to session kill
    const abortHandler = () => codexStop(s.inner);
    signal.addEventListener('abort', abortHandler, { once: true });

    try {
      return await codexRunTurn(s.inner, prompt, issue, sessionOpts);
    } finally {
      signal.removeEventListener('abort', abortHandler);
    }
  }

  stopSession(session: AgentSession): void {
    const s = session as CodexAgentSession;
    codexStop(s.inner);
  }

  getLiveSession(session: AgentSession): LiveSession | null {
    const s = session as CodexAgentSession;
    const ls = s.inner.liveSession;
    if (!ls.session_id) return null;
    return { ...ls };
  }
}
