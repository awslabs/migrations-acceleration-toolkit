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

async function loadModule() {
  vi.resetModules();
  return import('./snapshot.js');
}

/** A small populated database, in rollback-journal mode as shared storage uses. */
function seededDatabase(): Database.Database {
  const db = new Database(path.join(tmpDir, 'source.db'));
  db.pragma('journal_mode = TRUNCATE');
  db.exec('CREATE TABLE users (user_id TEXT PRIMARY KEY, email TEXT)');
  const insert = db.prepare('INSERT INTO users VALUES (?, ?)');
  for (let i = 0; i < 25; i++) insert.run(`u${i}`, `u${i}@example.com`);
  return db;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
});

afterEach(() => {
  // restoreAllMocks as well as unstubAllEnvs: `vi.resetModules()` does not undo
  // spies, so a `console.error` spy set in one test would stay mocked for every
  // later test in the worker and hide real errors.
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('writeSnapshot', () => {
  it('produces a readable database with the same rows', async () => {
    const { writeSnapshot } = await loadModule();
    const db = seededDatabase();

    const target = writeSnapshot(db, 'permissions');
    db.close();

    const restored = new Database(target, { readonly: true });
    expect(restored.prepare('SELECT count(*) c FROM users').get()).toEqual({
      c: 25,
    });
    restored.close();
  });

  // The whole point over a file copy: the snapshot is internally consistent.
  it('produces a snapshot that passes its own integrity check', async () => {
    const { writeSnapshot } = await loadModule();
    const db = seededDatabase();

    const target = writeSnapshot(db, 'permissions');
    db.close();

    const restored = new Database(target, { readonly: true });
    expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
    restored.close();
  });

  it('creates the snapshot directory if it is missing', async () => {
    const { writeSnapshot, snapshotDir } = await loadModule();
    const db = seededDatabase();

    writeSnapshot(db, 'permissions');
    db.close();

    expect(fs.existsSync(snapshotDir())).toBe(true);
  });

  // VACUUM INTO writes straight to the name it is given, so a crash mid-write
  // would leave a truncated file at the final name — which matches the prune
  // filter and carries the newest mtime, so pruning would treat the wreckage as
  // the newest good snapshot. Only the temp name may ever hold a partial.
  it('leaves nothing but the finished snapshot behind', async () => {
    const { writeSnapshot, snapshotDir } = await loadModule();
    const db = seededDatabase();

    const target = writeSnapshot(db, 'permissions');
    db.close();

    const names = fs.readdirSync(snapshotDir());
    expect(names).toEqual([path.basename(target)]);
    expect(names.some((n) => n.endsWith('.partial'))).toBe(false);
  });

  it('refuses a database too large to copy without blocking', async () => {
    const { writeSnapshot, SNAPSHOT_TUNING } = await loadModule();
    const db = seededDatabase();

    // Pretend the database is enormous. `VACUUM INTO` is synchronous, so the
    // alternative to refusing is stalling every request for the whole copy.
    vi.spyOn(db, 'pragma').mockImplementation(((q: string) =>
      q.startsWith('page_count')
        ? SNAPSHOT_TUNING.MAX_SNAPSHOT_BYTES
        : 2) as never);

    expect(() => writeSnapshot(db, 'permissions')).toThrow(/snapshot limit/);
    db.close();
  });

  it('never overwrites an existing snapshot', async () => {
    const { writeSnapshot } = await loadModule();
    const db = seededDatabase();
    const at = new Date('2026-11-19T01:00:00Z');

    writeSnapshot(db, 'permissions', at);

    // Same label and same instant resolves to the same name, and VACUUM INTO
    // refuses rather than destroying a good copy.
    expect(() => writeSnapshot(db, 'permissions', at)).toThrow();
    db.close();
  });

  it('keeps each database separate', async () => {
    const { writeSnapshot, snapshotDir } = await loadModule();
    const db = seededDatabase();

    writeSnapshot(db, 'permissions');
    writeSnapshot(db, 'resource-registry');
    db.close();

    const names = fs.readdirSync(snapshotDir());
    expect(names.filter((n) => n.startsWith('permissions-'))).toHaveLength(1);
    expect(
      names.filter((n) => n.startsWith('resource-registry-')),
    ).toHaveLength(1);
  });
});

describe('pruneSnapshots', () => {
  /**
   * `count` snapshots for `label`, oldest first by mtime, named exactly as
   * `writeSnapshot` names them — the prune filter is anchored on that shape, so
   * a helper that invented its own names would not exercise it.
   */
  function makeSnapshots(dir: string, label: string, count: number): string[] {
    fs.mkdirSync(dir, { recursive: true });
    const paths: string[] = [];
    for (let i = 0; i < count; i++) {
      const when = new Date(Date.UTC(2026, 0, 1) + i * 60_000);
      const stamp = when.toISOString().replace(/[:.]/g, '-');
      const p = path.join(dir, `${label}-${stamp}.db`);
      fs.writeFileSync(p, 'x');
      // Distinct, increasing mtimes so "newest" is unambiguous.
      fs.utimesSync(p, when, when);
      paths.push(p);
    }
    return paths;
  }

  it('keeps the newest and deletes the rest', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    const paths = makeSnapshots(snapshotDir(), 'permissions', 5);

    const removed = pruneSnapshots('permissions', 2);

    expect(removed).toHaveLength(3);
    // The two newest survive.
    expect(fs.existsSync(paths[4])).toBe(true);
    expect(fs.existsSync(paths[3])).toBe(true);
    expect(fs.existsSync(paths[0])).toBe(false);
  });

  it('does nothing when there are fewer than the retention count', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    makeSnapshots(snapshotDir(), 'permissions', 2);

    expect(pruneSnapshots('permissions', 7)).toEqual([]);
  });

  // Pruning one database must never reach into another's copies.
  it('only touches snapshots of its own label', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    makeSnapshots(snapshotDir(), 'permissions', 5);
    const others = makeSnapshots(snapshotDir(), 'resource-registry', 5);

    pruneSnapshots('permissions', 1);

    for (const p of others) expect(fs.existsSync(p)).toBe(true);
  });

  it('tolerates a missing snapshot directory', async () => {
    const { pruneSnapshots } = await loadModule();
    expect(pruneSnapshots('permissions', 3)).toEqual([]);
  });

  // A bare `${label}-` prefix match makes `permissions` also match
  // `permissions-audit-…`, so pruning one label would delete another label's
  // snapshots — possibly the only good copy of a different database.
  it('does not treat a label that shares its prefix as its own', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    makeSnapshots(snapshotDir(), 'permissions', 2);
    const audit = makeSnapshots(snapshotDir(), 'permissions-audit', 5);

    const removed = pruneSnapshots('permissions', 1);

    // Only `permissions` own snapshots are candidates, so exactly one goes.
    expect(removed).toHaveLength(1);
    for (const p of audit) expect(fs.existsSync(p)).toBe(true);
  });

  // An entry that disappears between readdir and stat must not stop pruning:
  // an unguarded stat there halts it permanently and snapshots grow unbounded.
  // A clock-skewed instance can write a snapshot dated hours ahead. Ordered by
  // name alone, those would occupy every retention slot and evict the genuine
  // recent backups one by one — pruning would never leave zero copies, but the
  // copies it left would be the bogus ones.
  it('prunes future-dated snapshots before real ones', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    const real = makeSnapshots(snapshotDir(), 'permissions', 3);
    const ahead = path.join(
      snapshotDir(),
      `permissions-${new Date(Date.now() + 86_400_000)
        .toISOString()
        .replace(/[:.]/g, '-')}.db`,
    );
    fs.writeFileSync(ahead, 'bogus');

    pruneSnapshots('permissions', 2);

    // The future-dated one goes first, so both surviving copies are real.
    expect(fs.existsSync(ahead)).toBe(false);
    expect(fs.existsSync(real[2])).toBe(true);
    expect(fs.existsSync(real[1])).toBe(true);
  });

  // Pruning orders by the timestamp in the *name*, so it must not care what
  // the mtimes say. Restoring the backups directory, or copying it with an
  // rsync that does not preserve times, rewrites every mtime — and the old
  // mtime-ordered implementation then kept the oldest snapshots and deleted
  // the newest. Here the mtimes are deliberately inverted against the names.
  it('keeps the newest by name even when mtimes are inverted', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    const paths = makeSnapshots(snapshotDir(), 'permissions', 4);
    paths.forEach((p, i) => {
      const t = new Date(Date.UTC(2020, 0, 1 + (paths.length - i)));
      fs.utimesSync(p, t, t);
    });

    pruneSnapshots('permissions', 1);

    // paths[3] is the newest name; it survives despite having the oldest mtime.
    expect(fs.existsSync(paths[3])).toBe(true);
    expect(paths.slice(0, 3).some((p) => fs.existsSync(p))).toBe(false);
  });

  // A dangling symlink matches the name filter and cannot be stat-ed. Pruning
  // no longer stats at all, so this must simply work — the point of the test is
  // that an unreadable entry cannot wedge pruning and let snapshots grow
  // without bound.
  it('prunes around an entry that cannot be stat-ed', async () => {
    const { pruneSnapshots, snapshotDir } = await loadModule();
    const paths = makeSnapshots(snapshotDir(), 'permissions', 4);
    const dangling = path.join(
      snapshotDir(),
      'permissions-2019-01-02T00-00-00-000Z.db',
    );
    fs.symlinkSync(path.join(snapshotDir(), 'gone.db'), dangling);

    expect(() => pruneSnapshots('permissions', 1)).not.toThrow();
    expect(fs.existsSync(paths[3])).toBe(true);
    // Checked with readdir, not existsSync: existsSync follows symlinks, so it
    // reports false for a *dangling* link whether or not pruning unlinked it —
    // the assertion would pass even if the entry had been skipped.
    expect(fs.readdirSync(snapshotDir())).not.toContain(
      path.basename(dangling),
    );
  });
});

