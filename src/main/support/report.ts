import { homedir } from 'node:os';
import { lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { buildZip, type ZipItem } from '../../core/io/zip/write';
import { redactSecrets } from '../ai/redact';

export interface ReportInput {
  logsDir: string;
  crashDumpsDir: string;
  /** Becomes system.json. */
  system: Record<string, unknown>;
  /** Total cap for crash dumps (default 50 MiB). */
  /** Crash dumps are snapshots of process memory, so they are added only when asked for. */
  includeCrashDumps?: boolean;
  maxDumpBytes?: number;
  secrets?: readonly string[];
  now?: () => Date;
}

export interface ReportContents {
  items: ZipItem[];
  files: string[];
  skipped: string[];
}

export const REPORT_README = [
  'Flowtally issue report',
  '',
  'This archive holds:',
  '  system.json   application, Electron and operating system versions',
  '  logs/         the application log files (secrets removed)',
  '  crash/        crash dump files, only when you chose to include them (newest first,',
  '                size-capped). A crash dump is a snapshot of the app memory and may',
  '                contain fragments of what was open, including an API key.',
  '',
  'It does not contain databases, settings, imported data files or results. Paths in',
  'system.json show your home folder as ~.',
  'Check the contents before you send it.',
  '',
].join('\r\n');

const LOG_EXT = ['.log', '.txt'];
const DUMP_EXT = ['.dmp'];
/** Never included, whatever else matches. */
const NEVER = ['.db', '.db-wal', '.db-shm', '.sqlite', '.json', '.xlsx', '.csv'];

function allowed(name: string, exts: string[]): boolean {
  const n = name.toLowerCase();
  if (n === 'ai-keys.json' || NEVER.some((e) => n.endsWith(e))) return false;
  return exts.some((e) => n.endsWith(e));
}

interface Found {
  rel: string;
  full: string;
  size: number;
  mtime: number;
  name: string;
}

function list(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Dumps under root (depth at most 4, symlinks not followed); everything else goes to rest. */
function walk(root: string, dir: string, depth: number, ok: Found[], rest: string[]): void {
  for (const e of list(dir)) {
    const full = join(dir, e.name);
    const rel = full.slice(root.length + 1).replace(/\\/g, '/');
    if (e.isDirectory()) {
      if (depth < 4) walk(root, full, depth + 1, ok, rest);
      else rest.push(rel);
    } else if (e.isFile() && allowed(e.name, DUMP_EXT)) {
      try {
        const st = lstatSync(full);
        ok.push({ rel, full, size: st.size, mtime: st.mtimeMs, name: e.name });
      } catch {
        rest.push(rel);
      }
    } else {
      rest.push(rel);
    }
  }
}

export function collectReport(input: ReportInput): ReportContents {
  const secrets = input.secrets ?? [];
  const items: ZipItem[] = [
    { name: 'README.txt', data: REPORT_README },
    { name: 'system.json', data: JSON.stringify(input.system, null, 2) + '\n' },
  ];
  const skipped: string[] = [];

  for (const e of list(input.logsDir)) {
    if (e.isFile() && allowed(e.name, LOG_EXT)) {
      try {
        const text = readFileSync(join(input.logsDir, e.name), 'utf8');
        items.push({ name: `logs/${e.name}`, data: redactSecrets(text, secrets) });
      } catch {
        skipped.push(e.name);
      }
    } else {
      skipped.push(e.name);
    }
  }

  const dumps: Found[] = [];
  if (input.includeCrashDumps === true) {
    walk(input.crashDumpsDir, input.crashDumpsDir, 0, dumps, skipped);
  }
  dumps.sort((a, b) => b.mtime - a.mtime);
  const cap = input.maxDumpBytes ?? 50 * 1024 * 1024;
  const used = new Set<string>();
  let total = 0;
  for (const d of dumps) {
    if (total + d.size > cap) {
      skipped.push(d.rel);
      continue;
    }
    let name = d.name;
    for (let i = 2; used.has(name); i++) name = d.name.replace(/(\.[^.]*)$/, `-${i}$1`);
    try {
      items.push({ name: `crash/${name}`, data: readFileSync(d.full) });
      used.add(name);
      total += d.size;
    } catch {
      skipped.push(d.rel);
    }
  }
  return { items, files: items.map((i) => i.name), skipped };
}

export function buildReport(input: ReportInput): {
  zip: Buffer;
  files: string[];
  skipped: string[];
} {
  const { items, files, skipped } = collectReport(input);
  return { zip: buildZip(items), files, skipped };
}

/** `flowtally-report-YYYYMMDD-HHMMSS.zip` in local time. */
/** Shows the home folder as `~`, so paths in the report don't carry the user name. */
export function withoutHome(value: string, home = homedir()): string {
  if (!home) return value;
  const lower = process.platform === 'win32' || process.platform === 'darwin';
  const starts = lower
    ? value.toLowerCase().startsWith(home.toLowerCase())
    : value.startsWith(home);
  // Only a whole folder name: `/Users/al` must not match `/Users/alice`.
  const next = value.charAt(home.length);
  return starts && (next === '' || next === '/' || next === '\\')
    ? `~${value.slice(home.length)}`
    : value;
}

export function reportFileName(date: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  const d = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
  const t = `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `flowtally-report-${d}-${t}.zip`;
}
