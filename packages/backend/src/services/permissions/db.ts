/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type Database from 'better-sqlite3';
import type {
  PermissionStoreFailureReason,
  PermissionStoreStatus,
} from '../../schema/permissions.js';
import {
  VersionedDatabaseError,
  createVersionedDatabase,
} from '../sqlite/versioned-database.js';
import { MIGRATIONS } from './migrations/index.js';

const PERMISSIONS_DB_FILE = 'permissions.db';

/**
 * Thrown from the lazy accessor, not at module load, so a broken permission
 * database does not stop the backend booting (R6, mirroring the registry).
 *
 * What differs is the *consequence*: in deployed mode an unavailable permission
 * store must fail **closed** — every non-public procedure is denied rather than
 * allowed — because degrading to "no permissions found" would otherwise read as
 * "nothing is granted" for reads and, worse, could be mistaken for "no rule
 * applies" by a future caller. The authz plugin (Stage 4) turns this error into
 * `PRECONDITION_FAILED`; local mode never reaches it, since checks are bypassed.
 */
export class PermissionStoreUnavailableError extends VersionedDatabaseError {
  declare readonly reason: PermissionStoreFailureReason;

  constructor(
    reason: PermissionStoreFailureReason,
    message: string,
    options: { version?: number | null; cause?: unknown } = {},
  ) {
    super(reason, message, options);
    this.name = 'PermissionStoreUnavailableError';
  }
}

// Nothing is excluded from the fingerprint: every object in this database is
// created by a migration, so any difference is a real mismatch.
const permissionsDb = createVersionedDatabase({
  fileName: PERMISSIONS_DB_FILE,
  migrations: MIGRATIONS,
  errorClass: PermissionStoreUnavailableError,
  logPrefix: '[Permissions]',
});

export const SCHEMA_VERSION = permissionsDb.schemaVersion;

export function permissionsSchemaFingerprint(db: Database.Database): string {
  return permissionsDb.fingerprint(db);
}

export function migratePermissionDatabase(
  db: Database.Database,
  migrations: readonly string[] = MIGRATIONS,
): void {
  permissionsDb.migrate(db, migrations);
}

/** A fresh database at head, built by the same migrations. */
export function buildMigratedPermissionDatabase(): Database.Database {
  return permissionsDb.buildMigrated();
}

/** Pass `':memory:'` as `dbPath` for tests. */
export function openPermissionDatabase(dbPath?: string): Database.Database {
  return permissionsDb.open(dbPath);
}

export function getPermissionDatabase(): Database.Database {
  return permissionsDb.get();
}

export function permissionStoreStatus(): PermissionStoreStatus {
  return permissionsDb.status();
}