describe('snapshotOnce', () => {
  // The no-clobber promise is made by link(2), not by the existsSync probe, so
  // it holds even when the file appears between the probe and the write.
  it('refuses to overwrite an existing snapshot of the same name', async () => {
    const { snapshotOnce, snapshotDir } = await loadModule();
    const db = seededDatabase();
    // Frozen, so the second call derives the same timestamped name as the
    // first — which is the collision this test is about.
    // Restored in `finally`, not inline at the end: a failing assertion in
    // between would otherwise leak fake timers into every later test in this
    // worker and fail them for unrelated reasons.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-04T05:06:07.008Z'));
    try {
      const first = snapshotOnce([
        { label: 'permissions', database: () => db },
      ]);
      expect(first[0].error).toBeUndefined();
      const target = first[0].path!;
      const before = fs.statSync(target).mtimeMs;

      // Re-running with the clock held still targets the same name.
      const second = snapshotOnce([
        { label: 'permissions', database: () => db },
      ]);
      expect(second[0].error).toBeDefined();
      expect(fs.statSync(target).mtimeMs).toBe(before);
      // No .partial left behind by the refused attempt.
      expect(
        fs.readdirSync(snapshotDir()).filter((n) => n.endsWith('.partial')),
      ).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it('snapshots every target', async () => {
    const { snapshotOnce } = await loadModule();
    const db = seededDatabase();

    const results = snapshotOnce([
      { label: 'permissions', database: () => db },
      { label: 'resource-registry', database: () => db },
    ]);

    expect(results.map((r) => r.label)).toEqual([
      'permissions',
      'resource-registry',
    ]);
    expect(results.every((r) => r.path && !r.error)).toBe(true);
    db.close();
  });

  // An unavailable store is exactly the situation in which the *other*
  // database's backup matters most.
  it('keeps going when one database is unavailable', async () => {
    const { snapshotOnce } = await loadModule();
    const db = seededDatabase();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const results = snapshotOnce([
      {
        label: 'permissions',
        database: () => {
          throw new Error('permission store unavailable');
        },
      },
      { label: 'resource-registry', database: () => db },
    ]);

    expect(results[0].error).toMatch(/unavailable/);
    expect(results[1].path).toBeTruthy();
    db.close();
  });
});
