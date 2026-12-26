/**
 * Canonical CAS registry number: leading zeros of the first group removed, so
 * `000124-38-9`, `124-38-9` and `CAS 124-38-9` compare equal. Undefined for anything that isn't
 * shaped like a CAS number (2-7 digits, 2 digits, 1 check digit).
 */
export function normalizeCas(cas: string | undefined): string | undefined {
  if (cas === undefined) return undefined;
  const m = /(\d{2,7})-(\d{2})-(\d)/.exec(cas);
  if (!m) return undefined;
  const first = m[1]!.replace(/^0+/, '');
  return first === '' ? undefined : `${first}-${m[2]!}-${m[3]!}`;
}
