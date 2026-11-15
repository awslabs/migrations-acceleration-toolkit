/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { join } from 'path';
import { getMigrationSettingsDir } from '../procedures/inventory-io.js';
import { readJsonFile, removeJsonFile, writeJsonFile } from './json-file.js';

// The inventory entity id (dbIdentifier) becomes a directory name, so it must
// be one path segment. `$` and `#` are allowed because an Oracle DB_NAME may
// hold them; `/`, `..` and anything else outside this set are not.
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._$#-]{0,127}$/;

/**
 * The file for one database's execution-time value. Each database gets its own
 * `migrations/<id>/entities/<entityId>/` so two databases in a wave never
 * overwrite each other's. A task given no entity id uses the migration-wide
 * `migrations/<id>/<fileName>`.
 */
export function entityStorePaths(
  migrationId: string,
  entityId: string | undefined,
  fileName: string,
): { write: string } {
  if (entityId === undefined) {
    return { write: join(getMigrationSettingsDir(migrationId), fileName) };
  }
  if (!ENTITY_ID_RE.test(entityId)) {
    throw new Error(
      `Entity id '${entityId}' cannot be used as a store directory name.`,
    );
  }
  return {
    write: join(
      getMigrationSettingsDir(migrationId),
      'entities',
      entityId,
      fileName,
    ),
  };
}

/** One execution-time value of each database, kept in `fileName`. */
export function entityStore<T>(fileName: string) {
  const pathOf = (migrationId: string, entityId: string | undefined) =>
    entityStorePaths(migrationId, entityId, fileName).write;
  return {
    save: async (
      migrationId: string,
      entityId: string | undefined,
      value: T,
    ): Promise<void> => writeJsonFile(pathOf(migrationId, entityId), value),
    /** The database's value, or null when it has none. */
    load: async (
      migrationId: string,
      entityId: string | undefined,
    ): Promise<T | null> =>
      (await readJsonFile<T>(pathOf(migrationId, entityId))) ?? null,
    clear: async (
      migrationId: string,
      entityId: string | undefined,
    ): Promise<void> => {
      let path: string;
      try {
        path = pathOf(migrationId, entityId);
      } catch {
        // An id that cannot name a store directory never had a file written
        // under it, so there is nothing to forget.
        return;
      }
      await removeJsonFile(path);
    },
  };
}
