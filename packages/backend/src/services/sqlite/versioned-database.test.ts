/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';

let tmpDir: string;

const MIGRATIONS = [
  `CREATE TABLE widgets (id TEXT PRIMARY KEY, payload TEXT NOT NULL);`,
];

/**
 * Modules in use by the running test, so `afterEach` can release the lease and
 * close handles even when an assertion throws — inline cleanup does not run on
 * failure, and an open handle makes `rmSync` fail and leaks into later tests.
 */
type DbModules = typeof import('./versioned-database.js') &
  typeof import('./write-lease.js');
let mod: DbModules | undefined;
/**
 * *Every* module instance a test loaded. `loadModules` used to overwrite a
 * single `mod`, so a test that loaded twice left the first instance's lease
 * held and its handles open — leaking into later tests in the same worker.
 */
const loaded: DbModules[] = [];
/** Stores created by a test, reset in `afterEach` so handles never outlive it. */
const stores: { reset: () => void }[] = [];
/**
 * Raw connections a test opened itself, closed in `afterEach`.
 *
 * Inline `close()` calls only run when every assertion before them passes, so a
 * failing expectation used to leave a handle — and on a WAL file, its locks and
 * `-shm` — alive past the test, which is what makes `rmSync` fail and leaks
 * into later tests in the same worker.
 */
const extraHandles: Database.Database[] = [];

/** Both modules read env at load, so import fresh per test. */
async function loadModules(): Promise<DbModules> {
  vi.resetModules();
  const sqlite = await import('./versioned-database.js');
  const lease = await import('./write-lease.js');
  mod = { ...sqlite, ...lease };
  loaded.push(mod);
  return mod;
}

async function makeStore() {
  const { createVersionedDatabase, VersionedDatabaseError, ...rest } =
    await loadModules();

  class TestError extends VersionedDatabaseError {}

  const store = createVersionedDatabase({
    fileName: 'widgets.db',
    migrations: MIGRATIONS,
    errorClass: TestError,
    logPrefix: '[Test]',
  });
  // Tracked so `afterEach` closes the singleton handle even when an assertion
  // throws before the test body's own reset.
  stores.push(store);
  return { store, ...rest };
}

/**
 * Build a database with enough pages to damage one, then overwrite the middle of
 * a b-tree page. The header is left intact so the file still *opens* — which is
 * exactly how the production failure presented: `permissions.db` opened fine and
 * only reported a malformed image when the damaged page was read.
 */
