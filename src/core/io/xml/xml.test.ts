import { describe, expect, it } from 'vitest';
import {
  createXmlScanner,
  decodeXml,
  parseAttrs,
  parseXml,
  pathAll,
  pickLang,
  textAt,
} from './index';

/** Feeds `xml` in pieces of `size` characters and records the events. */
function scan(xml: string, size: number): string[] {
  const events: string[] = [];
  const s = createXmlScanner({
    open: (name, attrs, self) =>
      events.push(`<${name}${self ? '/' : ''}${parseAttrs(attrs).a ?? ''}>`),
    close: (name) => events.push(`</${name}>`),
    text: (t) => {
      const d = decodeXml(t);
      if (d.trim() !== '') events.push(d);
    },
  });
  for (let i = 0; i < xml.length; i += size) s.write(xml.slice(i, i + size));
  return events;
}

const DOC = `<?xml version="1.0"?>
<!DOCTYPE r [ <!ELEMENT r ANY> ]>
<!-- a comment with <tags> and > signs -->
<ns:r xmlns:ns="urn:x"><x a="1 > 0"/><y>&lt;a&gt; &amp; <![CDATA[<raw & text>]]></y></ns:r>`;

describe('XML scanner', () => {
  it('handles comments, CDATA, the DOCTYPE and > inside attribute values, in any chunking', () => {
    const expected = ['<r>', '<x/1 > 0>', '</x>', '<y>', '<a> & ', '<raw & text>', '</y>', '</r>'];
    for (const size of [1, 2, 3, 7, 1000]) expect(scan(DOC, size)).toEqual(expected);
  });

  it('parses attributes by local name, decoded, without namespace declarations', () => {
    expect(
      parseAttrs(` xmlns="u" xmlns:c="v" c:refObjectId="id1" xml:lang='en' v="a&amp;b"`),
    ).toEqual({
      refObjectId: 'id1',
      lang: 'en',
      v: 'a&b',
    });
  });
});

describe('XML element tree', () => {
  it('builds a tree with local names and text, and finds paths', () => {
    const root = parseXml(`\uFEFF<p:a xmlns:p="u"><b><c x="1">one</c><c x="2">two</c></b>
      <n xml:lang="de">Name</n><n xml:lang="en">Name EN</n></p:a>`);
    expect(root.name).toBe('a');
    expect(pathAll(root, 'b/c').map((c) => [c.attrs.x, c.text])).toEqual([
      ['1', 'one'],
      ['2', 'two'],
    ]);
    expect(textAt(root, 'b/c')).toBe('one');
    expect(textAt(root, 'b/missing')).toBeUndefined();
    expect(pickLang(pathAll(root, 'n'))?.text).toBe('Name EN');
    expect(pickLang(pathAll(root, 'n'), 'de')?.text).toBe('Name');
  });

  it('rejects unbalanced documents', () => {
    expect(() => parseXml('<a><b></a>')).toThrow(/Malformed/);
    expect(() => parseXml('<a>')).toThrow(/not closed/);
  });
});
