/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import type { IInventoryRecord } from '../schema/inventory.js';
import { ORACLE_IDENTIFIER_RE } from './tables-without-key.js';

/**
 * The tables DMS CDC replicates are those of the migration schemas: the
 * generated task selects each of them and nothing else
 * (migration-sync-stack.ts.template). The collector counts the tables without
 * a primary key and those with a DMS-unsupported column type across every
 * application schema, though, because the migration schemas are decided
 * afterwards, in Review Inventory or the inventory CSV. These narrow the two
 * counts to the migration schemas, from the OWNER.TABLE lists the collector
 * writes beside them, so a schema left out of the migration no longer keeps
 * Hybrid data migration off.
 *
 * Whenever the narrowing cannot be trusted, the count is returned as it was
 * collected, which keeps Hybrid off exactly as before:
 *  - the list is not the complete set of tables the count counted: no list (an
 *    inventory from before the collector wrote one, or a hand-made CSV), a list
 *    truncated at the collector's column limit, or a count edited by hand;
 *  - an entry is not OWNER.TABLE with a plain Oracle identifier as OWNER;
 *  - the migration schemas are empty or hold something other than plain Oracle
 *    identifiers (such as `CO; HR`, which is one entry, not two).
 * Names are compared in upper case, so a lower-case schema or owner can only
 * count more tables in, never fewer.
 *
 * The narrowed counts are computed on every read rather than stored, so a
 * migration schema edited in Review Inventory takes effect at once.
 */

function ownerOf(entry: string): string | undefined {
  const dot = entry.indexOf('.');
  if (dot <= 0 || dot === entry.length - 1) return undefined;
  const owner = entry.slice(0, dot);
  return ORACLE_IDENTIFIER_RE.test(owner) ? owner.toUpperCase() : undefined;
}

function migrationSchemaSet(record: IInventoryRecord): Set<string> | undefined {
  const schemas = (record.migrationSchemas ?? []).map((s) => s.trim());
  if (schemas.length === 0) return undefined;
  if (!schemas.every((s) => ORACLE_IDENTIFIER_RE.test(s))) return undefined;
  return new Set(schemas.map((s) => s.toUpperCase()));
}

function countInMigrationSchemas(
  record: IInventoryRecord,
  count: number,
  tables: readonly string[] | undefined,
): number {
  if (count === 0) return 0;
  const list = tables ?? [];
  if (list.length !== count) return count;
  const schemas = migrationSchemaSet(record);
  if (!schemas) return count;
  let inScope = 0;
  for (const entry of list) {
    const owner = ownerOf(entry.trim());
    if (owner === undefined) return count;
    if (schemas.has(owner)) inScope++;
  }
  return inScope;
}

/** Tables without a primary key in the migration schemas (see above). */
export function scopedTablesWithoutPk(record: IInventoryRecord): number {
  return countInMigrationSchemas(
    record,
    record.tablesWithoutPk,
    record.tablesWithoutPkTables,
  );
}

/**
 * Tables with a column type DMS does not replicate in the migration schemas
 * (see above). Undefined when the count was not collected: unknown must not
 * read as "none".
 */
export function scopedDmsUnsupportedTypeTableCount(
  record: IInventoryRecord,
): number | undefined {
  const count = record.dmsUnsupportedTypeTableCount;
  if (count === undefined) return undefined;
  return countInMigrationSchemas(
    record,
    count,
    record.dmsUnsupportedTypeTables,
  );
}

function sameList(a: string[] | undefined, b: string[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((e, i) => e === y[i]);
}

/**
 * Applies an inventory edit to the list of tables without a primary key: it
 * cannot be edited. It is what the collector found, and taking a table off it
 * would let Hybrid on over a table DMS cannot replicate reliably; the
 * migration schemas are how the operator narrows it, and collecting again is
 * how it changes. An edit that changes it is refused rather than dropped, so
 * an old cached UI or a direct API call is told it did not apply.
 */
export function applyTablesWithoutPkListEdit<
  T extends Partial<IInventoryRecord>,
>(oldRecord: Partial<IInventoryRecord>, newRecord: T): T {
  if (
    'tablesWithoutPkTables' in newRecord &&
    !sameList(newRecord.tablesWithoutPkTables, oldRecord.tablesWithoutPkTables)
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        'The list of tables without a primary key cannot be edited. Collect the data again to update it.',
    });
  }
  return {
    ...newRecord,
    tablesWithoutPkTables: oldRecord.tablesWithoutPkTables ?? [],
  };
}
