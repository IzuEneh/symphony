/**
 * Server-rendered HTML dashboard (S13.7.1).
 *
 * Draws from orchestrator state only; does not affect correctness.
 */

import type { OrchestratorState } from '../types.js';
import { computeLiveSecondsRunning } from '../orchestrator/state.js';

export function renderDashboard(state: OrchestratorState): string {
  const now = new Date().toISOString();
  const totalSeconds = computeLiveSecondsRunning(state).toFixed(1);

  const runningRows = [...state.running.values()].map((entry) => {
    const session = entry.session;
    const sessionId = session?.session_id ?? '(initializing)';
    const turnCount = session?.turn_count ?? 0;
    const lastEvent = session?.last_codex_event ?? '(none)';
    const lastMsg = session?.last_codex_message ?? '';
    const startedAt = entry.started_at.toISOString();
    const tokens = session
      ? `${session.codex_input_tokens}/${session.codex_output_tokens}/${session.codex_total_tokens}`
      : '—';
    return `
      <tr>
        <td>${esc(entry.identifier)}</td>
        <td>${esc(entry.issue.state)}</td>
        <td>${esc(sessionId)}</td>
        <td>${turnCount}</td>
        <td>${esc(lastEvent)}</td>
        <td>${esc(lastMsg.slice(0, 80))}</td>
        <td>${esc(startedAt)}</td>
        <td>${esc(tokens)}</td>
      </tr>`;
  }).join('\n');

  const retryRows = [...state.retry_attempts.values()].map((entry) => {
    const due = new Date(entry.due_at_ms).toISOString();
    return `
      <tr>
        <td>${esc(entry.identifier)}</td>
        <td>${entry.attempt}</td>
        <td>${esc(due)}</td>
        <td>${esc(entry.error ?? '—')}</td>
      </tr>`;
  }).join('\n');

  const totals = state.codex_totals;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="refresh" content="10">
  <title>Symphony Dashboard</title>
  <style>
    body { font-family: monospace; margin: 20px; background: #0d1117; color: #c9d1d9; }
    h1 { color: #58a6ff; }
    h2 { color: #8b949e; border-bottom: 1px solid #21262d; padding-bottom: 4px; }
    table { border-collapse: collapse; width: 100%; margin-bottom: 24px; }
    th { text-align: left; background: #161b22; color: #8b949e; padding: 6px 10px; }
    td { padding: 6px 10px; border-bottom: 1px solid #21262d; }
    tr:hover td { background: #161b22; }
    .meta { color: #8b949e; font-size: 0.85em; }
    .stats { display: flex; gap: 24px; margin-bottom: 24px; }
    .stat { background: #161b22; border-radius: 4px; padding: 12px 20px; }
    .stat-val { font-size: 1.5em; color: #58a6ff; }
    .stat-lbl { font-size: 0.8em; color: #8b949e; }
  </style>
</head>
<body>
  <h1>Symphony</h1>
  <p class="meta">Last updated: ${now} &nbsp;·&nbsp; Auto-refresh: 10s</p>

  <div class="stats">
    <div class="stat">
      <div class="stat-val">${state.running.size}</div>
      <div class="stat-lbl">Running</div>
    </div>
    <div class="stat">
      <div class="stat-val">${state.retry_attempts.size}</div>
      <div class="stat-lbl">Retrying</div>
    </div>
    <div class="stat">
      <div class="stat-val">${state.completed.size}</div>
      <div class="stat-lbl">Completed</div>
    </div>
    <div class="stat">
      <div class="stat-val">${totalSeconds}s</div>
      <div class="stat-lbl">Agent Runtime</div>
    </div>
    <div class="stat">
      <div class="stat-val">${totals.total_tokens.toLocaleString()}</div>
      <div class="stat-lbl">Total Tokens</div>
    </div>
  </div>

  <h2>Running Sessions (${state.running.size})</h2>
  ${state.running.size === 0 ? '<p class="meta">No running sessions.</p>' : `
  <table>
    <thead>
      <tr>
        <th>Issue</th><th>State</th><th>Session ID</th><th>Turns</th>
        <th>Last Event</th><th>Last Message</th><th>Started</th><th>Tokens (in/out/total)</th>
      </tr>
    </thead>
    <tbody>${runningRows}</tbody>
  </table>`}

  <h2>Retry Queue (${state.retry_attempts.size})</h2>
  ${state.retry_attempts.size === 0 ? '<p class="meta">No pending retries.</p>' : `
  <table>
    <thead>
      <tr><th>Issue</th><th>Attempt</th><th>Due At</th><th>Error</th></tr>
    </thead>
    <tbody>${retryRows}</tbody>
  </table>`}

  <h2>Token Totals</h2>
  <table>
    <thead><tr><th>Input</th><th>Output</th><th>Total</th><th>Seconds Running</th></tr></thead>
    <tbody>
      <tr>
        <td>${totals.input_tokens.toLocaleString()}</td>
        <td>${totals.output_tokens.toLocaleString()}</td>
        <td>${totals.total_tokens.toLocaleString()}</td>
        <td>${totalSeconds}</td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
