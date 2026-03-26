/**
 * Event classification tests (S17.5)
 */

import { describe, it, expect } from 'vitest';
import {
  classifyMessage,
  extractAbsoluteTokens,
  extractThreadId,
  extractTurnId,
  isTurnTerminal,
} from '../../src/codex/events.js';

describe('classifyMessage', () => {
  it('classifies non-object as malformed', () => {
    expect(classifyMessage('bad', null).event).toBe('malformed');
    expect(classifyMessage(null, null).event).toBe('malformed');
    expect(classifyMessage(42, null).event).toBe('malformed');
  });

  it('classifies turn/failed', () => {
    expect(classifyMessage({ method: 'turn/failed', params: {} }, null).event).toBe('turn_failed');
  });

  it('classifies turn/cancelled', () => {
    expect(classifyMessage({ method: 'turn/cancelled', params: {} }, null).event).toBe('turn_cancelled');
  });

  it('classifies approval auto-approve response (result.approved = true)', () => {
    expect(classifyMessage({ id: 1, result: { approved: true } }, null).event).toBe('approval_auto_approved');
  });

  it('classifies user input required (method)', () => {
    expect(classifyMessage({ method: 'item/tool/requestUserInput', params: {} }, null).event).toBe('turn_input_required');
    expect(classifyMessage({ method: 'turn/userInputRequired', params: {} }, null).event).toBe('turn_input_required');
  });

  it('classifies session_started from thread/start result', () => {
    const msg = { id: 2, result: { thread: { id: 'thr-1' } } };
    expect(classifyMessage(msg, null).event).toBe('session_started');
  });

  it('classifies token usage update', () => {
    const msg = {
      method: 'thread/tokenUsage/updated',
      params: { total_token_usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } },
    };
    const event = classifyMessage(msg, null);
    expect(event.event).toBe('notification');
    expect(event.usage?.total_tokens).toBe(150);
  });

  it('sets codex_app_server_pid from parameter', () => {
    const event = classifyMessage({ method: 'notification', params: {} }, '12345');
    expect(event.codex_app_server_pid).toBe('12345');
  });
});

describe('extractAbsoluteTokens', () => {
  it('extracts from total_token_usage wrapper', () => {
    const tokens = extractAbsoluteTokens({
      total_token_usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
    });
    expect(tokens).toEqual({ input_tokens: 100, output_tokens: 50, total_tokens: 150 });
  });

  it('extracts from direct fields', () => {
    const tokens = extractAbsoluteTokens({ input_tokens: 10, output_tokens: 5, total_tokens: 15 });
    expect(tokens).toEqual({ input_tokens: 10, output_tokens: 5, total_tokens: 15 });
  });

  it('returns undefined for no token data', () => {
    expect(extractAbsoluteTokens({})).toBeUndefined();
    expect(extractAbsoluteTokens(null)).toBeUndefined();
  });
});

describe('extractThreadId', () => {
  it('extracts from result.thread.id', () => {
    const msg = { id: 2, result: { thread: { id: 'thread-abc' } } };
    expect(extractThreadId(msg)).toBe('thread-abc');
  });

  it('returns null when not present', () => {
    expect(extractThreadId({})).toBeNull();
    expect(extractThreadId({ id: 2, result: {} })).toBeNull();
  });
});

describe('extractTurnId', () => {
  it('extracts from result.turn.id', () => {
    const msg = { id: 3, result: { turn: { id: 'turn-xyz' } } };
    expect(extractTurnId(msg)).toBe('turn-xyz');
  });

  it('returns null when not present', () => {
    expect(extractTurnId({})).toBeNull();
  });
});

describe('isTurnTerminal', () => {
  it('returns true for terminal events', () => {
    expect(isTurnTerminal({ event: 'turn_completed', timestamp: new Date(), codex_app_server_pid: null })).toBe(true);
    expect(isTurnTerminal({ event: 'turn_failed', timestamp: new Date(), codex_app_server_pid: null })).toBe(true);
    expect(isTurnTerminal({ event: 'turn_cancelled', timestamp: new Date(), codex_app_server_pid: null })).toBe(true);
    expect(isTurnTerminal({ event: 'turn_input_required', timestamp: new Date(), codex_app_server_pid: null })).toBe(true);
  });

  it('returns false for non-terminal events', () => {
    expect(isTurnTerminal({ event: 'notification', timestamp: new Date(), codex_app_server_pid: null })).toBe(false);
    expect(isTurnTerminal({ event: 'other_message', timestamp: new Date(), codex_app_server_pid: null })).toBe(false);
  });
});
