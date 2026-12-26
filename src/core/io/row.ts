/**
 * One sheet row or text line, split into cells (column A first). Trailing empty cells are
 * dropped, so a blank row is `[]`.
 */
export type Row = string[];

/**
 * Rows in file order. The n-th row yielded is sheet row / line n (1-based): readers yield `[]`
 * for rows absent from an Excel sheet, so row numbers stay exact up to 1,048,576.
 */
export type RowSource = AsyncIterable<Row>;

/** Excel's last sheet row. */
export const EXCEL_MAX_ROWS = 1_048_576;

/** Drops trailing empty cells in place and returns the row. */
export function trimTrailing(row: Row): Row {
  let n = row.length;
  while (n > 0 && row[n - 1] === '') n--;
  row.length = n;
  return row;
}
