/**
 * Config store singleton (S6.2, S6.3).
 *
 * Holds the current effective config and prompt template.
 * Supports reload() for dynamic WORKFLOW.md updates.
 * Invalid reloads keep the last known good config and emit an error log.
 */

import { loadWorkflow } from '../workflow/loader.js';
import { buildServiceConfig } from './schema.js';
import { logger } from '../logger.js';
import type { ServiceConfig, WorkflowDefinition, ConfigErrorKind } from '../types.js';
import { SymphonyError } from '../types.js';

interface ConfigStoreState {
  workflowPath: string;
  workflow: WorkflowDefinition;
  config: ServiceConfig;
}

let state: ConfigStoreState | null = null;

/**
 * Initialize the store by loading a workflow file.
 * Must be called before getConfig() or getWorkflow().
 * Throws on error — startup validation path.
 */
export async function initConfigStore(workflowPath: string): Promise<void> {
  const workflow = await loadWorkflow(workflowPath);
  const config = buildServiceConfig(workflow.config);
  state = { workflowPath, workflow, config };
}

/**
 * Reload the workflow file and re-apply config.
 * On parse/validation errors: keep last good config, log error, return false.
 * On success: update state, return true.
 */
export async function reloadConfig(): Promise<boolean> {
  if (!state) {
    logger.error('reloadConfig called before initConfigStore');
    return false;
  }

  try {
    const workflow = await loadWorkflow(state.workflowPath);
    const config = buildServiceConfig(workflow.config);
    state = { ...state, workflow, config };
    logger.info('workflow reloaded successfully', { path: state.workflowPath });
    return true;
  } catch (err) {
    logger.error('workflow reload failed — keeping last good config', {
      path: state.workflowPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Returns the current effective service config.
 * Throws if the store has not been initialized.
 */
export function getConfig(): ServiceConfig {
  if (!state) throw new Error('Config store not initialized. Call initConfigStore first.');
  return state.config;
}

/**
 * Returns the current effective workflow definition.
 */
export function getWorkflow(): WorkflowDefinition {
  if (!state) throw new Error('Config store not initialized. Call initConfigStore first.');
  return state.workflow;
}

/**
 * Returns the workflow file path the store was initialized with.
 */
export function getWorkflowPath(): string {
  if (!state) throw new Error('Config store not initialized. Call initConfigStore first.');
  return state.workflowPath;
}

/**
 * Dispatch preflight validation (S6.3).
 *
 * Returns null on success; returns a SymphonyError describing the first
 * validation failure on error.
 */
export function validateConfig(): SymphonyError | null {
  let cfg: ServiceConfig;
  try {
    cfg = getConfig();
  } catch (err) {
    return new SymphonyError(
      'missing_workflow_file',
      'Config store not initialized',
      err,
    );
  }

  if (!cfg.tracker.kind || cfg.tracker.kind !== 'linear') {
    return new SymphonyError(
      'unsupported_tracker_kind' satisfies ConfigErrorKind,
      `Unsupported tracker kind: ${cfg.tracker.kind || '(missing)'}. Only "linear" is supported.`,
    );
  }

  if (!cfg.tracker.api_key) {
    return new SymphonyError(
      'missing_tracker_api_key' satisfies ConfigErrorKind,
      'tracker.api_key is missing or resolves to empty string',
    );
  }

  if (!cfg.tracker.project_slug) {
    return new SymphonyError(
      'missing_tracker_project_slug' satisfies ConfigErrorKind,
      'tracker.project_slug is required when tracker.kind is "linear"',
    );
  }

  const defaultAgent = cfg.agents['default'];
  if (!defaultAgent || !defaultAgent.command) {
    return new SymphonyError(
      'missing_default_agent_command' satisfies ConfigErrorKind,
      'agents.default.command is required (or codex.command for backward compat)',
    );
  }

  return null;
}

/** Reset store state (for tests) */
export function _resetConfigStore(): void {
  state = null;
}
