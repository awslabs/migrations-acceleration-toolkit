/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import Database from 'better-sqlite3';
import { matDataPath } from ':mat/common';
import type {
  SchemaFailureReason,
  VersionedDatabaseStatus,
} from '../../schema/sqlite.js';

/**
 * The file-versioned SQLite mechanism both platform databases use: `user_version`
 * migrations applied one transaction at a time, a schema fingerprint that catches
 * a file built by a different build at the same version, and a lazily-opened
 * singleton whose failure is cached and reported rather than thrown at boot.
 *
 * Extracted from the resource registry, which was the first store to need it, so
 * the permission store (R6: "must follow the same pattern") reuses the mechanism
 * rather than restating it. Each store supplies its file name, its migration list
 * and its own error class — the class matters because call sites and tests do
 * `instanceof`, and each store's failure means something different to the UI.
 */

/** Base class for a store's "database unavailable" error. */
export class VersionedDatabaseError extends Error {
  readonly reason: SchemaFailureReason;
  readonly version: number | null;

  constructor(
    reason: SchemaFailureReason,
    message: string,
    options: { version?: number | null; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'VersionedDatabaseError';
    this.reason = reason;
    this.version = options.version ?? null;
  }
}

type VersionedDatabaseErrorClass<E extends VersionedDatabaseError> = new (
  reason: SchemaFailureReason,
  message: string,
  options?: { version?: number | null; cause?: unknown },
) => E;

export interface VersionedDatabaseOptions<E extends VersionedDatabaseError> {
  /** File name under `$MAT_DATA_DIR`, e.g. `resource-registry.db`. */
  readonly fileName: string;
  /** Append-only migration list; its length is the head schema version. */
  readonly migrations: readonly string[];
  /** The store's own error class, so `instanceof` keeps working at call sites. */
  readonly errorClass: VersionedDatabaseErrorClass<E>;
  /** Prefix for the single console.error when the singleton fails, e.g. `[Registry]`. */
  readonly logPrefix: string;
  /**
   * `sqlite_master` name patterns (SQL `LIKE`) to leave out of the fingerprint,
   * for objects created on demand at runtime rather than by a migration — they
   * legitimately differ between installs.
   */
  readonly fingerprintExclude?: readonly string[];
}

export interface VersionedDatabase<E extends VersionedDatabaseError> {
  /** The head schema version this build understands. */
  readonly schemaVersion: number;
  /** Absolute path of the database file. */
  databasePath(): string;
  /**
   * Apply every pending migration. `migrations` is injectable so tests can drive
   * a deliberately failing step.
   */
  migrate(db: Database.Database, migrations?: readonly string[]): void;
  /** Normalised DDL of everything a migration created, for equality checks. */
  fingerprint(db: Database.Database): string;
  /** A fresh in-memory database at head, built by the same migrations. */
  buildMigrated(): Database.Database;
  /** Open (and migrate) a database. Pass `':memory:'` in tests. */
  open(dbPath?: string): Database.Database;
  /** The lazily-opened process-wide connection; throws `E` when unavailable. */
  get(): Database.Database;
  /** Availability, for reporting to the UI instead of throwing. */
  status(): VersionedDatabaseStatus;
  /** Test seam: forget the cached connection/failure. */
  reset(): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createVersionedDatabase<E extends VersionedDatabaseError>(
  options: VersionedDatabaseOptions<E>,
): VersionedDatabase<E> {
  const {
    fileName,
    migrations: headMigrations,
    errorClass: StoreError,
    logPrefix,
    fingerprintExclude = [],
  } = options;

  const schemaVersion = headMigrations.length;
  const databasePath = () => matDataPath(fileName);

  const excludeClause = fingerprintExclude
    .map((pattern) => ` AND name NOT LIKE '${pattern}'`)
    .join('');

  function fingerprint(db: Database.Database): string {
    const rows = db
      .prepare(
        `SELECT sql FROM sqlite_master
         WHERE sql IS NOT NULL
           AND name NOT LIKE 'sqlite_%'${excludeClause}
         ORDER BY type DESC, name`,
      )
      .all() as { sql: string }[];

    return rows
      .map((row) =>
        row.sql
          .replace(/\s+/g, ' ')
          .replace(/ IF NOT EXISTS/gi, '')
          .trim(),
      )
      .join('\n');
  }

  // `user_version` lives in the file header, so bumping it inside the step's
  // transaction means a failed step rolls back to the last version that applied.
  function migrate(
    db: Database.Database,
    migrations: readonly string[] = headMigrations,
  ): void {
    const from = db.pragma('user_version', { simple: true }) as number;

    if (from > migrations.length) {
      throw new StoreError(
        'schema_too_new',
        `Database is at schema v${from}, but this build only understands ` +
          `v${migrations.length}. Downgrading the platform is not supported.`,
        { version: from },
      );
    }

    for (let version = from; version < migrations.length; version++) {
      try {
        db.transaction(() => {
          db.exec(migrations[version]);
          // Not bindable; the value is a literal from code, never user input.
          db.pragma(`user_version = ${version + 1}`);
        })();
      } catch (err) {
        throw new StoreError(
          'migration_failed',
          `Migration to schema v${version + 1} failed; database left at ` +
            `v${version}. Cause: ${errorMessage(err)}`,
          { version, cause: err },
        );
      }
    }
  }

  function buildMigrated(): Database.Database {
    const db = new Database(':memory:');
    migrate(db);
    return db;
  }

  // Covers what tests cannot: a file built by a different build at the same
  // version, e.g. two branches each adding their own v2. Otherwise that surfaces
  // as `no such column` from an unrelated query.
  function assertSchemaMatches(db: Database.Database, dbPath: string): void {
    const reference = buildMigrated();
    let expected: string;
    try {
      expected = fingerprint(reference);
    } finally {
      reference.close();
    }

    if (fingerprint(db) === expected) return;

    throw new StoreError(
      'schema_mismatch',
      `Database schema does not match what this build expects at ` +
        `v${schemaVersion}; it was likely created by a different build. ` +
        `Remove ${dbPath} to rebuild it.`,
      { version: db.pragma('user_version', { simple: true }) as number },
    );
  }

  function open(dbPath: string = databasePath()): Database.Database {
    let db: Database.Database;
    try {
      if (dbPath !== ':memory:') {
        mkdirSync(dirname(dbPath), { recursive: true });
      }
      db = new Database(dbPath);

      // WAL improves read/write concurrency; NORMAL is the recommended durability
      // tradeoff under WAL. foreign_keys is what makes the ON DELETE CASCADEs
      // real. All three precede migrate(): a pragma inside a transaction is
      // ignored.
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('foreign_keys = ON');
    } catch (err) {
      throw new StoreError(
        'open_failed',
        `Could not open ${dbPath}: ${errorMessage(err)}`,
        { cause: err },
      );
    }

    try {
      migrate(db);
      assertSchemaMatches(db, dbPath);
    } catch (err) {
      db.close();
      throw err;
    }

    return db;
  }

  let singleton: Database.Database | undefined;
  let failure: E | undefined;

  // A single connection serialises writes. The failure is cached because every
  // reason it can fail is deterministic.
  function get(): Database.Database {
    if (singleton) return singleton;
    if (failure) throw failure;

    try {
      singleton = open();
      return singleton;
    } catch (err) {
      failure =
        err instanceof VersionedDatabaseError
          ? (err as E)
          : new StoreError('open_failed', errorMessage(err), { cause: err });
      console.error(
        `${logPrefix} Unavailable (${failure.reason}): ${failure.message}`,
      );
      throw failure;
    }
  }

  function status(): VersionedDatabaseStatus {
    if (!singleton && !failure) {
      try {
        get();
      } catch {
        // Recorded in `failure` and reported below rather than rethrown.
      }
    }

    if (failure) {
      return {
        available: false,
        version: failure.version,
        expectedVersion: schemaVersion,
        reason: failure.reason,
        detail: failure.message,
        databasePath: databasePath(),
      };
    }

    return {
      available: true,
      version: schemaVersion,
      expectedVersion: schemaVersion,
    };
  }

  function reset(): void {
    singleton?.close();
    singleton = undefined;
    failure = undefined;
  }

  return {
    schemaVersion,
    databasePath,
    migrate,
    fingerprint,
    buildMigrated,
    open,
    get,
    status,
    reset,
  };
}
