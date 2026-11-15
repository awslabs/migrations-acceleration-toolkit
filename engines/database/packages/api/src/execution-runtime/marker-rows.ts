/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export function markerRows(
  stdout: string,
  marker: string,
  fields: string[],
): Record<string, string>[] {
  const columns = fields.map(
    (field, index) =>
      `(?<${field}>${index === fields.length - 1 ? '[^\\r\\n]*' : '[^|\\r\\n]*'})`,
  );
  const row = new RegExp(`${marker}${columns.join('\\|')}`, 'g');
  return [...stdout.matchAll(row)].map((match) => ({ ...match.groups }));
}

/** A row for `markerRows` to read back: the marker, then each column's text, separated by `|`. */
export function markerRowSql(marker: string, columns: string[]): string {
  return `'${marker}' + ${columns.join(" + '|' + ")}`;
}

/**
 * The text on one line, and '' for NULL. A `|` in it would split its column,
 * so it becomes `/`, unless `keepBars` for a last column read to the end of
 * the line.
 */
export function singleLineSql(
  expression: string,
  { keepBars = false }: { readonly keepBars?: boolean } = {},
): string {
  const line = `REPLACE(REPLACE(ISNULL(${expression}, ''), CHAR(13), ' '), CHAR(10), ' ')`;
  return keepBars ? line : `REPLACE(${line}, '|', '/')`;
}
