import fs from 'node:fs';
import type { AiProviderId } from '../../core/ai/types';
import { writeJsonAtomic } from './key-store';
import { DEFAULT_ANTHROPIC_MODEL } from './providers/anthropic-models';

export interface AiSettings {
  enabled: boolean;
  provider: AiProviderId;
  model: string;
}

export const DEFAULT_AI_SETTINGS: AiSettings = Object.freeze({
  enabled: true,
  provider: 'anthropic',
  model: DEFAULT_ANTHROPIC_MODEL,
});

const MODEL_RE = /^[A-Za-z0-9._:-]+$/;

function validModel(m: unknown): m is string {
  return typeof m === 'string' && m.length > 0 && m.length <= 100 && MODEL_RE.test(m);
}

export class SettingsStore {
  constructor(private readonly file: string) {}

  get(): AiSettings {
    const out: AiSettings = { ...DEFAULT_AI_SETTINGS };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
      if (raw.provider === 'anthropic') out.provider = raw.provider;
      if (validModel(raw.model)) out.model = raw.model;
    } catch {
      // Missing or corrupt: defaults.
    }
    return out;
  }

  update(patch: Partial<AiSettings>): AiSettings {
    if (patch.provider !== undefined && patch.provider !== 'anthropic') {
      throw new Error('Unknown AI provider.');
    }
    if (patch.model !== undefined && !validModel(patch.model)) {
      throw new Error('That is not a valid model id.');
    }
    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') {
      throw new Error('"enabled" must be true or false.');
    }
    const next: AiSettings = {
      ...this.get(),
      ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      ...(patch.provider !== undefined && { provider: patch.provider }),
      ...(patch.model !== undefined && { model: patch.model }),
    };
    writeJsonAtomic(this.file, next);
    return next;
  }
}
