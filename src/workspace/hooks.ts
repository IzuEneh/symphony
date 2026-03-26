/**
 * Workspace lifecycle hook execution (S9.4).
 *
 * Hooks run via `sh -lc <script>` (POSIX) with the workspace directory as cwd.
 * Each hook has a configurable timeout (default 60 s).
 */

import { spawn } from 'node:child_process';
import { logger } from '../logger.js';

export interface HookResult {
  success: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Execute a shell script as a workspace hook.
 *
 * @param script     Shell script content (passed to `sh -lc`).
 * @param cwd        Working directory (workspace path).
 * @param timeoutMs  Timeout in milliseconds.
 * @param label      Label for log messages (e.g. "after_create").
 */
export async function runHook(
  script: string,
  cwd: string,
  timeoutMs: number,
  label: string,
): Promise<HookResult> {
  const log = logger.child({ hook: label });
  log.info('hook starting');

  return new Promise<HookResult>((resolve) => {
    const proc = spawn('sh', ['-lc', script], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    proc.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGTERM');
      // Give it 2 s to die gracefully, then SIGKILL
      setTimeout(() => {
        if (!proc.killed) proc.kill('SIGKILL');
      }, 2_000);
    }, timeoutMs);

    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').slice(0, 4096);
      const stderr = Buffer.concat(stderrChunks).toString('utf8').slice(0, 4096);

      if (timedOut) {
        log.warn('hook timed out', { timeout_ms: timeoutMs });
        resolve({ success: false, exitCode: null, signal: null, timedOut: true, stdout, stderr });
        return;
      }

      const success = code === 0;
      if (!success) {
        log.warn('hook failed', { exit_code: code ?? 0, signal: signal ?? 'null' });
      } else {
        log.info('hook completed');
      }

      resolve({
        success,
        exitCode: code,
        signal,
        timedOut: false,
        stdout,
        stderr,
      });
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      log.error('hook spawn error', { error: err.message });
      resolve({
        success: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: '',
        stderr: err.message,
      });
    });
  });
}
