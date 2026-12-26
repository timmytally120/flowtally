import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { RendererLogEntry } from '../../shared/dto';
import { redactSecrets } from '../ai/redact';

export type LogLevel = 'info' | 'warn' | 'error';

export interface FileLogOptions {
  /** Created if missing. */
  dir: string;
  /** Default `main.log`. */
  fileName?: string;
  /** Rotation threshold in bytes (default 2 MiB). */
  maxBytes?: number;
  /** Extra strings to redact, such as the stored API key. */
  secrets?: () => readonly string[];
  now?: () => Date;
}

const DETAIL_CAP = 4000;

/** One value as log text: errors with their stack, objects as JSON (cycle-safe, capped). */
export function formatDetail(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) {
    return `${value.name}: ${value.message}\n${value.stack ?? ''}`.trimEnd();
  }
  if (value === undefined) return 'undefined';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return `[function ${value.name}]`;
  let text: string;
  try {
    const seen = new WeakSet<object>();
    text = JSON.stringify(value, (_k, v: unknown) => {
      if (typeof v === 'bigint') return v.toString();
      if (v instanceof Error) return `${v.name}: ${v.message}`;
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    });
  } catch {
    text = '[unserialisable]';
  }
  return text.length > DETAIL_CAP ? `${text.slice(0, DETAIL_CAP)}...[truncated]` : text;
}

/** A synchronous, never-throwing log file with one rotated predecessor. */
export class FileLog {
  readonly file: string;
  readonly oldFile: string;
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly secrets: () => readonly string[];
  private readonly now: () => Date;
  private size: number | undefined;

  constructor(opts: FileLogOptions) {
    const name = opts.fileName ?? 'main.log';
    this.dir = opts.dir;
    this.file = join(opts.dir, name);
    this.oldFile = join(opts.dir, name.replace(/(\.[^.]*)?$/, '.old$1'));
    this.maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
    this.secrets = opts.secrets ?? (() => []);
    this.now = opts.now ?? (() => new Date());
  }

  write(level: LogLevel, message: string, ...details: unknown[]): void {
    try {
      const parts = [message, ...details.map(formatDetail)].join(' ').replace(/\n/g, '\n  ');
      const stamp = `${this.now().toISOString()} ${level.toUpperCase()} ${parts}`;
      const line = redactSecrets(stamp, this.secrets()) + '\n';
      const bytes = Buffer.byteLength(line);
      mkdirSync(this.dir, { recursive: true });
      if (this.size === undefined) {
        try {
          this.size = statSync(this.file).size;
        } catch {
          this.size = 0;
        }
      }
      if (this.size > 0 && this.size + bytes > this.maxBytes) {
        renameSync(this.file, this.oldFile);
        this.size = 0;
      }
      appendFileSync(this.file, line);
      this.size += bytes;
    } catch {
      this.size = undefined; // logging must never crash the app
    }
  }

  info(message: string, ...details: unknown[]): void {
    this.write('info', message, ...details);
  }
  warn(message: string, ...details: unknown[]): void {
    this.write('warn', message, ...details);
  }
  error(message: string, ...details: unknown[]): void {
    this.write('error', message, ...details);
  }
}

/** Routes `error` and `warn` of the target (default `console`) to the log too. Returns restore. */
export function installConsoleCapture(
  log: FileLog,
  target: Pick<Console, 'error' | 'warn'> = console,
): () => void {
  const origError = target.error;
  const origWarn = target.warn;
  let inside = false;
  const wrap = (level: 'error' | 'warn', orig: (...a: unknown[]) => void) =>
    function (...args: unknown[]): void {
      orig.apply(target, args);
      if (inside) return;
      inside = true;
      try {
        log.write(level, args.map(formatDetail).join(' '));
      } catch {
        // ignore
      } finally {
        inside = false;
      }
    };
  target.error = wrap('error', origError as (...a: unknown[]) => void);
  target.warn = wrap('warn', origWarn as (...a: unknown[]) => void);
  return () => {
    target.error = origError;
    target.warn = origWarn;
  };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

function clean(value: string, cap: number): string {
  return value.replace(CONTROL, '').slice(0, cap);
}

/** Validates a renderer log entry from IPC; anything malformed gives undefined. */
export function sanitizeRendererEntry(raw: unknown): RendererLogEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.level !== 'error' && r.level !== 'warn') return undefined;
  if (typeof r.message !== 'string') return undefined;
  const out: RendererLogEntry = { level: r.level, message: clean(r.message, 2000) };
  if (typeof r.stack === 'string') out.stack = clean(r.stack, 8000);
  if (typeof r.source === 'string') out.source = clean(r.source, 200);
  return out;
}
