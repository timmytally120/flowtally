import { alignUnit, resolveUnit, sameUnitDefinition, type Unit, type UnitTable } from '../model';

/**
 * Unit names are global, but a package may use a known name for another unit: a rounded one
 * (1 lb = 0.45 kg) or a different one altogether (`a` for are instead of year). Its amounts keep
 * the meaning the package gave them: an amount in such a unit is stored in another unit of the
 * same unit group, whose meaning both sides agree on, converted with the package's own factor.
 */
export interface PackageUnitGroup {
  readonly id: string;
  /** The flow property the group measures; the `quantity` of its units. */
  readonly quantity: string;
  readonly refUnit: string;
  /** Factor to the reference unit, by unit name. */
  readonly units: ReadonlyMap<string, number>;
}

/** Another unit to store amounts in: 1 clashing unit = `factor` × `unit`. */
export interface UnitSubstitute {
  readonly unit: string;
  readonly factor: number;
}

export interface UnitClash {
  readonly name: string;
  /** What the package takes one of it to be, and the definition in charge. */
  readonly here: string;
  readonly known: string;
  /** The definition in charge comes from an earlier unit group of the same package. */
  readonly samePackage: boolean;
  /**
   * Undefined when the group's known units can't show which name is the odd one out: amounts then
   * keep the unit as written.
   */
  readonly substitute?: UnitSubstitute;
}

export interface PackageUnits {
  /** Units to store: the ones neither the database nor an earlier group of the package knows. */
  readonly units: readonly Unit[];
  readonly clashes: readonly UnitClash[];
  /** The substitute of a unit in a group, or undefined when amounts in it stay as they are. */
  readonly substitute: (groupId: string | undefined, unit: string) => UnitSubstitute | undefined;
}

interface Known {
  readonly name: string;
  /** Factor in the package's group. */
  readonly own: number;
  /** The definition in charge, against a reference unit of the database. */
  readonly factor: number;
  readonly referenceUnit: string;
  readonly quantity: string;
  /** Defined by an earlier group of the same package, not by the database. */
  readonly earlier: boolean;
}

const fold = (s: string): string => s.trim().toLowerCase();

const unitOf = (name: string, factor: number, g: PackageUnitGroup): Unit => ({
  name,
  factor,
  referenceUnit: g.refUnit,
  quantity: g.quantity,
  metric: false,
  calculate: false,
  edit: false,
});

const close = (x: number, y: number): boolean =>
  Math.abs(x - y) <= 1e-6 * Math.max(Math.abs(x), Math.abs(y));

/** Factors in published unit groups are rounded (1 lb = 0.45 kg, 1 ft = 0.3 m). */
const ROUNDING = 0.02;

/**
 * The entries alike that most of the group agrees on. A tie goes to the ones `prefer` singles
 * out; without that the choice is not `sure`.
 */
function leading<T>(
  items: readonly T[],
  alike: (a: T, b: T) => boolean,
  prefer: (item: T) => boolean,
): { members: readonly T[]; sure: boolean } {
  const groups = items.map((i) => items.filter((x) => alike(x, i)));
  const most = Math.max(0, ...groups.map((g) => g.length));
  const top = groups.filter((g) => g.length === most);
  const first = top[0];
  if (!first) return { members: [], sure: false };
  if (first.length === items.length) return { members: first, sure: true };
  const others = (g: readonly T[]): boolean => top.some((x) => !x.some((i) => g.includes(i)));
  if (!others(first)) return { members: first, sure: true };
  const preferred = top.filter((g) => g.some(prefer));
  if (preferred[0] && !preferred.some((g) => !g.some((i) => preferred[0]!.includes(i)))) {
    return { members: preferred[0], sure: true };
  }
  return { members: first, sure: false };
}

/**
 * Sorts out a package's units against the ones already known (`table`: the database's).
 *
 * The units of one group are multiples of each other, so their known definitions must be too. The
 * ones most of the group agrees with stay; a unit whose known definition doesn't fit them clashes.
 * That also finds a clashing reference unit (`a` as year among days and hours, known as are).
 * When a tie, or a single known name, doesn't show which one is off, nothing is converted.
 */
