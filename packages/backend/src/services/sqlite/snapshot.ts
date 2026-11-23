/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import type Database from 'better-sqlite3';
import { matDataPath } from ':mat/common';
import { holdsWriteLease } from './write-lease.js';

/**
 * Periodic consistent snapshots of the platform databases.
 *
 * When `permissions.db` was corrupted there was nothing to restore from, so the
 * damaged table had to be rebuilt by hand. Two things fix that, and they are
 * different things:
 *
 * - **EFS automatic backups** (now enabled) protect the file system.
 * - **These snapshots** protect against *logical* corruption, which is what
 *   actually happened. A file-level backup of a live SQLite database can copy a
 *   torn mixture of the file and its journal; `VACUUM INTO` asks SQLite to write
 *   a brand-new, internally consistent database instead. It is also the one
 *   backup that is *verifiably* good — a snapshot that could not be written
 *   consistently fails loudly here rather than silently years later.
 *
 * Snapshots are written next to the data on EFS, which the automatic backups
 * then cover. That is deliberate: the corruption being guarded against was at
 * the SQLite level, not the file-system level, so a same-volume snapshot is
 * exactly what would have saved this incident. Shipping them off to S3 as well
 * would need a bucket, IAM and an SDK client this workspace does not carry, and
 * is a reasonable follow-up rather than a prerequisite.
 */

const SNAPSHOT_DIR = 'backups';
const DEFAULT_KEEP = 7;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60_000;
/** How soon after start the first snapshot is taken. */
const FIRST_RUN_DELAY_MS = 2 * 60_000;

export function snapshotDir(): string {
  return matDataPath(SNAPSHOT_DIR);
}

/** `permissions-2026-11-19T01-23-45-678Z.db` — sorts chronologically by name. */
function snapshotName(label: string, at: Date): string {
  return `${label}-${at.toISOString().replace(/[:.]/g, '-')}.db`;
}

/**
 * Write one consistent snapshot and return its path.
 *
 * `VACUUM INTO` refuses to overwrite, so the timestamped name is also the
 * guard against clobbering an existing good snapshot.
 */
export function writeSnapshot(
  db: Database.Database,
  label: string,
  at: Date = new Date(),
  dir: string = snapshotDir(),
): string {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, snapshotName(label, at));
  // Whether the target was already there decides whether the cleanup below may
  // touch it: VACUUM INTO also refuses an existing file, and deleting it then
  // would destroy a good snapshot to "clean up" after a write that never
  // happened.
  const preexisting = existsSync(target);
  try {
    // Not bindable: VACUUM INTO takes a literal. The path is built from a
    // code-owned label and a timestamp, never from user input.
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } catch (err) {
    // A failure partway — a full disk is the usual one — leaves a truncated
    // file behind. Pruning would count it as the newest snapshot by mtime and
    // evict a good older one, so the wreckage goes now. Only ours, though.
    if (!preexisting) {
      try {
        rmSync(target, { force: true });
      } catch {
        // Nothing more to do; the throw below is what matters.
      }
    }
    throw err;
  }
  return target;
}

/** Delete all but the newest `keep` snapshots for a label. Returns what went. */
export function pruneSnapshots(
  label: string,
  keep: number = DEFAULT_KEEP,
  dir: string = snapshotDir(),
): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }

  // Anchored on the timestamp this module writes, not just the `label-` prefix:
  // a bare prefix match makes `permissions` also match `permissions-audit-…`,
  // so pruning one label would count and delete another label's snapshots —
  // potentially the only good copy of a different database.
  const mineRe = new RegExp(
    `^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z\\.db$`,
  );
  const mine = names
    .filter((n) => mineRe.test(n))
    .map((n) => join(dir, n))
    // By mtime rather than by name: a clock change would reorder names, and
    // deleting the wrong file here loses the only good copy.
    .flatMap((p) => {
      try {
        return [{ path: p, at: statSync(p).mtimeMs }];
      } catch {
        // Vanished between readdir and stat, or unreadable. Skipping it beats
        // throwing: an unguarded stat here stops pruning permanently, and
        // snapshots then grow without bound.
        return [];
      }
    })
    .sort((a, b) => b.at - a.at);

  // Clamped to at least one, and validated: `keep: 0` would select every
  // snapshot for deletion including the one just written, and a NaN from a
  // config or env parse makes `Math.max` return NaN, which `slice` treats as 0
  // — the same outcome. Pruning must never be able to leave zero copies.
  const safeKeep = Number.isFinite(keep) ? Math.max(Math.floor(keep), 1) : 1;
  const doomed = mine.slice(safeKeep).map((f) => f.path);
  for (const path of doomed) {
    try {
      rmSync(path, { force: true });
    } catch {
      // A snapshot we failed to delete is harmless; it is retried next run.
    }
  }
  return doomed;
}