function corruptDatabaseFile(file: string): void {
  const db = new Database(file);
  db.pragma('journal_mode = DELETE');
  db.exec('CREATE TABLE widgets (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  db.pragma('user_version = 1');
  const insert = db.prepare('INSERT INTO widgets VALUES (?, ?)');
  for (let i = 0; i < 400; i++) insert.run(`w${i}`, 'x'.repeat(200));
  db.close();

  const pageSize = 4096;
  const fd = fs.openSync(file, 'r+');
  try {
    // Page 2 onward holds table and index data; page 1 keeps the valid header.
    const garbage = Buffer.alloc(pageSize * 3, 0xa5);
    fs.writeSync(fd, garbage, 0, garbage.length, pageSize);
  } finally {
    fs.closeSync(fd);
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'versioned-db-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
  // Cleared explicitly: the local-mode cases would otherwise read the ambient
  // environment and fail wherever MAT_DATA_SHARED=1 happens to be exported.
  vi.stubEnv('MAT_DATA_SHARED', '');
});

afterEach(() => {
  for (const handle of extraHandles.splice(0, extraHandles.length)) {
    try {
      handle.close();
    } catch {
      // Already closed by the test body.
    }
  }
  for (const store of stores.splice(0, stores.length)) {
    try {
      store.reset();
    } catch {
      // Already closed.
    }
  }
  for (const instance of loaded.splice(0, loaded.length)) {
    try {
      instance.stopWriteLease();
    } catch {
      // Already stopped.
    }
  }
  mod = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('journal mode follows the storage', () => {
  it('uses WAL on local storage', async () => {
    const { store } = await makeStore();
    const db = store.open(path.join(tmpDir, 'local.db'));
    extraHandles.push(db);

    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  // The fix for the incident: a file two instances can open must never be in WAL.
  it('uses a rollback journal on shared storage, never WAL', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease } = await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);

    const db = store.open(path.join(tmpDir, 'shared.db'));

    extraHandles.push(db);

    expect(db.pragma('journal_mode', { simple: true })).toBe('truncate');
    db.close();
  });

  // `PRAGMA journal_mode` does not raise when the switch cannot be applied — it
  // returns the mode still in force. Leaving a shared-storage handle in WAL is
  // precisely what corrupted permissions.db, so the open must fail instead.
  //
  // Reproduced the way it happens in production rather than by stubbing: SQLite
  // refuses to leave WAL while another connection has the database open, and
  // during a deploy overlap there is one.
  // `PRAGMA journal_mode` has two failure shapes and neither can be ignored: it
  // raises SQLITE_BUSY when the lock is unavailable, and otherwise *returns the
  // mode still in force* without raising at all. The second is why `open`
  // compares the returned value instead of assuming the switch took.
  it('refuses to open on shared storage if WAL cannot be switched off', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease } = await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);
    const dbPath = path.join(tmpDir, 'stuck-wal.db');

    // A second connection, left open, holding the file in WAL.
    // Tracked before any assertion runs, so `afterEach` closes it even if one
    // throws: left open, the WAL file and its locks outlive the test and make
    // `rmSync` fail or leak into later ones.
    const holder = new Database(dbPath);
    extraHandles.push(holder);
    expect(holder.pragma('journal_mode = WAL', { simple: true })).toBe('wal');
    // No tables of its own, and an open read transaction to hold the lock. A
    // stray table would fail the schema fingerprint, so the test could pass or
    // fail on the wrong check depending on the order `open` runs them in.
    holder.exec('BEGIN');
    holder.prepare('SELECT count(*) FROM sqlite_master').get();

    try {
      let thrown: unknown;
      try {
        store.open(dbPath);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      // The reason is checked on the cause: `open` wraps failures in its own
      // error type, and asserting only "it threw" would pass for any unrelated
      // open failure.
      const cause = (thrown as { cause?: unknown }).cause;
      // Either refusal is correct, and which one SQLite produces depends on
      // whether it can take the lock: it raises SQLITE_BUSY when the other
      // connection is active, and otherwise returns the unchanged mode, which
      // the explicit value check in `open` turns into the second message. What
      // must never happen is a *successful* open left in WAL.
      expect(String((cause as Error)?.message ?? '')).toMatch(
        /database is locked|journal_mode is 'wal'/i,
      );
      // And the file is still in WAL, i.e. nothing was half-applied.
      expect(holder.pragma('journal_mode', { simple: true })).toBe('wal');
    } finally {
      holder.close();
    }
  });

  // The refusal above must be classified *transient*, not cached. The usual
  // reason the switch will not apply is that another connection still holds the
  // file — the previous lease holder, or its WAL connection — which clears. A
  // non-transient classification is cached in `failure`, so one contended boot
  // left the new lease holder unavailable until the lease moved again: the
  // outage the contention handling exists to prevent.
  it('recovers once the contending connection goes away', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease } = await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);
    const dbPath = path.join(tmpDir, 'recovers.db');

    // Holds the file in WAL with an open read transaction, and creates no
    // tables of its own — the store runs its own migrations on this path, and a
    // stray table would fail the schema fingerprint instead of the journal-mode
    // check this test is about.
    const holder = new Database(dbPath);
    extraHandles.push(holder);
    holder.pragma('journal_mode = WAL');
    holder.exec('BEGIN');
    holder.prepare('SELECT count(*) FROM sqlite_master').get();
    expect(() => store.open(dbPath)).toThrow();

    // The contention goes away; the very next open must succeed rather than
    // replay a cached failure.
    holder.close();

    const db = store.open(dbPath);

    extraHandles.push(db);
    expect(db.pragma('journal_mode', { simple: true })).toBe('truncate');
    db.close();
  });
});

