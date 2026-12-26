/**
 * Renders resources/icon/icon.svg to icon.png, icon.ico and icon.icns.
 * Run with `npm run icons` (add `-- --keep` to keep the per-size temp renders).
 * Rasterising uses the installed Electron, so there are no extra dependencies.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIcns, buildIco } from './icons/containers';

const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const here = dirname(fileURLToPath(import.meta.url));
const iconDir = resolve(here, '..', 'resources', 'icon');
const keep = process.argv.includes('--keep');

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronBinary = require('electron') as unknown as string;
const tmp = mkdtempSync(join(tmpdir(), 'lca-icons-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const res = spawnSync(
  electronBinary,
  [join(here, 'icons', 'render.cjs'), join(iconDir, 'icon.svg'), tmp, SIZES.join(',')],
  { env, stdio: 'inherit' },
);
if (res.status !== 0) {
  console.error(`Electron render failed (status ${String(res.status)})`);
  process.exit(1);
}

const images = SIZES.map((size) => ({ size, png: readFileSync(join(tmp, `icon-${size}.png`)) }));
mkdirSync(iconDir, { recursive: true });
const big = images.find((i) => i.size === 1024)!.png;
writeFileSync(join(iconDir, 'icon.png'), big);
writeFileSync(join(iconDir, 'icon.ico'), buildIco(images));
writeFileSync(join(iconDir, 'icon.icns'), buildIcns(images));
console.log(`Wrote icon.png, icon.ico, icon.icns to ${iconDir}`);
if (keep) console.log(`Temp renders kept in ${tmp}`);
else rmSync(tmp, { recursive: true, force: true });
