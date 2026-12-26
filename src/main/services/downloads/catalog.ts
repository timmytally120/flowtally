import fs from 'node:fs';
import { parseCatalog, type Catalog } from '../../../shared/catalog';
import catalogJson from '../../../../resources/catalog/catalog.json';

/** The shipped open-database catalog (a static import, bundled by Vite), validated once. */
export const CATALOG: Catalog = parseCatalog(catalogJson);

/**
 * A catalog file used instead of the shipped one in unpackaged test runs (`FLOWTALLY_CATALOG`),
 * so e2e can download a small package from a local server (loopback http allowed).
 */
export function loadTestCatalog(file: string): Catalog {
  return parseCatalog(JSON.parse(fs.readFileSync(file, 'utf8')) as unknown, {
    allowLoopbackHttp: true,
  });
}
