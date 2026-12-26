/** XML: an incremental scanner for large parts and a small element tree for data-set files. */
export {
  createXmlScanner,
  decodeXml,
  getAttr,
  localName,
  parseAttrs,
  type XmlHandlers,
  type XmlScanner,
} from './scanner';
export { child, children, parseXml, path, pathAll, pickLang, textAt, type XmlElement } from './dom';
