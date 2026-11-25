/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import type { IInventoryRecord } from '../schema/inventory.js';

/**
 * Tables with neither a primary key nor a unique index on NOT NULL columns
 * ("keyless" tables). AWS DMS cannot identify their rows during CDC. The
 * Discovery collector lists them as OWNER.TABLE across every application
 * schema and keeps their count beside the list. Nothing decides on them yet:
 * the migration path is chosen from tablesWithoutPk.
 */

/** Plain Oracle identifier — the same rule the DataPump SCHEMA_EXPR filter
 * and the AF3 validation queries apply (datapump-plsql-templates.ts,
 * data-validation-plsql-templates.ts). */
export const ORACLE_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_$#]*$/;

interface ITableRef {
  schema: string;
  table: string;
}

function parseEntry(entry: string): ITableRef | null {
  const dot = entry.indexOf('.');
  if (dot <= 0 || dot === entry.length - 1) return null;
  return { schema: entry.slice(0, dot), table: entry.slice(dot + 1) };
}

/**
 * Applies an inventory edit to the two keyless-table fields. The count is the
 * collector's own figure and cannot be edited directly: it stays as it was
 * while the list is unchanged, and follows the list's length once the operator
 * edits the list (an edited list is the operator's complete answer). A count
 * that differs while the list is unchanged is refused rather than dropped, so
 * an old cached UI or a direct API call is told its edit did not apply. An
 * edited list must hold OWNER.TABLE names, the form the collector writes.
 */
export function applyTablesWithoutKeyEdit<T extends Partial<IInventoryRecord>>(
  oldRecord: Partial<IInventoryRecord>,
  newRecord: T,
): T {
  const before = oldRecord.tablesWithoutKey ?? [];
  const after = (newRecord.tablesWithoutKey ?? []).map((e) => e.trim());
  const listChanged =
    before.length !== after.length || before.some((e, i) => e !== after[i]);

  if (!listChanged) {
    if (
      'tablesWithoutKeyCount' in newRecord &&
      newRecord.tablesWithoutKeyCount !== oldRecord.tablesWithoutKeyCount
    ) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message:
          'The count of tables without PK or UK cannot be changed directly. Edit the list of those tables instead; the count becomes the number of tables in the list.',
      });
    }
    return {
      ...newRecord,
      tablesWithoutKeyCount: oldRecord.tablesWithoutKeyCount,
    };
  }
  const invalid = after.filter((entry) => {
    const ref = parseEntry(entry);
    return (
      !ref ||
      !ORACLE_IDENTIFIER_RE.test(ref.schema) ||
      !ORACLE_IDENTIFIER_RE.test(ref.table)
    );
  });
  if (invalid.length > 0) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Tables without PK or UK must be OWNER.TABLE names of plain Oracle identifiers: ${invalid.join(', ')}`,
    });
  }
  return {
    ...newRecord,
    tablesWithoutKey: after,
    tablesWithoutKeyCount: after.length,
  };
}
