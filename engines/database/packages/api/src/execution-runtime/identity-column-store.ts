/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { entityStore } from './entity-store-path.js';
import type { IdentityColumn } from './identity-columns.js';

const identityColumnStore = entityStore<{ columns: IdentityColumn[] }>(
  'identity-columns.json',
);

/**
 * Persists each identity column's kind as it was right after the Import
 * (`GENERATED ALWAYS` / `BY DEFAULT`, and whether `ON NULL`), so that
 * af3DataValidation can set it back after CDC. Written by a2ImportToRds after
 * every Import, and by ab3StartDmsCdc when A2 could not write it — always
 * before ab3StartDmsCdc sets the columns to `BY DEFAULT ON NULL`, because from
 * then on the Target no longer shows what they were.
 */
export async function saveIdentityColumns(
  migrationId: string,
  entityId: string | undefined,
  columns: IdentityColumn[],
): Promise<void> {
  await identityColumnStore.save(migrationId, entityId, { columns });
}

/** The recorded columns, or null when none were recorded — which is not the
 * same as an empty list: a database with no identity columns records `[]`. */
export async function loadIdentityColumns(
  migrationId: string,
  entityId: string | undefined,
): Promise<IdentityColumn[] | null> {
  return (
    (await identityColumnStore.load(migrationId, entityId))?.columns ?? null
  );
}
