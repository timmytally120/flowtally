/**
 * Reads the fuse wire back from packaged apps and fails on any fuse that differs from
 * `fuses.config.mts`, so a Forge config or plugin regression can't ship unnoticed.
 *
 *   npm run check:fuses                    every app under out/ (`Flowtally-<platform>-<arch>`)
 *   npm run check:fuses -- <exe or .app>   one app
 */
import fs from 'node:fs';
import path from 'node:path';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { APP_NAME } from '../src/shared/app-info';
import { FUSES } from '../fuses.config.mts';

const OUT = path.resolve(__dirname, '..', 'out');

/** The packaged apps Forge wrote to `out/` (the Windows exe or the macOS bundle). */
function packagedApps(): string[] {
  if (!fs.existsSync(OUT)) return [];
  return fs
    .readdirSync(OUT)
    .filter((d) => d.startsWith(`${APP_NAME}-`))
    .flatMap((d) => [path.join(OUT, d, `${APP_NAME}.exe`), path.join(OUT, d, `${APP_NAME}.app`)])
    .filter((p) => fs.existsSync(p));
}

const stateName = (s: number | undefined): string =>
  s === FuseState.ENABLE
    ? 'on'
    : s === FuseState.DISABLE
      ? 'off'
      : s === undefined
        ? 'absent'
        : `state ${s}`;

/** The fuses of `app` that differ from `FUSES`, as readable lines. */
async function mismatches(app: string): Promise<string[]> {
  const wire = (await getCurrentFuseWire(app)) as unknown as Record<string, number | undefined>;
  const lines: string[] = [];
  for (const [key, want] of Object.entries(FUSES)) {
    if (key === 'version') continue;
    const expected = want ? FuseState.ENABLE : FuseState.DISABLE;
    const actual = wire[key];
    if (actual !== expected) {
      lines.push(
        `${FuseV1Options[Number(key)] ?? key}: expected ${stateName(expected)}, found ${stateName(actual)}`,
      );
    }
  }
  return lines;
}

async function main(): Promise<void> {
  const apps = process.argv.slice(2).length > 0 ? process.argv.slice(2) : packagedApps();
  if (apps.length === 0) {
    console.error(`No packaged app found in ${OUT}. Run "npm run package" first, or pass a path.`);
    process.exit(1);
  }
  let failed = false;
  for (const app of apps) {
    const bad = await mismatches(app);
    if (bad.length === 0) {
      console.log(`fuses ok: ${app}`);
    } else {
      failed = true;
      console.error(`fuses differ from fuses.config.mts: ${app}`);
      for (const line of bad) console.error(`  ${line}`);
    }
  }
  if (failed) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
