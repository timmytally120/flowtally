/**
 * Incremental XML scanner: reports complete tags and the text between them. It skips comments,
 * processing instructions and the DOCTYPE (internal subsets included), passes CDATA through as
 * escaped text, and finds the end of a tag outside quoted attribute values. Namespaces are not
 * resolved: names are reported without their prefix. No DTD entities beyond the predefined ones.
 */
export interface XmlHandlers {
  /** `name` is the local name; `attrs` is the raw attribute text. */
  open(name: string, attrs: string, selfClosing: boolean): void;
  close(name: string): void;
  /** Raw text: pass it through `decodeXml` (CDATA arrives escaped, so the same call works). */
  text(text: string): void;
}

export interface XmlScanner {
  /** Feeds the next decoded chunk; incomplete tags and text are held back. */
  write(chunk: string): void;
}

const CDATA_OPEN = '<![CDATA[';
const COMMENT_OPEN = '<!--';

/** Escapes CDATA content so it can travel the normal text path. */
function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/** Index of the `>` that ends the tag starting at `lt`, ignoring `>` inside quotes; -1 if incomplete. */
function tagEnd(buf: string, lt: number): number {
  let quote = 0;
  for (let i = lt + 1; i < buf.length; i++) {
    const c = buf.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) quote = 0;
    } else if (c === 34 /* " */ || c === 39 /* ' */) {
      quote = c;
    } else if (c === 62 /* > */) {
      return i;
    }
  }
  return -1;
}

/** End of a `<!DOCTYPE …>` declaration, including an internal `[ … ]` subset; -1 if incomplete. */
function doctypeEnd(buf: string, lt: number): number {
  let depth = 0;
  for (let i = lt + 2; i < buf.length; i++) {
    const c = buf.charCodeAt(i);
    if (c === 91 /* [ */) depth++;
    else if (c === 93 /* ] */) depth--;
    else if (c === 62 /* > */ && depth <= 0) return i;
  }
  return -1;
}

export function createXmlScanner(h: XmlHandlers): XmlScanner {
  let carry = '';
  return {
    write(chunk) {
      const buf = carry === '' ? chunk : carry + chunk;
      let pos = 0;
      for (;;) {
        const lt = buf.indexOf('<', pos);
        if (lt < 0) break;
        if (lt > pos) h.text(buf.slice(pos, lt));
        pos = lt;
        const first = buf.charCodeAt(lt + 1);
        if (Number.isNaN(first)) break; // a lone '<' at the end of the chunk

        if (first === 33 /* ! */) {
          // Wait until we can tell a comment or CDATA from a declaration.
          if (buf.length - lt < CDATA_OPEN.length) {
            const head = buf.slice(lt);
            if (CDATA_OPEN.startsWith(head) || COMMENT_OPEN.startsWith(head)) break;
          }
          if (buf.startsWith(COMMENT_OPEN, lt)) {
            const end = buf.indexOf('-->', lt + 4);
            if (end < 0) break;
            pos = end + 3;
            continue;
          }
          if (buf.startsWith(CDATA_OPEN, lt)) {
            const end = buf.indexOf(']]>', lt + CDATA_OPEN.length);
            if (end < 0) break;
            const content = buf.slice(lt + CDATA_OPEN.length, end);
            if (content !== '') h.text(escapeText(content));
            pos = end + 3;
            continue;
          }
          const end = doctypeEnd(buf, lt);
          if (end < 0) break;
          pos = end + 1;
          continue;
        }
        if (first === 63 /* ? */) {
          const end = buf.indexOf('?>', lt + 2);
          if (end < 0) break;
          pos = end + 2;
          continue;
        }

        const gt = tagEnd(buf, lt);
        if (gt < 0) break;
        pos = gt + 1;
        if (first === 47 /* / */) {
          h.close(localName(buf.slice(lt + 2, gt).trim()));
          continue;
        }
        const selfClosing = buf.charCodeAt(gt - 1) === 47;
        const inner = buf.slice(lt + 1, selfClosing ? gt - 1 : gt);
        let end = 0;
        while (end < inner.length && !isSpace(inner.charCodeAt(end))) end++;
        const name = localName(inner.slice(0, end));
        h.open(name, inner.slice(end), selfClosing);
        if (selfClosing) h.close(name);
      }
      // Whatever is left (text, or an incomplete markup construct) may continue in the next chunk.
      carry = pos < buf.length ? buf.slice(pos) : '';
    },
  };
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

export function localName(name: string): string {
  const i = name.indexOf(':');
  return i < 0 ? name : name.slice(i + 1);
}

const attrCache = new Map<string, RegExp>();

/**
 * Value (entity-decoded) of attribute `name` in a raw attribute string, if present. `name` is
 * matched exactly, prefix included (e.g. `r:id`).
 */
export function getAttr(attrs: string, name: string): string | undefined {
  let re = attrCache.get(name);
  if (!re) {
    re = new RegExp(
      `(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    );
    attrCache.set(name, re);
  }
  const m = re.exec(attrs);
  if (!m) return undefined;
  return decodeXml(m[1] ?? m[2] ?? '');
}

const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Every attribute of a raw attribute string by local name (prefixes dropped), entity-decoded.
 * Namespace declarations (`xmlns`, `xmlns:*`) are left out; the first of two equal local names
 * wins.
 */
export function parseAttrs(attrs: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of attrs.matchAll(ATTR)) {
    const raw = m[1]!;
    if (raw === 'xmlns' || raw.startsWith('xmlns:')) continue;
    const name = localName(raw);
    if (!Object.hasOwn(out, name)) out[name] = decodeXml(m[2] ?? m[3] ?? '');
  }
  return out;
}

const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g;

/** Decodes the predefined XML entities and character references. */
export function decodeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(ENTITY, (m, e: string) => {
    switch (e) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
    }
    const code = e.charCodeAt(1) === 120 ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}
