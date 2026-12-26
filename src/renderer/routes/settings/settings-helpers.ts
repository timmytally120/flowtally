import type { AiModelInfo } from '../../../shared/dto';

/** `$5 / $25 per M tokens`; empty when the prices are unknown. */
export function priceHint(m: AiModelInfo | undefined): string {
  if (!m || m.inputPrice === undefined || m.outputPrice === undefined) return '';
  const n = (v: number) => `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
  return `${n(m.inputPrice)} / ${n(m.outputPrice)} per M tokens`;
}

/** The models to offer: the list, plus the current choice when the list lacks it. */
export function modelOptions(models: AiModelInfo[], current: string): AiModelInfo[] {
  if (!current || models.some((m) => m.id === current)) return models;
  return [{ id: current, label: current }, ...models];
}

export function keyStatusText(keyStored: boolean): string {
  return keyStored ? 'A key is stored' : 'No key stored';
}
