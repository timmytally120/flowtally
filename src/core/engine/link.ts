import { isProductStage, type Activity } from './types';

/** Product names compare trimmed and case-insensitively. */
export function productKey(name: string): string {
  return name.trim().toLowerCase();
}

const MAX_NAMED = 5;

/**
 * Says which items share a product name that a link can't choose between, and what to do about it.
 * They are always in one library (`ProductIndex.resolve`).
 */
export function ambiguousMessage(name: string, candidates: readonly Activity[]): string {
  const items = candidates
    .slice(0, MAX_NAMED)
    .map(
      (a) =>
        `the ${isProductStage(a) ? a.categoryType.toLowerCase() : 'process'} "${a.processName}"`,
    );
  const more = candidates.length - items.length;
  if (more > 0) items.push(`${more} more`);
  const last = items.pop();
  return (
    `Several items in "${candidates[0]?.library ?? ''}" provide "${name.trim()}": ` +
    `${items.join(', ')} and ${last}. Links go by product name, so give each its own name`
  );
}

/** What linking by name reads of an activity. */
export type Linkable = Pick<Activity, 'product' | 'library' | 'processId' | 'linkable'>;

export type LinkResult =
  | { readonly ok: true; readonly activity: number }
  | {
      readonly ok: false;
      readonly reason: 'missing' | 'ambiguous';
      readonly candidates: readonly number[];
    };

/**
 * Finds the provider of a product by name:
 * 0. when the exchange names a provider process (open formats), the activity of that process with
 *    this product, if there is exactly one; otherwise the name rules below decide;
 * 1. every activity whose product has that name;
 * 2. if several, those in the consumer's own library;
 * 3. if still several or none there, those in the earliest library of the model's library order.
 * One candidate left links; otherwise the link is missing or ambiguous.
 */
export class ProductIndex {
  private readonly byName = new Map<string, number[]>();

  constructor(
    private readonly activities: readonly Linkable[],
    /** Library names in link-preference order. */
    private readonly libraryOrder: readonly string[],
  ) {
    activities.forEach((a, i) => {
      if (a.linkable === false) return;
      const k = productKey(a.product);
      const list = this.byName.get(k);
      if (list) list.push(i);
      else this.byName.set(k, [i]);
    });
  }

  resolve(product: string, fromLibrary?: string, provider?: string): LinkResult {
    const all = this.byName.get(productKey(product)) ?? [];
    if (provider !== undefined) {
      const named = all.filter((i) => this.activities[i]!.processId === provider);
      if (named.length === 1) return { ok: true, activity: named[0]! };
    }
    if (all.length === 1) return { ok: true, activity: all[0]! };
    if (all.length === 0) return { ok: false, reason: 'missing', candidates: [] };
    if (fromLibrary !== undefined) {
      const own = all.filter((i) => this.activities[i]!.library === fromLibrary);
      if (own.length === 1) return { ok: true, activity: own[0]! };
      if (own.length > 1) return { ok: false, reason: 'ambiguous', candidates: own };
    }
    const rank = (i: number) => {
      const r = this.libraryOrder.indexOf(this.activities[i]!.library);
      return r < 0 ? Number.MAX_SAFE_INTEGER : r;
    };
    const best = Math.min(...all.map(rank));
    const first = all.filter((i) => rank(i) === best);
    return first.length === 1
      ? { ok: true, activity: first[0]! }
      : { ok: false, reason: 'ambiguous', candidates: first };
  }

  /** The activity with this product in exactly this library, if unique. */
  inLibrary(product: string, library: string): number | undefined {
    const list = (this.byName.get(productKey(product)) ?? []).filter(
      (i) => this.activities[i]!.library === library,
    );
    return list.length === 1 ? list[0] : undefined;
  }
}
