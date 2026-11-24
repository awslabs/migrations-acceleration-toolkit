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
import {
  busyTimeoutMsFor,
  dataDirMode,
  journalModeFor,
} from './data-dir-mode.js';
import { holdsWriteLease } from './write-lease.js';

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

/**
 * The SQLite error code for a thrown value, looking through wrappers.
 *
 * `open()` reports failures as a `StoreError` with the driver's error as
 * `cause`, so the code is one level down — reading it off the wrapper silently
 * yields undefined, which is how a contention check can look right and never
 * fire.
 */
/**
 * Whether this path names a private, in-memory database.
 *
 * Shared by `openWritable` and `open`, which had drifted: `openWritable`
 * recognised only the bare `:memory:`, so a `file::memory:` path in shared mode
 * without the lease was opened `{ readonly: true }` — SQLite then rejects every
 * write and `migrate()` is skipped, leaving the store permanently broken rather
 * than merely read-only.
 */
function isInMemory(dbPath: string): boolean {
  return dbPath === ':memory:' || dbPath.startsWith('file::memory:');
}

function sqliteCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === 'object') {
      const code = (current as { code?: unknown }).code;
      if (typeof code === 'string') return code;
      current = (current as { cause?: unknown }).cause;
    } else {
      return undefined;
    }
  }
  return undefined;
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

  /**
   * A file on shared storage may only be written by the instance holding the
   * write lease. Opening read-only when we do not hold it makes that structural:
   * SQLite itself rejects the write with `SQLITE_READONLY` rather than relying on
   * every call site to remember to check. In-memory and local-disk databases are
   * always writable.
   */
  function openWritable(dbPath: string): boolean {
    if (isInMemory(dbPath)) return true;
    if (dataDirMode() !== 'shared') return true;
    return holdsWriteLease();
  }

  /**
   * Catch a damaged file at open instead of letting it surface as a malformed
   * b-tree on some unrelated query hours later. `quick_check` rather than
   * `integrity_check`: it skips the index-vs-table cross-check, which is the
   * expensive part, while still reading every page — about the right trade for
   * something on the boot path.
   *
   * This is what was missing when `permissions.db` was corrupted: the backend
   * opened it happily and logged a malformed-image stack trace on every request
   * for days, with no single clear statement of what was wrong.
   */
  function assertNotCorrupt(db: Database.Database, dbPath: string): void {
    let rows: { quick_check?: string }[];
    try {
      rows = db.pragma('quick_check(1)') as { quick_check?: string }[];
    } catch (err) {
      // Only an actual corruption code means corruption. The check also throws
      // for contention — SQLITE_BUSY/SQLITE_LOCKED are routine on shared
      // storage, where another instance may hold a lock — and reporting that as
      // `corrupt` would both mislead the operator and (because `corrupt` is a
      // deterministic reason) cache the store as unavailable until the lease
      // moves.
      const code = sqliteCode(err);
      const corrupting =
        typeof code === 'string' &&
        (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB');
      throw new StoreError(
        corrupting ? 'corrupt' : 'open_failed',
        `${dbPath} ${
          corrupting ? 'failed its integrity check' : 'could not be checked'
        }: ${errorMessage(err)}`,
        { cause: err },
      );
    }
    // An explicit `ok` is required, rather than "anything that is not a
    // complaint". No rows, or a shape this build does not recognise, means the
    // database was never actually verified — and accepting that as healthy is
    // the failure this check exists to prevent. Reported as `open_failed`, not
    // `corrupt`: there is no evidence of damage, only of an unperformed check,
    // and `corrupt` is cached as a deterministic reason.
    const first = rows[0]?.quick_check;
    if (first === undefined) {
      // Carries a BUSY code so `get()` classifies it transient. Without one it
      // was cached permanently on a writable open, which contradicts the
      // comment above: there is no evidence of damage here, only of a check
      // that did not run, and the realistic causes of an empty pragma result
      // (a contended connection, an odd driver state) clear on their own. A
      // store left unavailable until the lease moves is a much worse answer to
      // "the check did not run" than retrying it.
      throw new StoreError(
        'open_failed',
        `${dbPath} could not be checked: quick_check returned no result`,
        {
          cause: Object.assign(new Error('quick_check returned no rows'), {
            code: 'SQLITE_BUSY',
          }),
        },
      );
    }
    if (first !== 'ok') {
      throw new StoreError(
        'corrupt',
        `${dbPath} failed its integrity check: ${first}`,
      );
    }
  }

  function open(
    dbPath: string = databasePath(),
    writableOverride?: boolean,
  ): Database.Database {
    // Taken from the caller when it has one: `get()` records the writability it
    // decided on, and re-deriving it here would let the lease move in between,
    // so the connection and `openedWritable` could disagree permanently.
    const writable = writableOverride ?? openWritable(dbPath);
    const mode = dataDirMode();
    let db: Database.Database;
    // Tracked separately from `db` so the catch can tell "never opened" from
    // "opened, then a pragma threw" — the second case must close the handle,
    // which would otherwise keep its file locks and block the very journal-mode
    // switch a later reopen performs.
    let opened: Database.Database | undefined;
    try {
      if (dbPath !== ':memory:' && writable) {
        mkdirSync(dirname(dbPath), { recursive: true });
      }
      db = new Database(dbPath, writable ? {} : { readonly: true });
      opened = db;

      // The journal mode follows the storage, because WAL cannot be used on a
      // shared file system: its `-shm` index needs a coherent mmap that NFS does
      // not give between clients, and two instances writing under WAL is what
      // corrupted the permission database. A rollback journal there degrades to
      // lock contention instead. NORMAL is the recommended durability tradeoff,
      // and foreign_keys is what makes the ON DELETE CASCADEs real. All of these
      // precede migrate(): a pragma inside a transaction is ignored.
      // busy_timeout first: switching journal mode itself takes a lock, and on
      // shared storage another instance may hold one, so without the timeout
      // already in place the switch can fail instantly with SQLITE_BUSY and be
      // cached as an open failure.
      const busyMs = busyTimeoutMsFor(mode);
      if (busyMs > 0) db.pragma(`busy_timeout = ${busyMs}`);
      // An in-memory database has no journal file, and `PRAGMA journal_mode`
      // reports `memory` whatever is requested — so applying and checking the
      // mode would fabricate a mismatch and, since round 10 marks that
      // mismatch BUSY, retry it forever. There is also nothing to protect: an
      // in-memory database is private to this process.
      const inMemory = isInMemory(dbPath);
      if (!writable && !inMemory && mode === 'shared') {
        // A read-only open cannot change the journal mode, so all it can do is
        // refuse. Reading a WAL database from a second NFS client is not safe:
        // the `-shm` index needs a coherent mmap that NFS does not provide
        // between clients, so a reader can see a stale or torn view rather than
        // an error. Marked BUSY so `get()` treats it as transient — the writer
        // converts the file to a rollback journal on its next writable open,
        // and this instance then succeeds — instead of caching the store as
        // permanently unavailable.
        const current = String(
          db.pragma('journal_mode', { simple: true }) ?? '',
        ).toLowerCase();
        if (current === 'wal') {
          throw Object.assign(
            new Error(
              `refused to read ${dbPath}: it is in WAL mode, which cannot be ` +
                `read safely from a second instance on shared storage`,
            ),
            { code: 'SQLITE_BUSY' },
          );
        }
      }
      if (writable && !inMemory) {
        // The result is checked, not assumed. `PRAGMA journal_mode` does not
        // raise on failure — it returns the mode that is actually in force — so
        // a switch that could not be applied (another connection has the
        // database open in WAL, the lock could not be taken) would otherwise
        // leave this handle quietly in WAL. On shared storage that is exactly
        // the configuration that corrupted the permission database, so it is
        // refused rather than logged: failing to open is recoverable, running
        // WAL on EFS is not.
        const wanted = journalModeFor(mode);
        const applied = String(
          (
            db.pragma(`journal_mode = ${wanted}`) as { journal_mode?: string }[]
          )?.[0]?.journal_mode ?? '',
        );
        if (applied.toLowerCase() !== wanted.toLowerCase()) {
          if (mode === 'shared') {
            // Carries a BUSY code, because the reason the switch did not apply
            // is almost always that *another connection still holds the file*
            // — the previous lease holder, or its WAL connection — which is
            // transient. Thrown as a plain Error it was wrapped as
            // `open_failed`, classified non-transient and cached permanently,
            // so one contended boot left the new lease holder unavailable
            // until the lease moved again: the outage the contention handling
            // exists to prevent.
            throw Object.assign(
              new Error(
                `refused to open ${dbPath}: journal_mode is '${applied}' but ` +
                  `'${wanted}' is required on shared storage`,
              ),
              { code: 'SQLITE_BUSY' },
            );
          }
          console.warn(
            `[SQLite] ${dbPath}: journal_mode is '${applied}', not the ` +
              `requested '${wanted}'`,
          );
        }
      }
      db.pragma('synchronous = NORMAL');
      db.pragma('foreign_keys = ON');
    } catch (err) {
      // Closed before throwing: a leaked handle holds file locks, and with
      // read-only opens now retrying there would be one leak per retry.
      try {
        opened?.close();
      } catch {
        // Nothing useful to do; the original error is what matters.
      }
      // Classified by the SQLite code, not reported as a generic failure. A
      // damaged file can make the `journal_mode` or `busy_timeout` pragma throw
      // *before* `assertNotCorrupt` ever runs, and calling that
      // "could not open" hid the single condition this check exists to
      // surface — and on the writable path cached it permanently under the
      // wrong reason, so the operator was never told what to restore.
      const code = sqliteCode(err);
      const corrupting =
        typeof code === 'string' &&
        (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB');
      throw new StoreError(
        corrupting ? 'corrupt' : 'open_failed',
        corrupting
          ? `${dbPath} failed to open because it is damaged: ${errorMessage(err)}`
          : `Could not open ${dbPath}${writable ? '' : ' (read-only)'}: ${errorMessage(err)}`,
        { cause: err },
      );
    }

    try {
      assertNotCorrupt(db, dbPath);
      // Only the writer migrates. A read-only replica that finds the file behind
      // the schema this build wants reports `schema_mismatch` through the normal
      // path rather than trying, and failing, to write.
      if (writable) migrate(db);
      assertSchemaMatches(db, dbPath);
    } catch (err) {
      db.close();
      throw err;
    }

    return db;
  }

  let singleton: Database.Database | undefined;
  let failure: E | undefined;
  /** Last read-only failure, replayed during the backoff window below. */
  let transientFailure: E | undefined;
  let openedWritable: boolean | undefined;
  /**
   * When an open last failed *transiently* — a read-only replica whose writer
   * has not finished preparing the file, or a contended open on shared storage.
   * Those are not cached as permanent, but retrying on every request would
   * re-run `quick_check` over every page and log a line each time, so attempts
   * are spaced out.
   */
  let lastReadOnlyFailureAt = 0;
  /** How long a retryable open failure is replayed before trying again. */
  const READ_ONLY_RETRY_MS = 5_000;
  /**
   * The same, for a failure whose *reason* is deterministic — corruption or a
   * schema this build cannot migrate.
   *
   * Two review rounds pulled this in opposite directions, and both were right
   * about their own case:
   *
   * - retried on the 5s cadence, a genuinely corrupt replica ran a full
   *   `quick_check` and logged an error every five seconds for the life of the
   *   process, and the one condition an operator must act on was never
   *   escalated;
   * - cached permanently, a replica could be stuck unavailable on a *false*
   *   positive — a schema the lease holder has not finished upgrading during a
   *   rolling deploy, or a torn read of a file another client is mid-commit on,
   *   which NFS does not prevent — until the lease happened to move.
   *
   * A long backoff resolves both: the hot loop is gone and the log is one line
   * a minute instead of twelve, while the replica still recovers by itself once
   * the writer's view settles. A *writable* open is different and still cached
   * permanently — the writer's view is authoritative, so corruption it sees is
   * real and needs an operator.
   */
  const DETERMINISTIC_RETRY_MS = 60_000;
  let lastFailureWasDeterministic = false;
  /**
   * Consecutive transient failures, which widen the backoff and eventually
   * escalate.
   *
   * A persistently contended *writable* open was the worst case: each attempt
   * paid for a full open plus a whole-file `quick_check` and logged an error,
   * every five seconds, for as long as the contention lasted — and because
   * contention is transient it never escalated, so an operator was never told
   * the lease holder could not open its own database.
   */
  let consecutiveTransientFailures = 0;
  /** Ceiling for the widened backoff; see `consecutiveTransientFailures`. */
  const MAX_TRANSIENT_RETRY_MS = 30_000;
  /** After this many consecutive transient failures, say so loudly once. */
  const TRANSIENT_ESCALATE_AFTER = 12;
  /** Whether the escalation above has already been emitted for this run. */
  let escalated = false;
  /** Whether the deferred-reopen warning has been emitted for this deferral. */
  let deferredReopenLogged = false;

  // A single connection serialises writes. The failure is cached because every
  // reason it can fail is deterministic *for a given writability* — so taking or
  // losing the write lease invalidates both the connection and the cached
  // failure, and the next caller re-opens in the right mode. That self-heals the
  // handoff: no external wiring has to remember to reset these stores when the
  // lease moves.
  function get(): Database.Database {
    const writable = openWritable(databasePath());
    // A handle inside an open transaction is never *closed* — closing it under
    // a running statement fails the rest of the write with "database connection
    // is not open" — but which of the two directions it is matters.
    //
    // Lease **gained** mid-transaction (read-only -> writable): deferred
    // silently. The read-only handle is still valid for the rest of the
    // transaction, and the next access after it reopens read-write.
    //
    // Lease **lost** mid-transaction (writable -> read-only): refused. This
    // instance is no longer the writer, so letting it commit is exactly the
    // overlap the lease exists to remove. Throwing rather than closing is what
    // makes this safe: `db.transaction()` rolls back when its callback throws,
    // so the write is abandoned atomically and the caller gets an error —
    // nothing is left half-applied. Earlier rounds accepted the overlap on the
    // grounds that a rollback journal makes a second writer contend rather than
    // corrupt, which is true, but a clean refusal is available and strictly
    // better than relying on that.
    //
    // What this does *not* promise: it is checked when `get()` is called, so a
    // transaction that already holds the handle and never reaches a store
    // method again can still commit after the lease moves. That cannot be
    // detected from here, and it is bounded by the same two facts the rollback
    // journal gives — the overlap contends rather than corrupts, and it lasts
    // one transaction. What makes the guard effective in practice is the
    // convention it relies on: the stores resolve `getX()` per access and never
    // memoise a handle, which is itself a regression-tested property (the `??=`
    // defect that caused 36 production write failures).
    const deferringReopen =
      openedWritable !== undefined &&
      openedWritable !== writable &&
      singleton?.inTransaction === true;
    // Cleared on any call that is *not* deferring, which is the first point at
    // which the transaction that caused a deferral is known to be over.
    // Clearing it unconditionally at the top of `get()` would reset the flag
    // before the check below reads it, so every statement logged again — the
    // spam this exists to stop.
    if (!deferringReopen) deferredReopenLogged = false;
    if (deferringReopen && singleton) {
      if (!writable) {
        if (!deferredReopenLogged) {
          deferredReopenLogged = true;
          console.error(
            `${logPrefix} Write lease lost during an open transaction; ` +
              `refusing the rest of it so this instance cannot write ` +
              `alongside the new holder. The transaction will roll back.`,
          );
        }
        throw new StoreError(
          'lease_lost',
          `${databasePath()} is no longer writable: the write lease moved to ` +
            `another instance during this transaction`,
        );
      }
      // Logged once per deferral, not once per `get()`: a store method can
      // reach `get()` many times inside one transaction, and the same warning
      // repeated per statement buries the single fact worth knowing.
      if (!deferredReopenLogged) {
        deferredReopenLogged = true;
        console.warn(
          `${logPrefix} Write lease acquired during an open transaction; ` +
            `deferring the reopen until it completes. Reads continue; a ` +
            `*write* inside this transaction still fails with ` +
            `SQLITE_READONLY, because the handle it runs on was opened before ` +
            `the lease arrived.`,
        );
      }
      return singleton;
    }
    if (openedWritable !== undefined && openedWritable !== writable) {
      // Closed, and closed *first*: leaving the superseded connection open
      // blocks the journal-mode switch the reopen has to perform
      // (`database is locked`), so holding onto it to protect in-flight callers
      // trades a theoretical failure for a certain one — verified by trying it.
      //
      // Closing is safe here because nothing holds this handle across a
      // suspension point: better-sqlite3 is synchronous, the stores resolve
      // `getX()` per access rather than memoising it, no prepared statement is
      // cached, and none of their methods are async. A caller therefore obtains
      // the handle and finishes with it inside one tick.
      //
      // Wrapped so a close that throws cannot leave `singleton`/`failure`
      // pointing at a connection that is already gone.
      const stale = singleton;
      singleton = undefined;
      failure = undefined;
      // Cleared with `failure`: otherwise the backoff below replays a read-only
      // error for up to 5s after the lease is acquired, leaving the new writer
      // unavailable when a read-write open would now succeed.
      transientFailure = undefined;
      lastReadOnlyFailureAt = 0;
      lastFailureWasDeterministic = false;
      consecutiveTransientFailures = 0;
      // The latch goes too. Left set, one escalation anywhere in this process
      // silenced the escalation for every later lease holder — so the single
      // line that tells an operator the failures have stopped being transient
      // would never be emitted again.
      escalated = false;
      try {
        stale?.close();
      } catch {
        // Already closed, or closed by something that still held it.
      }
      console.log(
        `${logPrefix} Reopening ${writable ? 'read-write (write lease acquired)' : 'read-only (write lease released)'}`,
      );
    }

    if (singleton) return singleton;
    if (failure) throw failure;
    if (
      transientFailure &&
      Date.now() - lastReadOnlyFailureAt <
        (lastFailureWasDeterministic
          ? DETERMINISTIC_RETRY_MS
          : Math.min(
              READ_ONLY_RETRY_MS * consecutiveTransientFailures,
              MAX_TRANSIENT_RETRY_MS,
            ))
    ) {
      // Inside the backoff window: report the last failure rather than paying
      // for another full open and integrity check on this request.
      throw transientFailure;
    }

    try {
      // Passed through so the connection and `openedWritable` cannot disagree:
      // re-deriving writability inside open() would let the lease move between
      // the two reads.
      const opened = open(databasePath(), writable);
      openedWritable = writable;
      // The whole retry state is cleared on success, not just the cached
      // failure. Leaving the counter behind meant a *recovered* transient
      // failure still charged the next, unrelated one an inflated backoff (up
      // to the 30s ceiling immediately) and skipped the escalation, since that
      // test is `=== TRANSIENT_ESCALATE_AFTER` and the counter could already be
      // past it.
      transientFailure = undefined;
      lastReadOnlyFailureAt = 0;
      lastFailureWasDeterministic = false;
      consecutiveTransientFailures = 0;
      escalated = false;
      singleton = opened;
      return singleton;
    } catch (err) {
      // Recorded even on failure: leaving it at the previous value keeps the
      // mismatch check above true on every later call, which clears the cached
      // failure and re-opens on every request instead of failing fast.
      openedWritable = writable;
      const storeError =
        err instanceof VersionedDatabaseError
          ? (err as E)
          : new StoreError('open_failed', errorMessage(err), { cause: err });
      // Nothing a *read-only* open reports is deterministic: the writer may not
      // have created the file yet, or may be partway through migrating it, in
      // which case the schema legitimately does not match yet. Caching any of
      // those would leave the replica permanently unavailable even after the
      // writer finishes, because the cache is only cleared by a lease change.
      // Contention is transient whichever way the file was opened: the previous
      // holder may still have it open, so `busy_timeout`, the journal-mode
      // switch or `quick_check` can fail with BUSY/LOCKED on a *writable* open
      // too. Caching that would leave the new writer unavailable until the
      // lease moved again — one contended boot, permanent outage.
      //
      // Read from the `cause`, not the wrapper: `open()` throws a StoreError
      // carrying the SQLite error underneath, so reading `.code` off the
      // wrapper always yielded undefined and this check never fired.
      const code = sqliteCode(err);
      const contended =
        typeof code === 'string' &&
        (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
      // Corruption and an unmigratable schema are deterministic *for the
      // writer*, whose view is authoritative. On a read-only replica they may
      // also be a stale view of a file the writer has not finished with, so
      // there they are retried — just slowly. See DETERMINISTIC_RETRY_MS.
      const deterministic =
        storeError.reason === 'corrupt' ||
        storeError.reason === 'schema_mismatch';
      const transient = contended || !writable;
      if (transient) {
        transientFailure = storeError;
        lastReadOnlyFailureAt = Date.now();
        lastFailureWasDeterministic = deterministic;
        consecutiveTransientFailures += 1;
      } else {
        failure = storeError;
      }
      // Escalated once when contention stops looking transient. Contention is
      // genuinely retryable, so it is never cached — but an hour of it on the
      // lease holder is an operator's problem, and nothing else would ever say
      // so.
      // `>=` with a one-shot latch rather than `===`: an exact comparison is
      // one missed increment away from never firing, which for the one line
      // that tells an operator this has stopped being transient is the wrong
      // failure mode.
      if (
        consecutiveTransientFailures >= TRANSIENT_ESCALATE_AFTER &&
        !escalated
      ) {
        escalated = true;
        console.error(
          `${logPrefix} ${consecutiveTransientFailures} consecutive failures ` +
            `opening ${databasePath()}${writable ? '' : ' (read-only)'} — ` +
            `this is no ` +
            `longer a transient deploy overlap and needs attention: ` +
            `${storeError.message}`,
        );
      }
      console.error(
        `${logPrefix} Unavailable (${storeError.reason}): ${storeError.message}` +
          // Keyed off `!writable`, not `transient`: a contended *writable*
          // open is transient too, and calling that "read-only" misleads an
          // operator diagnosing a contended boot on the lease holder.
          (!writable
            ? deterministic
              ? ` — read-only; rechecking every ${Math.round(DETERMINISTIC_RETRY_MS / 1000)}s ` +
                `in case the writer is still preparing the file. If this ` +
                `persists, the file needs an operator.`
              : ' — read-only; will retry in case the writer is still preparing it'
            : transient
              ? ' — contended; will retry shortly'
              : ''),
      );
      throw storeError;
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
    try {
      singleton?.close();
    } catch {
      // Already closed.
    }
    singleton = undefined;
    failure = undefined;
    transientFailure = undefined;
    openedWritable = undefined;
    // The backoff and log-suppression state goes too. Leaving it behind meant a
    // reset store inherited the previous one's retry window — so the first
    // access after a reset could replay a failure that no longer applies — and
    // inherited `deferredReopenLogged`, so the next genuine deferral could be
    // suppressed and never reported at all.
    lastReadOnlyFailureAt = 0;
    lastFailureWasDeterministic = false;
    deferredReopenLogged = false;
    consecutiveTransientFailures = 0;
    escalated = false;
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
