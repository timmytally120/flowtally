import { FuseV1Options, FuseVersion } from '@electron/fuses';

/**
 * The fuses flipped in the packaged binary: the one list `forge.config.mts` applies at package time
 * and `npm run check:fuses` reads back from the packaged app.
 */
export const FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
} as const;