// A store method can reach `get()` again from inside a `db.transaction()`
// callback — directly, or via a nested store call — and what happens then
// depends on which way the lease moved.
describe('a lease change during an open transaction', () => {
  // Lost: this instance is no longer the writer, so the rest of the
  // transaction is refused. Throwing rather than closing the handle is what
  // makes that safe — `db.transaction()` rolls back when its callback throws,
  // so the write is abandoned atomically instead of half-applied.
  it('refuses the rest of the transaction and rolls it back', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease, releaseWriteLease } =
      await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const db = store.get();
      extraHandles.push(db);
      let reason: string | undefined;
      expect(() =>
        db.transaction(() => {
          db.prepare('INSERT INTO widgets (id, payload) VALUES (?, ?)').run(
            'a',
            '1',
          );
          // The lease goes mid-transaction, exactly as a handoff does it.
          releaseWriteLease();
          try {
            store.get();
          } catch (err) {
            reason = (err as { reason?: string }).reason;
            throw err;
          }
        })(),
      ).toThrow(/no longer writable/i);

      expect(reason).toBe('lease_lost');
      // Rolled back as a unit: the first insert is gone too.
      expect(tryAcquireWriteLease()).toBe(true);
      expect(store.get().prepare('SELECT id FROM widgets').all()).toEqual([]);
      // And said so once, not once per statement.
      expect(
        error.mock.calls.filter((c) =>
          String(c[0]).includes('Write lease lost during an open transaction'),
        ),
      ).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  // Gained: the read-only handle is still valid for the rest of the
  // transaction, so the reopen is deferred rather than refused.
  it('defers the reopen when the lease is acquired mid-transaction', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease, releaseWriteLease, stopWriteLease } =
      await makeStore();
    // Seeded by a writer, then released, so the store opens read-only.
    expect(tryAcquireWriteLease()).toBe(true);
    store.get().prepare('INSERT INTO widgets VALUES (?, ?)').run('a', 'seed');
    store.reset();
    releaseWriteLease();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const db = store.get();
      extraHandles.push(db);
      db.transaction(() => {
        expect(db.prepare('SELECT id FROM widgets').all()).toEqual([
          { id: 'a' },
        ]);
        expect(tryAcquireWriteLease()).toBe(true);
        // Same live handle, repeatedly, and one warning for all of them.
        expect(store.get()).toBe(db);
        expect(store.get()).toBe(db);
        expect(store.get()).toBe(db);
      })();

      expect(
        warn.mock.calls.filter((c) =>
          String(c[0]).includes(
            'Write lease acquired during an open transaction',
          ),
        ),
      ).toHaveLength(1);

      // Once the transaction is done, the next access does swap to read-write.
      const after = store.get();
      extraHandles.push(after);
      expect(after).not.toBe(db);
      expect(() =>
        after.prepare('INSERT INTO widgets VALUES (?, ?)').run('b', 'now'),
      ).not.toThrow();
    } finally {
      warn.mockRestore();
      stopWriteLease();
    }
  });
});

describe('integrity checking at open', () => {
  it('opens a healthy database', async () => {
    const { store } = await makeStore();
    const db = store.open(path.join(tmpDir, 'healthy.db'));
    extraHandles.push(db);

    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    db.close();
  });

  // Previously this file opened happily and logged a malformed-image stack trace
  // on every request for days. It should be refused at open, once, with a reason
  // that says what to do.
  it('refuses a corrupt database with reason "corrupt"', async () => {
    const { store } = await makeStore();
    const file = path.join(tmpDir, 'corrupt.db');
    corruptDatabaseFile(file);

    let reason: string | undefined;
    let message = '';
    try {
      store.open(file);
    } catch (err) {
      reason = (err as { reason?: string }).reason;
      message = (err as Error).message;
    }

    expect(reason).toBe('corrupt');
    expect(message).toMatch(/integrity check/i);
  });

  it('names the file in the failure, so the operator knows what to restore', async () => {
    const { store } = await makeStore();
    const file = path.join(tmpDir, 'corrupt.db');
    corruptDatabaseFile(file);

    expect(() => store.open(file)).toThrow(new RegExp('corrupt\\.db'));
  });
});

