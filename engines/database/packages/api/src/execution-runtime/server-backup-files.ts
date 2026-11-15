/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { join } from 'path';
import { getMigrationSettingsDir } from '../procedures/inventory-io.js';
import { readJsonFile, writeJsonFileEntry } from './json-file.js';
import { assertProjectName } from './project-scoped-names.js';

/** A server's full backups, or its final log backups. */
export type ServerBackups = 'full-backups' | 'final-log-backups';

/** One of the files MAT keeps about a server's backups of this kind. */
export function serverBackupsFile(
  migrationId: string,
  backups: ServerBackups,
  fileName: string,
): string {
  return join(getMigrationSettingsDir(migrationId), backups, fileName);
}

interface IDatabaseRecordStore<
  TRecord extends { readonly databaseName: string },
> {
  /** Replaces the database's record. */
  save(
    migrationId: string,
    projectName: string,
    record: TRecord,
  ): Promise<void>;
  /** By database. */
  load(
    migrationId: string,
    projectName: string,
  ): Promise<Record<string, TRecord>>;
}

/** MAT's record of the latest backup of this kind it took of each database, a file per server. */
export function databaseRecordStore<
  TRecord extends { readonly databaseName: string },
>(backups: ServerBackups): IDatabaseRecordStore<TRecord> {
  const path = (migrationId: string, projectName: string) => {
    assertProjectName(projectName, 'a server backups file');
    return serverBackupsFile(migrationId, backups, `${projectName}.json`);
  };
  return {
    save: (migrationId, projectName, record) =>
      writeJsonFileEntry(
        path(migrationId, projectName),
        record.databaseName,
        record,
      ),
    load: async (migrationId, projectName) =>
      (await readJsonFile<Record<string, TRecord>>(
        path(migrationId, projectName),
      )) ?? {},
  };
}
