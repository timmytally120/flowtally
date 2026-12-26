import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import type { Detection, Importer } from '../importer';
import { openZip } from '../zip';
import { importIlcd } from './import';
import { ILCD_NAMESPACE, kindOfEntry, sniffRoot } from './source';

/** Reads up to `n` bytes from the start of a file. */
async function head(path: string, n: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

/**
 * ILCD packages (zip with `processes/`, `flows/`, `lciamethods/` … folders) and single ILCD data
 * sets. Certain when the first data-set file declares an ILCD namespace.
 */
export const ilcdImporter: Importer = {
  format: 'ilcd',
  label: 'ILCD package',
  extensions: ['.zip', '.xml'],
  async detect(path): Promise<Detection | undefined> {
    try {
      if (extname(path).toLowerCase() === '.xml') {
        const sniff = sniffRoot(await head(path, 16384));
        if (!sniff?.ilcd) return undefined;
        return {
          format: 'ilcd',
          confidence: 'certain',
          details: { ...(sniff.version && { ilcdVersion: sniff.version }), dataSet: sniff.kind },
        };
      }
      const zip = await openZip(path);
      try {
        const first = zip.list().find((e) => kindOfEntry(e.name) !== undefined);
        if (!first) return undefined;
        const text = await zip.text(first);
        if (!text.includes(ILCD_NAMESPACE)) return undefined;
        const sniff = sniffRoot(text);
        if (!sniff?.ilcd) return undefined;
        return {
          format: 'ilcd',
          confidence: 'certain',
          details: sniff.version ? { ilcdVersion: sniff.version } : {},
        };
      } finally {
        await zip.close();
      }
    } catch {
      return undefined;
    }
  },
  import: importIlcd,
};
