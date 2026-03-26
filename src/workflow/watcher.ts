/**
 * WORKFLOW.md file watcher (S6.2).
 *
 * Uses chokidar to watch the workflow file for changes.
 * On change: re-read config via reloadConfig(); on failure: keep last good config.
 * Debounces rapid successive changes (300 ms).
 */

import chokidar, { type FSWatcher } from 'chokidar';
import { logger } from '../logger.js';
import { reloadConfig } from '../config/store.js';

export interface WorkflowWatcherOptions {
  workflowPath: string;
  /** Called after a successful reload so other components can react */
  onReload?: () => void;
  /** Debounce interval in ms (default: 300) */
  debounceMs?: number;
}

export class WorkflowWatcher {
  private watcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  start(opts: WorkflowWatcherOptions): void {
    const debounceMs = opts.debounceMs ?? 300;

    this.watcher = chokidar.watch(opts.workflowPath, {
      // Avoid double-firing on editors that do write+rename
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
      ignoreInitial: true,
    });

    this.watcher.on('change', (path) => {
      logger.info('workflow file changed — scheduling reload', { path });

      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
      }

      this.debounceTimer = setTimeout(async () => {
        this.debounceTimer = null;
        const ok = await reloadConfig();
        if (ok && opts.onReload) {
          opts.onReload();
        }
      }, debounceMs);
    });

    this.watcher.on('error', (err) => {
      logger.error('workflow watcher error', { error: String(err) });
    });

    logger.info('workflow file watcher started', { path: opts.workflowPath });
  }

  async stop(): Promise<void> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
      logger.info('workflow file watcher stopped');
    }
  }
}