/** Handle for a running schedule. `stop()` cancels every timer it started. */
export interface SnapshotSchedule {
  stop(): void;
}

export interface SnapshotTarget {
  /** File-name stem, e.g. `permissions`. */
  label: string;
  /** Resolved lazily: an unavailable store must not stop the others. */
  database: () => Database.Database;
}

/** Snapshot every target once, keeping going if one of them fails. */
export function snapshotOnce(
  targets: readonly SnapshotTarget[],
  keep: number = DEFAULT_KEEP,
  at: Date = new Date(),
  dir: string = snapshotDir(),
): { label: string; path?: string; error?: string }[] {
  return targets.map(({ label, database }) => {
    let path: string;
    try {
      path = writeSnapshot(database(), label, at, dir);
    } catch (err) {
      // Worth a line each time: a backup that is quietly not happening is the
      // thing that turned this incident into a hand-rebuild.
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[Snapshot] Could not snapshot ${label}: ${error}`);
      return { label, error };
    }
    // Pruning is housekeeping, reported separately: the snapshot above
    // succeeded, and telling the caller the backup failed because a *delete*
    // failed would be a lie in the dangerous direction.
    try {
      pruneSnapshots(label, keep, dir);
    } catch (err) {
      console.error(
        `[Snapshot] Wrote ${label} but could not prune older snapshots: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return { label, path };
  });
}

/**
 * Snapshot on a schedule, on the instance holding the write lease.
 *
 * Gated on the lease so that during a deploy the two instances do not both
 * write snapshots of the same database — and so the snapshot comes from the
 * instance whose view of the data is authoritative.
 */
export function startSnapshotSchedule(
  targets: readonly SnapshotTarget[],
  options: {
    intervalMs?: number;
    keep?: number;
    /** Test seam; defaults to {@link FIRST_RUN_DELAY_MS}. */
    firstRunDelayMs?: number;
  } = {},
): SnapshotSchedule {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const keep = options.keep ?? DEFAULT_KEEP;

  // Wrapped: an exception raised inside a timer callback is an *uncaught*
  // exception, which the crash guard turns into a process exit. A backup job
  // must never be able to take the backend down.
  const tick = () => {
    try {
      if (!holdsWriteLease()) return;
      snapshotOnce(targets, keep);
    } catch (err) {
      console.error('[Snapshot] Scheduled snapshot failed:', err);
    }
  };

  // Once shortly after start, not only after a full interval: instances are
  // redeployed far more often than every six hours, so waiting for the first
  // interval meant many instances never took a snapshot at all. Delayed rather
  // than immediate so it lands after boot has settled.
  //
  // Retried rather than fired once, because during a deploy the replacement
  // often does not hold the lease yet at the two-minute mark — and a single
  // skipped primer would put the first snapshot a full interval away again,
  // which is the gap this exists to close.
  const firstRunDelay = options.firstRunDelayMs ?? FIRST_RUN_DELAY_MS;
  let primer = setTimeout(function attempt() {
    if (holdsWriteLease()) {
      tick();
      return;
    }
    primer = setTimeout(attempt, firstRunDelay);
    primer.unref?.();
  }, firstRunDelay);
  primer.unref?.();

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  // Both timers, because the one-shot primer would otherwise still fire after
  // shutdown (or after a test's teardown) against a closed database.
  return {
    stop: () => {
      clearTimeout(primer);
      clearInterval(timer);
    },
  };
}

export const SNAPSHOT_TUNING = {
  DEFAULT_KEEP,
  DEFAULT_INTERVAL_MS,
  FIRST_RUN_DELAY_MS,
};
