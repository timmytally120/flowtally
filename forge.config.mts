import { readFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FUSES } from './fuses.config.mts';

/**
 * Runtime modules the Vite main bundle leaves external. The Vite plugin packages
 * only `.vite/`, so these are copied into the packaged app's node_modules.
 * better-sqlite3 ships Node-API prebuilds (one per platform), so no Electron
 * rebuild is needed; only the target platform's binary is copied.
 */
async function copyNativeModules(buildPath: string, platform: string, arch: string): Promise<void> {
  const src = path.resolve(import.meta.dirname, 'node_modules', 'better-sqlite3');
  const dest = path.join(buildPath, 'node_modules', 'better-sqlite3');
  await mkdir(path.join(dest, 'prebuilds'), { recursive: true });
  await cp(path.join(src, 'package.json'), path.join(dest, 'package.json'));
  await cp(path.join(src, 'LICENSE'), path.join(dest, 'LICENSE'));
  await cp(path.join(src, 'lib'), path.join(dest, 'lib'), { recursive: true });
  await cp(
    path.join(src, 'prebuilds', `${platform}-${arch}.node`),
    path.join(dest, 'prebuilds', `${platform}-${arch}.node`),
  );
}

const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')) as {
  version: string;
  productName: string;
};
const ICON = path.resolve(import.meta.dirname, 'resources', 'icon', 'icon');

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    // The packager adds .ico (Windows) or .icns (macOS).
    icon: ICON,
    appBundleId: 'io.github.flowtally.app',
    appCategoryType: 'public.app-category.productivity',
    win32metadata: {
      // Squirrel names the Start-menu folder after CompanyName.
      CompanyName: pkg.productName,
      FileDescription: pkg.productName,
      ProductName: pkg.productName,
      InternalName: 'flowtally',
    },
    // The blank Excel templates ship as plain files next to the asar.
    extraResource: ['resources/templates'],
  },
  // Nothing needs rebuilding: better-sqlite3's prebuilds are Node-API (ABI-stable).
  // An empty list stops @electron/rebuild from compiling its bundled binding.gyp.
  rebuildConfig: {
    onlyModules: [],
  },
  hooks: {
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      await copyNativeModules(buildPath, platform, arch);
    },
  },
  makers: [
    // Per-user install without admin rights. Unsigned (the README says what to expect).
    new MakerSquirrel({
      name: 'flowtally',
      setupExe: `Flowtally-Setup-${pkg.version}.exe`,
      setupIcon: `${ICON}.ico`,
    }),
    // One DMG per architecture; unsigned.
    new MakerDMG((arch) => ({
      name: `Flowtally-${pkg.version}-${arch}`,
      title: pkg.productName,
      icon: `${ICON}.icns`,
      format: 'ULFO',
      overwrite: true,
    })),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          // The calculation worker thread (src/main/calc/), loaded from main as calc-worker.cjs.
          entry: 'src/main/calc-worker.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          // The import worker thread (src/main/import/), loaded from main as import-worker.cjs.
          entry: 'src/main/import-worker.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    new AutoUnpackNativesPlugin({}),
    // Fuses harden the packaged binary at package time (before code signing). The list lives in
    // fuses.config.mts, which `npm run check:fuses` reads back from the packaged app.
    new FusesPlugin({
      ...FUSES,
      // Flipping fuses breaks the macOS signature; re-sign ad hoc (the plugin does this only for
      // arm64, but the x64 build made on the Apple silicon runner needs it too).
      ...(process.platform === 'darwin' && { resetAdHocDarwinSignature: true }),
    }),
  ],
};

export default config;
