/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import Database from 'better-sqlite3';
import { readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  RegistryUnavailableError,
  SCHEMA_VERSION,
  buildMigratedDatabase,
  migrateDatabase,
  openRegistryDatabase,
  registrySchemaFingerprint,
} from './db.js';
import { MIGRATIONS } from './migrations/index.js';

const versionOf = (db: Database.Database): number =>
  db.pragma('user_version', { simple: true }) as number;

const tableNames = (db: Database.Database): string[] =>
  (
    db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all() as { name: string }[]
  ).map((row) => row.name);

// The committed snapshot keeps the raw DDL rather than the normalised
// fingerprint, so the file stays readable and its diff reviewable.
function schemaDump(db: Database.Database): string {
  const rows = db
    .prepare(
      `SELECT sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
       ORDER BY type DESC, name`,
    )
    .all() as { sql: string }[];
  return `${rows.map((row) => `${row.sql.trim()};`).join('\n\n')}\n`;
}

const rowsIn = (db: Database.Database, table: string): number =>
  (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;

const indexNames = (db: Database.Database): string[] =>
  (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as {
      name: string;
    }[]
  ).map((row) => row.name);

function captureError(run: () => void): unknown {
  try {
    run();
    return undefined;
  } catch (err) {
    return err;
  }
}

describe('registry schema migrations', () => {
  it('brings a fresh database to head', () => {
    const db = openRegistryDatabase(':memory:');
    expect(versionOf(db)).toBe(SCHEMA_VERSION);
    expect(tableNames(db)).toContain('resources');
    db.close();
  });

  it('refuses a database written by a newer build without touching it', () => {
    const db = new Database(':memory:');
    migrateDatabase(db, ['CREATE TABLE thing (label TEXT)']);
    db.exec(`INSERT INTO thing (label) VALUES ('a'), ('b')`);
    db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);

    const error = captureError(() => migrateDatabase(db));

    expect(error).toBeInstanceOf(RegistryUnavailableError);
    expect((error as RegistryUnavailableError).reason).toBe('schema_too_new');
    expect((error as RegistryUnavailableError).version).toBe(
      SCHEMA_VERSION + 1,
    );
    // Refusing has to be read-only: the version stands and the rows remain.
    expect(versionOf(db)).toBe(SCHEMA_VERSION + 1);
    expect(rowsIn(db, 'thing')).toBe(2);
    db.close();
  });

  // Every version a real database could be sitting at must compose forward to
  // head. This is the check that stands in for a production recovery path, so it
  // has to keep covering each new migration as the list grows.
  it.each(MIGRATIONS.map((_, index) => index))(
    'composes forward to head from v%i',
    (from) => {
      const db = new Database(':memory:');
      migrateDatabase(db, MIGRATIONS.slice(0, from));
      expect(versionOf(db)).toBe(from);

      migrateDatabase(db);

      expect(versionOf(db)).toBe(SCHEMA_VERSION);
      const reference = buildMigratedDatabase();
      expect(registrySchemaFingerprint(db)).toBe(
        registrySchemaFingerprint(reference),
      );
      reference.close();
      db.close();
    },
  );

  /**
   * The directory listing has to be the complete manifest: one numbered file per
   * migration, contiguous from 0001, nothing defined inline in index.ts. Otherwise
   * a reader browsing `migrations/` sees a gap where a version lives somewhere
   * else, which is precisely the confusion the directory exists to prevent.
   */
  it('has exactly one contiguously numbered file per migration', () => {
    const files = readdirSync(join(__dirname, 'migrations'))
      .filter((name) => name !== 'index.ts')
      .sort();

    expect(files).toHaveLength(MIGRATIONS.length);
    expect(files.map((name) => name.slice(0, 4))).toStrictEqual(
      MIGRATIONS.map((_, index) => String(index + 1).padStart(4, '0')),
    );
    for (const name of files) {
      expect(name).toMatch(/^\d{4}-[a-z0-9-]+\.ts$/);
    }
  });

  // Regenerate with `vitest -u` when a migration changes the schema; the diff to
  // this file is what shows the net effect during review.
  it('matches the committed schema snapshot', async () => {
    const db = buildMigratedDatabase();
    await expect(schemaDump(db)).toMatchFileSnapshot('./schema-snapshot.sql');
    db.close();
  });

  describe('when a step fails', () => {
    const good = 'CREATE TABLE first (a)';
    // Two statements, the second invalid: the first must roll back with it.
    const broken = 'CREATE TABLE second (b); THIS IS NOT VALID SQL';

    it('rolls the step back and leaves the last applied version', () => {
      const db = new Database(':memory:');

      const error = captureError(() => migrateDatabase(db, [good, broken]));

      expect(error).toBeInstanceOf(RegistryUnavailableError);
      expect((error as RegistryUnavailableError).reason).toBe(
        'migration_failed',
      );
      // v1 committed; v2's partial work is gone along with its version bump.
      expect(versionOf(db)).toBe(1);
      expect(tableNames(db)).toStrictEqual(['first']);
      db.close();
    });

    it('resumes at the failed step once it is fixed, keeping the rows', () => {
      const db = new Database(':memory:');
      captureError(() => migrateDatabase(db, [good, broken]));
      db.exec(`INSERT INTO first (a) VALUES ('kept'), ('also kept')`);

      const fixed = 'CREATE TABLE second (b)';
      migrateDatabase(db, [good, fixed]);

      expect(versionOf(db)).toBe(2);
      expect(tableNames(db)).toStrictEqual(['first', 'second']);
      // Written after the failure, so they have to survive the retry too.
      expect(rowsIn(db, 'first')).toBe(2);
      db.close();
    });

    /**
     * The failure a test suite cannot otherwise reach: a step that is valid SQL
     * and fails only because of the rows the database happens to hold. Distinct
     * from the syntax-error case above — the statement is accepted, then rejected
     * on the data — and it has to leave nothing behind, or a retry after the fix
     * starts from a schema that is neither the old one nor the new one.
     */
    it('rolls back a step that only fails against existing rows', () => {
      const db = new Database(':memory:');
      migrateDatabase(db, ['CREATE TABLE thing (label TEXT)']);
      db.exec(`INSERT INTO thing (label) VALUES ('dup'), ('dup')`);

      const error = captureError(() =>
        migrateDatabase(db, [
          'CREATE TABLE thing (label TEXT)',
          `ALTER TABLE thing ADD COLUMN audited INTEGER;
           CREATE UNIQUE INDEX ix_label ON thing (label);`,
        ]),
      );

      expect((error as RegistryUnavailableError).reason).toBe(
        'migration_failed',
      );
      expect(versionOf(db)).toBe(1);
      // Neither half of the step survived, and the rows are untouched.
      expect(
        (db.pragma('table_info(thing)') as { name: string }[]).map(
          (c) => c.name,
        ),
      ).toStrictEqual(['label']);
      expect(indexNames(db)).not.toContain('ix_label');
      expect(rowsIn(db, 'thing')).toBe(2);
      db.close();
    });
  });

  // The existing failure tests only ever leave one step pending; this covers the
  // loop applying several in a single call and landing on the right version.
  it('applies every pending step in one pass', () => {
    const db = new Database(':memory:');
    migrateDatabase(db, ['CREATE TABLE first (a)']);
    db.exec(`INSERT INTO first (a) VALUES ('kept'), ('also kept')`);

    migrateDatabase(db, [
      'CREATE TABLE first (a)',
      'CREATE TABLE second (b)',
      'CREATE TABLE third (c)',
    ]);

    expect(versionOf(db)).toBe(3);
    expect(tableNames(db)).toStrictEqual(['first', 'second', 'third']);
    expect(rowsIn(db, 'first')).toBe(2);
    db.close();
  });
});
