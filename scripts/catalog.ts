/**
 * Lists and downloads the open databases of the catalog.
 *
 *   npx tsx scripts/catalog.ts list
 *   npx tsx scripts/catalog.ts download <id> [--dir <path>] [--accept-licence] [--file <name>]
 *
 * `download` prints the licence and refuses without --accept-licence. It uses the download
 * core directly (no Electron, no database); the default folder is data/open-data/<id>.
 */
import path from 'node:path';
import { downloadFile } from '../src/main/services/downloads/download-file';
import { CATALOG } from '../src/main/services/downloads/catalog';

function usage(): never {
  console.error(
    [
      'Usage: npx tsx scripts/catalog.ts list',
      '       npx tsx scripts/catalog.ts download <id> [--dir <path>] [--accept-licence] [--file <name>]',
    ].join('\n'),
  );
  process.exit(2);
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

function list(): void {
  const rows = CATALOG.entries.map((e) => [e.id, e.name, e.version, e.access, e.licence.name]);
  const head = ['id', 'name', 'version', 'access', 'licence'];
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c]!.length)));
  const line = (r: string[]): string => r.map((v, c) => v.padEnd(widths[c]!)).join('  ');
  console.log(line(head));
  for (const r of rows) console.log(line(r));
  console.log(`\nChecked on ${CATALOG.checkedOn}.`);
}

async function download(argv: string[]): Promise<void> {
  let id: string | undefined;
  let dir: string | undefined;
  let only: string | undefined;
  let accepted = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') dir = argv[++i] ?? usage();
    else if (a === '--file') only = argv[++i] ?? usage();
    else if (a === '--accept-licence') accepted = true;
    else if (a?.startsWith('--')) usage();
    else id = a;
  }
  if (!id) usage();
  const entry = CATALOG.entries.find((e) => e.id === id);
  if (!entry) {
    console.error(`Unknown id "${id}". Known: ${CATALOG.entries.map((e) => e.id).join(', ')}`);
    process.exit(2);
  }

  const l = entry.licence;
  console.log(`${entry.name} (${entry.version}) by ${entry.publisher}`);
  console.log(`Licence: ${l.name}\n  ${l.url}\n  ${l.summary}`);
  if (l.notes) console.log(`  Note: ${l.notes}`);
  if (l.requiresAcceptance && !accepted) {
    console.error('\nRefusing to download: read the licence above and pass --accept-licence.');
    process.exit(1);
  }
  if (entry.access !== 'direct') {
    console.error(
      `\n"${entry.id}" cannot be downloaded automatically (${entry.access}). Get it from ${entry.landingUrl}`,
    );
    process.exit(1);
  }
  const files = entry.files.filter((f) => only === undefined || f.name === only);
  if (files.length === 0) {
    console.error(
      `No file "${only}" in ${entry.id}. Files: ${entry.files.map((f) => f.name).join(', ')}`,
    );
    process.exit(2);
  }

  const target = path.resolve(dir ?? path.join(__dirname, '..', 'data', 'open-data', entry.id));
  console.log(`\nDownloading ${files.length} file(s) to ${target}`);
  for (const f of files) {
    let shown = 0;
    const res = await downloadFile({
      url: f.url!,
      dest: path.join(target, f.name),
      ...(f.sha256 && { expectedSha256: f.sha256 }),
      onProgress: ({ bytes, total }) => {
        const now = Date.now();
        if (now - shown < 1000 && bytes !== total) return;
        shown = now;
        const pct = total ? ` (${((100 * bytes) / total).toFixed(0)}%)` : '';
        process.stdout.write(`\r  ${f.name}: ${fmtBytes(bytes)}${pct}      `);
      },
    });
    process.stdout.write('\r');
    console.log(`  ${f.name}: ${res.bytes} bytes  sha256 ${res.sha256}`);
  }
}

function main(): Promise<void> | void {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'list') return list();
  if (cmd === 'download') return download(rest);
  return usage();
}

Promise.resolve(main()).catch((err: unknown) => {
  console.error(`\n${(err as Error).message}`);
  process.exit(1);
});
