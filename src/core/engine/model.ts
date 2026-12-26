import type { ImportRecord } from '../io/records';
import type {
  CalculationSetup,
  Method,
  Parameter,
  Process,
  ProductStage,
  UnitTable,
} from '../model';

/** One library's content as the engine sees it. */
export interface LibraryData {
  readonly name: string;
  readonly processes: readonly Process[];
  readonly stages: readonly ProductStage[];
  /**
   * File-level parameters: `project` scope applies to this library, `database` scope to all. The
   * latter only in models built from records; the app's come in `LcaModel.databaseParameters`.
   */
  readonly parameters: readonly Parameter[];
}

/**
 * Everything a calculation needs, as plain data: no database, no files. Built in memory from import
 * records (`modelFromRecords`) or from SQLite by the main process's model loader.
 */
export interface LcaModel {
  readonly units: UnitTable;
  /** In link-preference order: when a product name has providers in several libraries, the earlier library wins. */
  readonly libraries: readonly LibraryData[];
  /**
   * The database's own parameters, one per name, visible in every library. They win over
   * a library's `database`-scope parameters of the same name.
   */
  readonly databaseParameters?: readonly Parameter[];
}

/** A calculation's model plus what the setup refers to. */
export interface CalculationInput {
  readonly model: LcaModel;
  readonly setup: CalculationSetup;
  /** Required when the setup names a method. */
  readonly method?: Method;
}

interface MutableLibrary {
  name: string;
  processes: Process[];
  stages: ProductStage[];
  parameters: Parameter[];
}

/**
 * Groups import records into libraries. Each group's records go into the named library, created on
 * first use; libraries keep the order of first appearance. Records other than processes, stages and
 * parameters are ignored (methods, setups and reference data are passed separately).
 */
export function modelFromRecords(
  units: UnitTable,
  groups: Iterable<{ readonly library: string; readonly records: Iterable<ImportRecord> }>,
): LcaModel {
  const libs = new Map<string, MutableLibrary>();
  for (const g of groups) {
    let lib = libs.get(g.library);
    if (!lib) {
      lib = { name: g.library, processes: [], stages: [], parameters: [] };
      libs.set(g.library, lib);
    }
    for (const r of g.records) {
      if (r.type === 'process') lib.processes.push(r.process);
      else if (r.type === 'productStage') lib.stages.push(r.stage);
      else if (r.type === 'parameters') lib.parameters.push(...r.parameters);
    }
  }
  return { units, libraries: [...libs.values()] };
}
