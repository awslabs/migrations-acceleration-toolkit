/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import type { IInventoryRecord } from '../schema/inventory.js';

/**
 * Tables with a column type AWS DMS does not replicate (BFILE, ROWID, UROWID,
 * ANYDATA, REF, user-defined types). DMS writes NULL to such a column for
 * every row it applies during CDC, so their count decides whether Hybrid data
 * migration is locked (isHybridLocked in configure-execution-settings.ts).
 * The Discovery collector counts and lists them.
 */

function sameList(a: string[] | undefined, b: string[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((e, i) => e === y[i]);
}

/**
 * Applies an inventory edit to the two DMS-unsupported-type fields: neither
 * can be edited. They are what the collector found, and editing the count
 * down to 0 would turn Hybrid on over tables DMS would empty; collecting
 * again is how they change. An edit that changes either is refused rather
 * than dropped, so an old cached UI or a direct API call is told it did not
 * apply.
 */
export function applyDmsUnsupportedTypeEdit<
  T extends Partial<IInventoryRecord>,
>(oldRecord: Partial<IInventoryRecord>, newRecord: T): T {
  const countChanged =
    'dmsUnsupportedTypeTableCount' in newRecord &&
    newRecord.dmsUnsupportedTypeTableCount !==
      oldRecord.dmsUnsupportedTypeTableCount;
  const listChanged =
    'dmsUnsupportedTypeTables' in newRecord &&
    !sameList(
      newRecord.dmsUnsupportedTypeTables,
      oldRecord.dmsUnsupportedTypeTables,
    );
  if (countChanged || listChanged) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        'The tables with a column type DMS does not replicate cannot be edited. Collect the data again to update them.',
    });
  }
  return {
    ...newRecord,
    dmsUnsupportedTypeTableCount: oldRecord.dmsUnsupportedTypeTableCount,
    dmsUnsupportedTypeTables: oldRecord.dmsUnsupportedTypeTables ?? [],
  };
}
