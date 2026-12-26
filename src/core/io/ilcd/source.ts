import { child, children, parseXml, pickLang, textAt, type XmlElement } from '../xml';

/** The five ILCD data-set types this importer reads. */
export type DataSetKind = 'process' | 'flow' | 'flowproperty' | 'unitgroup' | 'lciamethod';

/** Package folder of each data-set type (ILCD 1.1 technical guide, package layout). */
export const FOLDER_KIND: Readonly<Record<string, DataSetKind>> = {
  processes: 'process',
  flows: 'flow',
  flowproperties: 'flowproperty',
  unitgroups: 'unitgroup',
  lciamethods: 'lciamethod',
};

/** Root element of each data-set type. */
export const ROOT_KIND: Readonly<Record<string, DataSetKind>> = {
  processDataSet: 'process',
  flowDataSet: 'flow',
  flowPropertyDataSet: 'flowproperty',
  unitGroupDataSet: 'unitgroup',
  LCIAMethodDataSet: 'lciamethod',
};

/** Namespace prefix shared by every ILCD schema. */
export const ILCD_NAMESPACE = 'http://lca.jrc.it/ILCD/';

/** One data-set file of a package (or the single file of an `.xml` import). */
export interface DataSetFile {
  readonly kind: DataSetKind;
  /** Entry name, for messages. */
  readonly name: string;
  text(): Promise<string>;
}

/**
 * The data-set type a zip entry holds, from the folder just above the file
 * (`ILCD/processes/<uuid>.xml`, root folder optional); undefined for anything else.
 */
export function kindOfEntry(entryName: string): DataSetKind | undefined {
  if (!/\.xml$/i.test(entryName)) return undefined;
  const parts = entryName.split('/');
  if (parts.length < 2) return undefined;
  return FOLDER_KIND[parts[parts.length - 2]!.toLowerCase()];
}

export interface RootSniff {
  readonly kind: DataSetKind;
  /** The root's `version` attribute (the ILCD format version), when present. */
  readonly version?: string;
  /** True when the root declares an ILCD namespace. */
  readonly ilcd: boolean;
}

/** Looks at the root start tag of an XML text without parsing it. Never throws. */
export function sniffRoot(text: string): RootSniff | undefined {
  const head = text
    .slice(text.charCodeAt(0) === 0xfeff ? 1 : 0, 16384)
    .replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, '');
  const m = /<(?:[A-Za-z_][\w.-]*:)?([A-Za-z]\w*)((?:\s[^>]*)?)>/.exec(head);
  if (!m) return undefined;
  const kind = ROOT_KIND[m[1]!];
  if (!kind) return undefined;
  const attrs = m[2] ?? '';
  const version = /\sversion\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
  return {
    kind,
    ilcd: attrs.includes(ILCD_NAMESPACE),
    ...(version !== undefined && { version }),
  };
}

/** Parses a data set; returns the error message instead of throwing. */
export function tryParse(text: string): { root: XmlElement } | { error: string } {
  try {
    return { root: parseXml(text) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** A number written in a data set; undefined when blank or not finite. */
export function num(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Text of the preferred-language variant among the children named `name` of `el`. */
export function langText(el: XmlElement | undefined, name: string): string | undefined {
  const t = pickLang(children(el, name))?.text.trim();
  return t === undefined || t === '' ? undefined : t;
}

/** The `<UUID>` of a data set, given the path of its `dataSetInformation`. */
export function uuidAt(root: XmlElement, infoPath: string): string | undefined {
  return textAt(root, `${infoPath}/UUID`);
}

/** `refObjectId` of the `referenceTo…` element at `p` (a UUID reference). */
export function refAt(el: XmlElement | undefined, p: string): string | undefined {
  const id = child(el, p)?.attrs.refObjectId?.trim();
  return id === undefined || id === '' ? undefined : id.toLowerCase();
}

/** Names joined with `, `: base name, treatment/standards/routes, mix and location, then properties. */
export function joinName(nameEl: XmlElement | undefined, lastPart: string): string {
  const parts = ['baseName', 'treatmentStandardsRoutes', 'mixAndLocationTypes', lastPart]
    .map((n) => langText(nameEl, n))
    .filter((s): s is string => s !== undefined);
  return parts.join(', ');
}

/** The classification path (`class` elements ordered by level, joined with `/`). */
export function classPath(infoEl: XmlElement | undefined): string {
  const cls = children(
    child(child(infoEl, 'classificationInformation'), 'classification'),
    'class',
  );
  return cls
    .slice()
    .sort((a, b) => Number(a.attrs.level ?? 0) - Number(b.attrs.level ?? 0))
    .map((c) => c.text.trim())
    .filter((s) => s !== '')
    .join('/');
}
