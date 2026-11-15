/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type Database from 'better-sqlite3';
import type {
  Dimension,
  InventoryItem,
  TagMap,
} from '../../schema/resource-registry.js';

/**
 * Engines declare reportable `dimensions` at discovery, each `key` a `$.`-dotted
 * JSON path into an inventory item. At intake the value is stored in
 * `engine_tags` under the *flattened name* (the key without `$.`). A flattened
 * name can itself contain dots (e.g. `performance.cpu.p99`), so it is always a
 * single literal map key, never re-split.
 */

export function flattenDimensionKey(key: string): string {
  return key.startsWith('$.') ? key.slice(2) : key;
}

export function resolveDimensionPath(
  item: Record<string, unknown>,
  key: string,
): unknown {
  const stripped = flattenDimensionKey(key);
  if (stripped === '') return undefined;

  const segments = stripped.split('.');
  let current: unknown = item;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function extractEngineTags(
  item: InventoryItem,
  dimensions: Dimension[],
): TagMap {
  const tags: TagMap = {};
  for (const dimension of dimensions) {
    const value = resolveDimensionPath(
      item as Record<string, unknown>,
      dimension.key,
    );
    if (value !== undefined) {
      tags[flattenDimensionKey(dimension.key)] = value;
    }
  }
  return tags;
}

type TagColumn = 'engine_tags' | 'user_tags';

// `etag`/`utag` distinguishes the two tag columns so their indexes never collide.
// Non-word characters are replaced to keep the (quoted) identifier legible.
export function dimensionIndexName(
  column: TagColumn,
  flatName: string,
): string {
  const prefix = column === 'engine_tags' ? 'ix_res_etag_' : 'ix_res_utag_';
  return `${prefix}${flatName.replace(/[^A-Za-z0-9]/g, '_')}`;
}

/**
 * Create an expression index over a tag column so GROUP BY/WHERE on a dimension
 * is indexable. The tag name is double-quoted inside the JSON path —
 * `$."performance.cpu.p99"` — otherwise SQLite reads the dots as nested-path
 * separators and the lookup misses. Idempotent.
 */
export function createDimensionIndex(
  db: Database.Database,
  column: TagColumn,
  flatName: string,
): void {
  const quotedIndex = dimensionIndexName(column, flatName).replace(/"/g, '""');
  // Escape both quote kinds: `"` for the JSON path's inner double-quotes and `'`
  // for the surrounding SQL string literal — otherwise a `'` in the tag key
  // breaks out of the literal and db.exec runs the rest as SQL (injection).
  const pathLiteral = flatName.replace(/"/g, '""').replace(/'/g, "''");
  db.exec(
    `CREATE INDEX IF NOT EXISTS "${quotedIndex}" ` +
      `ON resources (json_extract(${column}, '$."${pathLiteral}"'))`,
  );
}

export function ingestEngineDimensions(
  db: Database.Database,
  dimensions: Dimension[],
): void {
  for (const dimension of dimensions) {
    createDimensionIndex(db, 'engine_tags', flattenDimensionKey(dimension.key));
  }
}
