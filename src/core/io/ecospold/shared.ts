import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { parseExpression, type Expr } from '../../engine/expressions/parse';
import { productKey } from '../../engine/link';
import { classifyContext, STYLE_LIST } from '../../mapping/contexts';
import {
  COMPARTMENT_SECTION,
  type Amount,
  type Compartment,
  type DiagnosticSink,
  type ElementaryFlow,
  type ElementarySection,
  type Uncertainty,
} from '../../model';
import { createXmlScanner, decodeXml, parseAttrs, type XmlElement } from '../xml';
import { openZip, type ZipArchive } from '../zip';

/** A finite number from XML text; undefined for absent or non-numeric text. */
export function num(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Sign-flips an amount: numbers directly, expressions as `-(expr)`. */
export function negate(a: Amount): Amount {
  return typeof a === 'number' ? -a : `-(${a})`;
}

/** Negating an uncertainty swaps and negates min and max; the spreads (SD²) are unchanged. */
export function negateUncertainty(u: Uncertainty | undefined): Uncertainty | undefined {
  if (!u) return u;
  const { min, max, ...rest } = u;
  return {
    ...rest,
    ...(max !== undefined && { min: -max }),
    ...(min !== undefined && { max: -min }),
  };
}

/**
 * What the data sets of one import supply: waste treatments or ordinary products. An input with a
 * negative amount is waste sent to treatment when a treatment supplies it, and a credit (an avoided
 * product) when an ordinary process does (B21).
 */
export class Suppliers {
  private readonly treatments = new Set<string>();
  private readonly ordinary = new Set<string>();

  /** `identifier`: what a provider link holds, when the format has one. */
  add(kind: 'treatment' | 'ordinary', name: string, identifier?: string): void {
    const set = kind === 'treatment' ? this.treatments : this.ordinary;
    set.add(`name:${productKey(name)}`);
    if (identifier !== undefined) set.add(`id:${identifier}`);
  }

  /**
   * The section of an input with a negative amount. The provider link decides when the import has
   * that data set, else the product name does. Without the supplier it stays waste to treatment,
   * with a warning: as an input with a negative amount a real treatment would become a credit.
   */
  negativeInputSection(
    name: string,
    provider: string | undefined,
    sink: DiagnosticSink,
    item: string,
  ): 'wasteToTreatment' | 'avoidedProducts' {
    const keys = [
      ...(provider !== undefined ? [`id:${provider}`] : []),
      `name:${productKey(name)}`,
    ];
    for (const k of keys) {
      if (this.treatments.has(k)) return 'wasteToTreatment';
      if (this.ordinary.has(k)) return 'avoidedProducts';
    }
    sink.report({
      severity: 'warning',
      code: 'unresolved-ref',
      message: `"${name}" has a negative amount and its supplier is not in this file: taken as waste to treatment. If it is a by-product credit, move it to Avoided products`,
      item,
    });
    return 'wasteToTreatment';
  }
}

/**
 * Product names that put an input in `electricityHeat`: ecoinvent names say `electricity, …` or
 * `heat, …` (the EcoSpold2 `inputGroup` 2 is honoured too). `wheat` does not match.
 */
export const ELECTRICITY_HEAT = /\b(electricity|heat)\b/i;

/** Every variable name an expression uses, lower-cased; undefined when it does not parse. */
export function expressionNames(text: string): Set<string> | undefined {
  let ast: Expr;
  try {
    ast = parseExpression(text);
  } catch {
    return undefined;
  }
  const names = new Set<string>();
  const walk = (e: Expr): void => {
    switch (e.type) {
      case 'name':
        names.add(e.name);
        break;
      case 'unary':
        walk(e.arg);
        break;
      case 'binary':
        walk(e.left);
        walk(e.right);
        break;
      case 'call':
        e.args.forEach(walk);
        break;
      case 'num':
        break;
    }
  };
  walk(ast);
  return names;
}

/** A UUID-shaped, deterministic id from a key (EcoSpold1 has no flow ids). */
export function stableUuid(key: string): string {
  const h = createHash('sha1').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface ElementaryContext {
  /** The context as published, segments joined with `/`. */
  readonly context: string;
  readonly compartment?: Compartment;
  readonly subCompartment: string;
  readonly section: ElementarySection;
}

/**
 * Maps an ecoinvent `compartment`/`subcompartment` pair onto the model. An unknown compartment
 * gives an `unknown-context` warning, section `nonMaterialEmissions` and the whole context as
 * sub-compartment.
 */
export function elementaryContext(
  compartment: string,
  subcompartment: string,
  sink: DiagnosticSink,
  item: string,
): ElementaryContext {
  const parts = [compartment, subcompartment].map((s) => s.trim()).filter((s) => s !== '');
  const cls = classifyContext(parts, 'ecoinvent');
  const context = parts.join('/');
  if (!cls.compartment) {
    sink.report({
      severity: 'warning',
      code: 'unknown-context',
      message: `Unknown elementary flow context "${context}"; kept under non-material emissions`,
      item,
    });
    return { context, subCompartment: cls.subCompartment, section: 'nonMaterialEmissions' };
  }
  return {
    context,
    compartment: cls.compartment,
    subCompartment: cls.subCompartment,
    section: COMPARTMENT_SECTION[cls.compartment],
  };
}

/** Elementary-flow master data: one record per id, later sightings only fill gaps. */
export class FlowCollector {
  readonly flows = new Map<string, ElementaryFlow>();

  add(flow: ElementaryFlow): void {
    const old = this.flows.get(flow.uuid);
    if (!old) {
      this.flows.set(flow.uuid, flow);
      return;
    }
    this.flows.set(flow.uuid, {
      ...old,
      ...(old.cas === undefined && flow.cas !== undefined && { cas: flow.cas }),
      ...(old.formula === undefined && flow.formula !== undefined && { formula: flow.formula }),
      synonyms: old.synonyms.length > 0 ? old.synonyms : flow.synonyms,
    });
  }
}

export const ECOINVENT_LIST = STYLE_LIST.ecoinvent;

/** The trimmed text of the English (else first) variant among same-named elements. */
export function firstText(els: readonly XmlElement[]): string | undefined {
  const pick = els.find((e) => e.attrs.lang === 'en') ?? els[0];
  const t = pick?.text.trim();
  return t === undefined || t === '' ? undefined : t;
}

/** The first bytes of a file as text, for detection. */
export async function readHead(path: string, bytes = 64 * 1024): Promise<string | undefined> {
  let fh;
  try {
    fh = await open(path, 'r');
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return undefined;
  } finally {
    await fh?.close();
  }
}

/**
 * The root element's local name and its namespace, found in a document head (comments and the
 * XML declaration come first). Undefined when the head holds no element.
 */
export function rootInfo(head: string): { name: string; namespace?: string } | undefined {
  const stripped = head.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const m = /<(?!\/|!|\?)([\w.-]+:)?([\w.-]+)([^>]*)>/.exec(stripped);
  if (!m) return undefined;
  const prefix = m[1] ? m[1].slice(0, -1) : '';
  const attr = new RegExp(
    `xmlns${prefix ? `:${prefix}` : ''}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  ).exec(m[3] ?? '');
  const ns = attr?.[1] ?? attr?.[2];
  return { name: m[2]!, ...(ns !== undefined && { namespace: ns }) };
}

/** Case-insensitive namespace comparison (ecoinvent writes `EcoInvent`). */
export function sameNamespace(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

/** The documents of an import: one XML file, or the entries of a zip. */
export interface DocSource {
  readonly kind: 'xml' | 'zip';
  /** Document names (entry names for a zip) in directory order. */
  readonly names: readonly string[];
  text(name: string): Promise<string>;
  close(): Promise<void>;
}

export async function openDocSource(path: string): Promise<DocSource> {
  const head = await readHead(path, 4);
  if (head !== undefined && head.startsWith('PK')) {
    const zip: ZipArchive = await openZip(path);
    return {
      kind: 'zip',
      names: zip.list().map((e) => e.name),
      text: (name) => zip.text(name),
      close: () => zip.close(),
    };
  }
  return {
    kind: 'xml',
    names: [basename(path)],
    async text() {
      const s = await readFile(path, 'utf8');
      return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
    },
    close: () => Promise.resolve(),
  };
}

/** The file name without directory and extension. */
export function projectName(path: string): string {
  return basename(path, extname(path));
}

/**
 * Splits a large XML text into the subtrees of every element named `name` (not nested in another
 * of the same name), so a multi-data-set file never needs one tree for the whole document.
 * `onElement` receives each complete element.
 */
export function forEachElement(
  xml: string,
  name: string,
  onElement: (el: XmlElement) => void,
): void {
  interface Building {
    name: string;
    attrs: Record<string, string>;
    children: Building[];
    text: string;
  }
  const stack: Building[] = [];
  const scanner = createXmlScanner({
    open(n, attrs) {
      if (stack.length === 0 && n !== name) return;
      const el: Building = { name: n, attrs: parseAttrs(attrs), children: [], text: '' };
      stack[stack.length - 1]?.children.push(el);
      stack.push(el);
    },
    close(n) {
      if (stack.length === 0) return;
      const top = stack.pop()!;
      if (top.name !== n) throw new Error(`Malformed XML: unexpected </${n}>`);
      if (stack.length === 0) onElement(top);
    },
    text(t) {
      const top = stack[stack.length - 1];
      if (top) top.text += decodeXml(t);
    },
  });
  const slice = 1 << 20;
  for (let i = 0; i < xml.length; i += slice) scanner.write(xml.slice(i, i + slice));
}
