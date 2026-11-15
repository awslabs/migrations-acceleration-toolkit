/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { dirname, join } from 'path';
import { entityStore, entityStorePaths } from './entity-store-path.js';

const FROZEN_SCN_FILE = 'frozen-scn.json';
const frozenScnStore = entityStore<{ scn: string }>(FROZEN_SCN_FILE);

/**
 * Persists the Source CURRENT_SCN frozen at quiesce time (§6.5.2 F1's
 * cutover gate). Deliberately a separate file from scn-store.ts's
 * export-scn.json — that one holds the Export-time SCN ab3StartDmsCdc
 * consumes as the DMS CDC start position, a different value at a
 * different point in the migration than this one. af1FinalCdcWait writes
 * this itself right after quiesce.
 */
export async function saveFrozenScn(
  migrationId: string,
  entityId: string | undefined,
  scn: string,
): Promise<void> {
  await frozenScnStore.save(migrationId, entityId, { scn });
}

export async function loadFrozenScn(
  migrationId: string,
  entityId: string | undefined,
): Promise<string | null> {
  return (await frozenScnStore.load(migrationId, entityId))?.scn ?? null;
}

/**
 * Forget the database's frozen SCN. uq7qQuiesceSource calls this as it starts:
 * every pass through UQ7Q is a new quiesce, so its SCN must be taken again, and
 * af1FinalCdcWait gates cutover on it. A value left from an earlier pass (an
 * AF1 retry, UA3's refresh loop, AB3's retry back to UB1) is lower than the
 * new one, and comparing against it would clear the gate too early.
 */
export const clearFrozenScn = frozenScnStore.clear;

/**
 * Forget the frozen SCN of every database under the migration, plus the
 * migration-wide file: for a uq7qQuiesceSource started without entity ids.
 * clearFrozenScn(migrationId, undefined) alone would leave the per-database
 * files, and af1FinalCdcWait reads those (it always passes the record's
 * dbIdentifier), so a value from an earlier pass would survive the clear.
 *
 * The Platform always passes the wave's entities, so this is a guard for
 * direct callers. AF1 only gets that far without entity ids for a migration of
 * one database (resolveExecutionRecords), so this clears no other database's
 * SCN that is still needed.
 */
export async function clearAllFrozenScns(migrationId: string): Promise<void> {
  const { write: migrationWide } = entityStorePaths(
    migrationId,
    undefined,
    FROZEN_SCN_FILE,
  );
  await fs.rm(migrationWide, { force: true });
  const entitiesDir = join(dirname(migrationWide), 'entities');
  let ids: string[];
  try {
    ids = await fs.readdir(entitiesDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const id of ids) {
    await fs.rm(join(entitiesDir, id, FROZEN_SCN_FILE), { force: true });
  }
}
