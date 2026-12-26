/**
 * Shape checks for the assistant's IPC requests (the renderer is trusted but its data is not
 * assumed well-formed). Electron-free.
 */
import type { AiFeature, AiProviderId } from '../../core/ai';
import type {
  AiAskRequest,
  AiDecideRequest,
  AiSettingsUpdate,
  AiSuggestRequest,
} from '../../shared/dto';
import { MAX_SUGGEST_KEYS } from './service';

function fail(message: string): never {
  throw new Error(`Malformed assistant request: ${message}`);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function id(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) fail(`${what} must be an id`);
  return v;
}

function text(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string' || v.length > max) fail(`${what} must be text (at most ${max})`);
  return v;
}

const FEATURES: readonly AiFeature[] = ['suggest', 'search', 'equivalents', 'map-gaps'];

export function checkProvider(v: unknown): AiProviderId {
  if (v !== 'anthropic') fail('unknown provider');
  return v;
}

export function checkFeature(v: unknown): AiFeature {
  if (!FEATURES.includes(v as AiFeature)) fail('unknown feature');
  return v as AiFeature;
}

export function checkSettings(v: unknown): AiSettingsUpdate {
  if (!isObject(v)) fail('settings');
  const out: AiSettingsUpdate = {};
  if (v.enabled !== undefined) {
    if (typeof v.enabled !== 'boolean') fail('enabled');
    out.enabled = v.enabled;
  }
  if (v.provider !== undefined) out.provider = checkProvider(v.provider);
  if (v.model !== undefined) out.model = text(v.model, 'model', 100);
  return out;
}

export function checkKeyRequest(v: unknown): { provider: AiProviderId; key: string } {
  if (!isObject(v)) fail('key');
  return { provider: checkProvider(v.provider), key: text(v.key, 'key', 500) };
}

export function checkSuggest(v: unknown): AiSuggestRequest {
  if (!isObject(v)) fail('suggest');
  const keys = v.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SUGGEST_KEYS) {
    fail(`keys must list 1 to ${MAX_SUGGEST_KEYS} flows`);
  }
  return {
    sessionId: text(v.sessionId, 'sessionId', 100),
    methodId: id(v.methodId, 'methodId'),
    keys: keys.map((k) => text(k, 'key', 2000)),
  };
}

export function checkAsk(v: unknown): AiAskRequest {
  if (!isObject(v)) fail('ask');
  switch (v.feature) {
    case 'search':
      return { feature: 'search', text: text(v.text, 'text', 500) };
    case 'equivalents':
      return { feature: 'equivalents', processId: id(v.processId, 'processId') };
    case 'map-gaps':
      return {
        feature: 'map-gaps',
        methodId: id(v.methodId, 'methodId'),
        ...(v.libraryId !== undefined && { libraryId: id(v.libraryId, 'libraryId') }),
      };
    default:
      return fail('unknown feature');
  }
}

export function checkDecide(v: unknown): AiDecideRequest {
  if (!isObject(v)) fail('decision');
  if (v.action !== 'accept' && v.action !== 'reject') fail('action');
  return { proposalId: text(v.proposalId, 'proposalId', 100), action: v.action };
}

export function checkPage(v: unknown): { offset?: number; limit?: number } {
  if (v === undefined) return {};
  if (!isObject(v)) fail('page');
  const out: { offset?: number; limit?: number } = {};
  for (const k of ['offset', 'limit'] as const) {
    const n = v[k];
    if (n === undefined) continue;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) fail(k);
    out[k] = n;
  }
  return out;
}