// A read-only replica sits between two failure modes. Rechecking a corrupt
// file every 5s runs a full quick_check and logs an error each time, for the
// life of the process. Caching it permanently strands the replica on a *false*
// positive — a schema the writer has not finished upgrading mid-deploy, or a
// torn read of a file another client is committing to, which NFS does not
// prevent. So it is retried on a long backoff instead of either.
describe('read-only failures whose reason is deterministic', () => {
  it('backs off instead of rechecking a corrupt file every few seconds', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store } = await makeStore();
    // `get()` works on the store's own path, which is what the replica reads.
    corruptDatabaseFile(path.join(tmpDir, 'widgets.db'));

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Read-only, because the lease is not held.
      expect(() => store.get()).toThrow(/integrity check/i);
      const afterFirst = error.mock.calls.length;
      expect(afterFirst).toBeGreaterThan(0);

      vi.useFakeTimers();
      try {
        // Past the ordinary 5s read-only backoff, a corrupt file must still be
        // replayed from cache rather than reopened and re-checked. This is the
        // discriminating assertion: *within* 5s even the old classification
        // replayed it, so a same-tick second call proves nothing.
        vi.setSystemTime(Date.now() + 10_000);
        expect(() => store.get()).toThrow(/integrity check/i);
        expect(error.mock.calls.length).toBe(afterFirst);

        // Past the long backoff it does try again — the replica must be able
        // to recover by itself once the writer's view settles.
        vi.setSystemTime(Date.now() + 61_000);
        expect(() => store.get()).toThrow(/integrity check/i);
        expect(error.mock.calls.length).toBeGreaterThan(afterFirst);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      error.mockRestore();
    }
  });
});

describe('write lease gates writing, not reading', () => {
  it('opens read-write when the lease is held', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store, tryAcquireWriteLease } = await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);

    const db = store.open(store.databasePath());

    extraHandles.push(db);
    expect(() =>
      db.prepare('INSERT INTO widgets VALUES (?, ?)').run('a', 'b'),
    ).not.toThrow();

    db.close();
  });

  it('opens read-only without the lease, so reads keep working', async () => {
    // Seeded in *shared* mode with the lease held, so the file is created with a
    // rollback journal. Seeding it in local mode would leave a WAL database for
    // the read-only open below — the exact combination this feature exists to
    // prevent, and not the path worth asserting on.
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store: writer, tryAcquireWriteLease } = await makeStore();
    expect(tryAcquireWriteLease()).toBe(true);
    const file = writer.databasePath();
    const seeded = writer.open(file);
    extraHandles.push(seeded);
    seeded.prepare('INSERT INTO widgets VALUES (?, ?)').run('a', 'seeded');
    seeded.close();
    // Held in a variable and closed in a finally: an open handle on the seeded
    // file can make afterEach's rmSync fail and leaks into later tests.
    const probe = new (await import('better-sqlite3')).default(file, {
      readonly: true,
    });
    try {
      expect(probe.pragma('journal_mode', { simple: true })).not.toBe('wal');
    } finally {
      probe.close();
    }
    mod?.stopWriteLease();

    const { store: reader } = await makeStore();
    const db = reader.open(file);
    extraHandles.push(db);

    // Reads must work: this is what keeps the replacement serving during a
    // deploy, and what stops the health check from deadlocking the rollout.
    expect(
      db.prepare('SELECT payload FROM widgets WHERE id = ?').get('a'),
    ).toEqual({ payload: 'seeded' });
    // Writes must not.
    expect(() =>
      db.prepare('INSERT INTO widgets VALUES (?, ?)').run('b', 'nope'),
    ).toThrow(/readonly/i);

    db.close();
  });

  it('reopens read-write when the lease is acquired later', async () => {
    // Seeded in shared mode for the same reason as above.
    vi.stubEnv('MAT_DATA_SHARED', '1');
    const { store: writer, tryAcquireWriteLease: seedLease } =
      await makeStore();
    expect(seedLease()).toBe(true);
    const file = writer.databasePath();
    writer.open(file).close();
    mod?.stopWriteLease();

    const { store, tryAcquireWriteLease } = await makeStore();

    // Without the lease the singleton is read-only...
    expect(() =>
      store.get().prepare('INSERT INTO widgets VALUES (?, ?)').run('a', 'b'),
    ).toThrow(/readonly/i);

    // ...and taking the lease makes the next caller a writer, with no explicit
    // invalidation anywhere: that is what makes the handoff self-healing.
    expect(tryAcquireWriteLease()).toBe(true);
    expect(() =>
      store.get().prepare('INSERT INTO widgets VALUES (?, ?)').run('a', 'b'),
    ).not.toThrow();
  });
});
