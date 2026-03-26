/**
 * Service lifecycle (S16.1).
 *
 * Wires all components together:
 *   config store → orchestrator → tracker → workspace manager → HTTP server
 *
 * Startup sequence:
 *   1. Init config store.
 *   2. Validate config (hard fail on startup error).
 *   3. Start orchestrator (terminal cleanup + first poll tick).
 *   4. Start HTTP server (if port configured).
 *   5. Start workflow file watcher.
 *
 * Shutdown sequence (SIGINT/SIGTERM):
 *   1. Stop workflow watcher.
 *   2. Stop orchestrator (kills running workers).
 *   3. Stop HTTP server.
 */

import { logger } from './logger.js';
import { initConfigStore, getConfig, validateConfig } from './config/store.js';
import { LinearClient } from './tracker/linear-client.js';
import { WorkspaceManager } from './workspace/manager.js';
import { Orchestrator } from './orchestrator/orchestrator.js';
import { HttpServer } from './http/server.js';
import { WorkflowWatcher } from './workflow/watcher.js';
import type { ApiContext } from './http/api.js';
import { SymphonyError } from './types.js';

export interface ServiceOptions {
  workflowPath: string;
  /** Port override from CLI (overrides server.port from WORKFLOW.md) */
  port?: number;
}

export class Service {
  private orchestrator: Orchestrator | null = null;
  private httpServer: HttpServer | null = null;
  private watcher: WorkflowWatcher | null = null;
  private isShuttingDown = false;

  async start(opts: ServiceOptions): Promise<void> {
    // 1. Init config store
    await initConfigStore(opts.workflowPath);
    logger.info('config store initialized', { workflow_path: opts.workflowPath });

    // 2. Validate config (hard fail at startup, S6.3)
    const validationError = validateConfig();
    if (validationError) {
      logger.error('startup validation failed', { error: validationError.message });
      throw validationError;
    }

    const cfg = getConfig();

    // 3. Build components
    const trackerClient = new LinearClient(cfg.tracker);
    const workspaceManager = new WorkspaceManager({
      workspaceRoot: cfg.workspace.root,
      hooks: cfg.hooks,
    });

    this.orchestrator = new Orchestrator(trackerClient, workspaceManager);

    // 4. Start orchestrator
    await this.orchestrator.start();

    // 5. Start HTTP server if port is specified
    const port = opts.port ?? cfg.server.port;
    if (port !== null && port !== undefined) {
      const ctx: ApiContext = {
        getState: () => this.orchestrator!.getState(),
        requestRefresh: () => this.orchestrator!.requestImmediateRefresh(),
      };

      this.httpServer = new HttpServer();
      const boundPort = await this.httpServer.start({ port, ctx });
      logger.info('HTTP server started', { port: boundPort });
    }

    // 6. Start workflow file watcher
    this.watcher = new WorkflowWatcher();
    this.watcher.start({
      workflowPath: opts.workflowPath,
      onReload: () => {
        logger.info('workflow reloaded — applying to orchestrator');
        // The orchestrator re-reads config from the store on each tick,
        // so no explicit action is needed here beyond logging.
      },
    });

    logger.info('symphony service started');
  }

  async stop(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    logger.info('symphony service shutting down');

    // Stop watcher first so no reload fires during shutdown
    if (this.watcher) {
      await this.watcher.stop();
    }

    // Stop orchestrator (kills running workers)
    if (this.orchestrator) {
      this.orchestrator.stop();
    }

    // Stop HTTP server
    if (this.httpServer) {
      await this.httpServer.stop();
    }

    logger.info('symphony service stopped');
  }
}
