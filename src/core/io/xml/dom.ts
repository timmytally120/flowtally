import { createXmlScanner, decodeXml, parseAttrs } from './scanner';

/**
 * A small element tree for per-data-set XML files (ILCD, EcoSpold). Names are local names
 * (namespace prefixes dropped); attributes are keyed by local name and entity-decoded.
 */
export interface XmlElement {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** The element's own text (direct text nodes, decoded and concatenated), untrimmed. */
  readonly text: string;
}

interface Building {
  name: string;
  attrs: Record<string, string>;
  children: Building[];
  text: string;
}

/** Parses a whole document and returns its root element. Throws on unbalanced tags. */
export function parseXml(xml: string): XmlElement {
  const root: Building = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: Building[] = [root];
  const scanner = createXmlScanner({
    open(name, attrs) {
      const el: Building = { name, attrs: parseAttrs(attrs), children: [], text: '' };
      stack[stack.length - 1]!.children.push(el);
      stack.push(el);
    },
    close(name) {
      const top = stack.pop();
      if (!top || top === root || top.name !== name) {
        throw new Error(`Malformed XML: unexpected </${name}>`);
      }
    },
    text(text) {
      stack[stack.length - 1]!.text += decodeXml(text);
    },
  });
  scanner.write(xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml);
  if (stack.length !== 1)
    throw new Error(`Malformed XML: <${stack[stack.length - 1]!.name}> is not closed`);
  const first = root.children[0];
  if (!first) throw new Error('Malformed XML: no root element');
  return first;
}

/** The first child named `name`. */
export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find((c) => c.name === name);
}

/** Every child named `name`. */
export function children(el: XmlElement | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** Follows a `/`-separated path of child names, taking the first match at each step. */
export function path(el: XmlElement | undefined, p: string): XmlElement | undefined {
  let cur = el;
  for (const step of p.split('/')) {
    if (step === '') continue;
    cur = child(cur, step);
    if (!cur) return undefined;
  }
  return cur;
}

/** Every element reached by a `/`-separated path (all matches at the last step). */
export function pathAll(el: XmlElement | undefined, p: string): XmlElement[] {
  const steps = p.split('/').filter((s) => s !== '');
  const last = steps.pop();
  if (last === undefined) return el ? [el] : [];
  return children(path(el, steps.join('/')), last);
}

/** Trimmed text of the element at `p`, or undefined when absent or empty. */
export function textAt(el: XmlElement | undefined, p: string): string | undefined {
  const t = path(el, p)?.text.trim();
  return t === undefined || t === '' ? undefined : t;
}

/**
 * Picks one of several language variants (ILCD `xml:lang`): `lang`, then English, then the first.
 */
export function pickLang(els: readonly XmlElement[], lang = 'en'): XmlElement | undefined {
  return els.find((e) => e.attrs.lang === lang) ?? els.find((e) => e.attrs.lang === 'en') ?? els[0];
}