export function resolvePackageUnits(
  groups: Iterable<PackageUnitGroup>,
  table: UnitTable | undefined,
): PackageUnits {
  const db: UnitTable = table ?? new Map();
  const references = new Map([...db.values()].map((u) => [u.referenceUnit, u.quantity]));
  const seen = new Map<string, Unit>();
  const units: Unit[] = [];
  const clashes: UnitClash[] = [];
  const substitutes = new Map<string, Map<string, UnitSubstitute>>();
  const knownUnit = (name: string): Omit<Known, 'name' | 'own'> | undefined => {
    const before = seen.get(name);
    if (before) return { ...before, earlier: true };
    // A reference unit the table lacks itself is still known through the units that refer to it.
    const r =
      resolveUnit(name, db) ??
      (references.has(name) ? { factor: 1, referenceUnit: name } : undefined);
    if (!r) return undefined;
    const quantity =
      db.get(name)?.quantity ??
      db.get(r.referenceUnit)?.quantity ??
      references.get(r.referenceUnit) ??
      '';
    return { ...r, quantity, earlier: false };
  };

  for (const g of groups) {
    const known: Known[] = [];
    for (const [name, own] of g.units) {
      const k = knownUnit(name);
      if (k && own !== 0 && Number.isFinite(own)) known.push({ name, own, ...k });
    }
    const isRef = (k: Known): boolean => k.name === g.refUnit;
    const nameFits = (k: Known): boolean => fold(k.quantity) === fold(g.quantity);
    // Which quantity the group measures, then how large its reference unit is.
    const sameQuantity = (a: Known, b: Known): boolean => a.referenceUnit === b.referenceUnit;
    const quantity = leading(known, sameQuantity, nameFits);
    const candidates = quantity.members;
    const scaleOf = (k: Known): number => k.factor / k.own;
    const about = (x: Known, y: Known): boolean => {
      const [p, q] = [scaleOf(x), scaleOf(y)];
      return Math.abs(p - q) <= ROUNDING * Math.max(Math.abs(p), Math.abs(q));
    };
    // A reference unit on both sides (kg, MJ) is what a tie is measured by.
    const scale = leading(candidates, about, (k) => isRef(k) && k.name === k.referenceUnit);
    // Among definitions that differ by rounding only, the reference unit's is the exact one.
    const anchor =
      scale.members.find(isRef) ??
      leading(scale.members, (x, y) => close(scaleOf(x), scaleOf(y)), isRef).members[0];
    const agrees = (k: Known): boolean =>
      anchor !== undefined && sameQuantity(k, anchor) && close(scaleOf(k), scaleOf(anchor));
    const agreeing = known.filter(agrees);
    // One name that happens to be known says nothing about the group by itself.
    const alone = known.length === 1 && !known.some((k) => isRef(k) || nameFits(k));
    const sure = quantity.sure && scale.sure && !alone;

    const own = new Map<string, UnitSubstitute>();
    substitutes.set(g.id, own);
    // Amounts in a clashing unit go into the reference unit, or an agreed one if that clashes too.
    const refClashes = sure && known.some((k) => isRef(k) && !agrees(k));
    const target = refClashes ? anchor!.name : g.refUnit;
    const perTarget = g.units.get(target) || 1;
    for (const k of known) {
      const clash = {
        name: k.name,
        here: `${Number((k.own / perTarget).toPrecision(9))} ${target}`,
        known: `${k.factor} ${k.referenceUnit}`,
        samePackage: k.earlier,
      };
      const definition = { ...unitOf(k.name, k.own, g), quantity: g.quantity };
      // A name known only by another spelling isn't taken: the package's definition is stored.
      if (!k.earlier && !db.has(k.name)) continue;
      if (sure ? agrees(k) : sameUnitDefinition({ ...definition, ...k }, definition, db)) continue;
      // Not sure, but two groups of one package gave the name two meanings: the reference unit is
      // this group's own.
      const free = !known.some(isRef);
      if (!sure && !(k.earlier && free)) {
        clashes.push(clash);
        continue;
      }
      const substitute = { unit: target, factor: k.own / perTarget };
      own.set(k.name, substitute);
      clashes.push({ ...clash, substitute });
    }

    // New units are stored against the known ones when the group's reference unit is new itself
    // or clashes; otherwise as the package defines them.
    const anchored = sure && anchor !== undefined && !agreeing.some(isRef);
    for (const [name, factor] of g.units) {
      if (db.has(name) || seen.has(name)) continue;
      const unit: Unit = anchored
        ? {
            ...unitOf(name, factor * scaleOf(anchor), g),
            referenceUnit: anchor.referenceUnit,
            quantity: anchor.quantity,
          }
        : unitOf(name, factor, g);
      units.push(unit);
      seen.set(name, alignUnit(unit, db));
    }
  }
  return {
    units,
    clashes,
    substitute: (groupId, unit) =>
      groupId === undefined ? undefined : substitutes.get(groupId)?.get(unit),
  };
}

/** Severity, code, message and item of a clash's diagnostic. */
export function clashReport(c: UnitClash): ['info' | 'warning', 'unit-conflict', string, string] {
  const meanings = c.samePackage
    ? `This package has two units named "${c.name}": ${c.here}, and ${c.known} in another unit group`
    : `Unit "${c.name}" is ${c.here} in this package but ${c.known} in the database`;
  return c.substitute
    ? [
        'info',
        'unit-conflict',
        `${meanings}: amounts in it are stored in ${c.substitute.unit}, converted as the package defines it`,
        c.name,
      ]
    : [
        'warning',
        'unit-conflict',
        `${meanings}, and the package's other units don't show which is meant: amounts in it are read with the stored definition. Check them`,
        c.name,
      ];
}
