/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type Database from 'better-sqlite3';
import type {
  RegistryFailureReason,
  RegistryStatus,
} from '../../schema/resource-registry.js';
import {
  VersionedDatabaseError,
  createVersionedDatabase,
} from '../sqlite/versioned-database.js';
import { MIGRATIONS } from './migrations/index.js';

const RESOURCE_REGISTRY_DB_FILE = 'resource-registry.db';

// Thrown from the lazy accessor, not at module load, so a broken registry
// degrades to one unavailable feature instead of stopping the backend booting.
export class RegistryUnavailableError extends VersionedDatabaseError {
  declare readonly reason: RegistryFailureReason;

  constructor(
    reason: RegistryFailureReason,
    message: string,
    options: { version?: number | null; cause?: unknown } = {},
  ) {
    super(reason, message, options);
    this.name = 'RegistryUnavailableError';
  }
}

// The per-tag expression indexes are excluded from the fingerprint: they are
// created on demand from whatever dimensions an engine declared, and so differ
// between installs.
const registryDb = createVersionedDatabase({
  fileName: RESOURCE_REGISTRY_DB_FILE,
  migrations: MIGRATIONS,
  errorClass: RegistryUnavailableError,
  logPrefix: '[Registry]',
  fingerprintExclude: ['ix_res_etag_%', 'ix_res_utag_%'],
});

export const SCHEMA_VERSION = registryDb.schemaVersion;

export function registrySchemaFingerprint(db: Database.Database): string {
  return registryDb.fingerprint(db);
}

export function migrateDatabase(
  db: Database.Database,
  migrations: readonly string[] = MIGRATIONS,
): void {
  registryDb.migrate(db, migrations);
}

/** A fresh database at head, built by the same migrations. */
export function buildMigratedDatabase(): Database.Database {
  return registryDb.buildMigrated();
}

/** Pass `':memory:'` as `dbPath` for tests. */
export function openRegistryDatabase(dbPath?: string): Database.Database {
  return registryDb.open(dbPath);
}

export function getRegistryDatabase(): Database.Database {
  return registryDb.get();
}

export function registryStatus(): RegistryStatus {
  return registryDb.status();
}
