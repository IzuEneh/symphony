#!/usr/bin/env node
/**
 * Symphony CLI entry point (S17.7).
 *
 * Usage:
 *   symphony [path-to-WORKFLOW.md] [--port PORT]
 *
 * Defaults:
 *   workflow path: ./WORKFLOW.md
 *   port: from server.port in WORKFLOW.md, or none
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { logger } from './logger.js';
import { Service } from './service.js';

const DEFAULT_WORKFLOW = 'WORKFLOW.md';

interface CliArgs {
  workflowPath: string;
  port: number | undefined;
}

function parseArgs(argv: string[]): CliArgs {
  // Skip node and script path
  const args = argv.slice(2);
  let workflowPath: string | null = null;
  let port: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' || arg === '-p') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        logger.error('--port requires a value');
        process.exit(1);
      }
      port = parseInt(next, 10);
      if (!Number.isFinite(port) || port < 0) {
        logger.error('--port must be a non-negative integer', { value: next });
        process.exit(1);
      }
      i++; // Skip next arg
    } else if (arg.startsWith('--')) {
      logger.error('unknown flag', { flag: arg });
      process.exit(1);
    } else if (workflowPath === null) {
      workflowPath = arg;
    } else {
      logger.error('unexpected argument', { arg });
      process.exit(1);
    }
  }

  return {
    workflowPath: workflowPath ?? DEFAULT_WORKFLOW,
    port,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const workflowPath = resolve(args.workflowPath);

  // Validate workflow path exists (S17.7)
  if (!existsSync(workflowPath)) {
    logger.error('workflow file not found', { path: workflowPath });
    process.exit(1);
  }

  const service = new Service();

  // Graceful shutdown handlers
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('received shutdown signal', { signal });
    try {
      await service.stop();
      process.exit(0);
    } catch (err) {
      logger.error('error during shutdown', { error: String(err) });
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await service.start({ workflowPath, port: args.port });
  } catch (err) {
    logger.error('startup failed', { error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }

  // Keep process alive (poll loop runs via setInterval)
}

main().catch((err) => {
  logger.error('fatal error', { error: String(err) });
  process.exit(1);
});
