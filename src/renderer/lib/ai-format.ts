import type { AiUsage } from '../../shared/dto';

const int = new Intl.NumberFormat('en-US');

/** `12,345 in (10,000 cached) · 678 out` */
export function formatUsage(u: AiUsage): string {
  const input = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const cached = u.cacheReadTokens > 0 ? ` (${int.format(u.cacheReadTokens)} cached)` : '';
  return `${int.format(input)} in${cached} · ${int.format(u.outputTokens)} out`;
}

/** `≈ $0.012 (estimate)`; empty when the cost is unknown. */
export function formatCost(usd: number | undefined): string {
  if (usd === undefined || !Number.isFinite(usd)) return '';
  const digits = usd < 0.01 ? 4 : usd < 1 ? 3 : 2;
  return `≈ $${usd.toFixed(digits)} (estimate)`;
}

/** Usage and, when known, cost: what every AI run shows when it ends. */
export function formatRunCost(u: AiUsage, usd?: number): string {
  const cost = formatCost(usd);
  return cost ? `${formatUsage(u)} · ${cost}` : formatUsage(u);
}
