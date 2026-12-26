/** A `Product:` / `Product n:` header value: `<amount> <unit> <product> (of project <project>)`. */
export interface ResultProductRef {
  readonly amount: number;
  readonly unit: string;
  readonly product: string;
  readonly project: string;
}

export interface ResultHeader {
  readonly calculation: 'analyze' | 'compare';
  /** `Inventory`, `Impact assessment` or `Process contribution`. */
  readonly results: string;
  /** One for Analyze, one per product line for Compare. */
  readonly products: readonly ResultProductRef[];
  /** `library`: the library that holds the method, when known. */
  readonly method?: {
    readonly method: string;
    readonly nwSet?: string;
    readonly library?: string;
  };
  /** `Inventory`, `Characterization`, `Damage assessment`, `Normalization`, `Weighting`, `Single score`. */
  readonly indicator: string;
  /** The parameter sets behind the columns, with the values each one calculates with. */
  readonly parameterSets?: readonly {
    readonly name: string;
    /** One text per parameter: `dist (LC) = 100`. */
    readonly values: readonly string[];
  }[];
  readonly defaultUnits?: boolean;
  /** Every `label: | value` pair, label trimmed and without its colon. */
  readonly fields: Readonly<Record<string, string>>;
}

export interface ResultRow {
  /** Inventory: [substance, compartment]; impact tables: [category]; contribution: [process, project]. */
  readonly key: readonly string[];
  /** The row's unit as written; empty for normalisation rows. */
  readonly unit: string;
  /** One value per value column, in the row's unit. */
  readonly values: readonly number[];
}

/** One result export: header plus table. Match rows by key, never by position. */
export interface ResultTable {
  readonly header: ResultHeader;
  readonly keyColumns: readonly string[];
  /** Analyze: `Total`, the product, then direct inputs; Compare: one per product; a single product: one. */
  readonly valueColumns: readonly string[];
  readonly rows: readonly ResultRow[];
}
