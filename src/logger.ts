/**
 * Structured key=value logger per spec S13.1.
 *
 * Writes to stderr. Each log line is a stable key=value string with a
 * timestamp prefix and optional context fields.
 *
 * Usage:
 *   const log = logger.child({ issue_id: 'abc', issue_identifier: 'MT-1' });
 *   log.info('dispatch completed', { slots: 3 });
 *   // → ts=2026-03-26T12:00:00Z level=info issue_id=abc issue_identifier=MT-1 msg="dispatch completed" slots=3
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

type Fields = Record<string, string | number | boolean | null | undefined>;

function formatValue(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return 'null';
  const s = String(v);
  // Quote strings that contain spaces or special chars to keep parsing unambiguous
  if (s.includes(' ') || s.includes('=') || s.includes('"')) {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return s;
}

function buildLine(
  level: LogLevel,
  context: Fields,
  msg: string,
  fields?: Fields,
): string {
  const parts: string[] = [
    `ts=${new Date().toISOString()}`,
    `level=${level}`,
  ];

  // Context fields first (issue_id, issue_identifier, session_id)
  for (const [k, v] of Object.entries(context)) {
    if (v !== undefined && v !== null) {
      parts.push(`${k}=${formatValue(v)}`);
    }
  }

  parts.push(`msg=${formatValue(msg)}`);

  if (fields) {
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null) {
        parts.push(`${k}=${formatValue(v)}`);
      }
    }
  }

  return parts.join(' ');
}

class Logger {
  constructor(private readonly context: Fields = {}) {}

  /** Create a child logger that inherits and extends context */
  child(extra: Fields): Logger {
    return new Logger({ ...this.context, ...extra });
  }

  debug(msg: string, fields?: Fields): void {
    process.stderr.write(buildLine('debug', this.context, msg, fields) + '\n');
  }

  info(msg: string, fields?: Fields): void {
    process.stderr.write(buildLine('info', this.context, msg, fields) + '\n');
  }

  warn(msg: string, fields?: Fields): void {
    process.stderr.write(buildLine('warn', this.context, msg, fields) + '\n');
  }

  error(msg: string, fields?: Fields): void {
    process.stderr.write(buildLine('error', this.context, msg, fields) + '\n');
  }
}

/** Root logger with no context; use .child() to bind issue/session context */
export const logger = new Logger();

export type { Logger, Fields };
