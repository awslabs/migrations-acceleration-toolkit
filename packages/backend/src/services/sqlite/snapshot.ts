/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'fs';
import { dirname, join } from 'path';
import Database from 'better-sqlite3';
import { matDataPath } from ':mat/common';
import { fileSafeIdentity, holdsWriteLease } from './write-lease.js';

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
/**
 * Refuse to snapshot a database larger than this. `VACUUM INTO` is synchronous,
 * so the alternative to refusing is blocking every request for as long as the
 * copy takes. The platform databases are a few MB; this is generous headroom.
 */
const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
/**
 * How far ahead of now a snapshot name may be dated and still count as real.
 *
 * Covers ordinary clock jitter between instances and the file being written at
 * this moment; anything beyond it is a skewed clock, and keeping such a file in
 * preference to a genuine recent backup is the wrong trade.
 */
const FUTURE_SKEW_MARGIN_MS = 5 * 60_000;
/**
 * Above this, a snapshot's synchronous cost is worth a line in the log.
 *
 * `MAX_SNAPSHOT_BYTES` bounds the input, not the duration — `VACUUM INTO` and
 * `quick_check` both run on the main thread, and how long they take depends on
 * the content. Measuring is the only honest way to know, and a deployment that
 * sees this regularly is the one that needs the verification moved off-thread.
 */
const SLOW_SNAPSHOT_MS = 1_000;

/**
 * Absolute paths of `.partial` files a copy is in progress on right now.
 *
 * Exact, unlike a name pattern: the identity is stable across restarts and pids
 * are reused, so matching on the suffix also shielded files a killed run left
 * behind.
 */
const inProgressPartials = new Set<string>();
/**
 * How long a `.partial` must be untouched before it counts as abandoned. Longer
 * than any plausible VACUUM, so a run in progress on another instance is never
 * swept out from under itself.
 */
const PARTIAL_ABANDONED_AFTER_MS = 60 * 60_000;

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

  // A snapshot for this instant already exists. Nothing to do, and overwriting
  // it would be the one thing this must never do.
  if (existsSync(target)) {
    throw new Error(`a snapshot already exists at ${target}`);
  }

  // `VACUUM INTO` is synchronous and holds the event loop for its whole
  // duration, so an unexpectedly large database would freeze the backend for an
  // unbounded time. Bounded by refusing rather than by blocking: the platform
  // databases are a few MB, so crossing this means something is wrong and
  // wants looking at, not silently stalling every request.
  const pageCount = Number(db.pragma('page_count', { simple: true }) ?? 0);
  const pageSize = Number(db.pragma('page_size', { simple: true }) ?? 0);
  let bytes = pageCount * pageSize;
  // The `-wal` file counts too, where there is one. On shared storage there
  // never is (that is the fix this module is part of), but on local storage WAL
  // content is real pages the copy has to read, and leaving it out meant the
  // figure could understate the work by the size of a whole checkpoint.
  try {
    bytes += statSync(`${db.name}-wal`).size;
  } catch {
    // No WAL file, which is the normal case here.
  }
  if (bytes > MAX_SNAPSHOT_BYTES) {
    throw new Error(
      `${label} is ${Math.round(bytes / 1e6)}MB, over the ` +
        `${Math.round(MAX_SNAPSHOT_BYTES / 1e6)}MB snapshot limit; skipped to ` +
        `avoid blocking the event loop for the length of a VACUUM`,
    );
  }

  // Written to a temp name and renamed only after it verifies.
  //
  // `VACUUM INTO` writes straight to the name it is given, so a crash or a kill
  // mid-write leaves a *truncated* file at the final name — which matches the
  // prune filter and carries the newest mtime, so pruning would treat the
  // wreckage as the newest good snapshot and evict a real one. Cleaning up on
  // the error path (as this used to do) cannot help: a killed process runs no
  // catch block. A partial can only ever occupy the temp name now.
  // Unique per writer. During a deploy overlap two instances can briefly both
  // pass the lease check, and with a deterministic name the second one's
  // unconditional `rmSync` deleted the first one's in-progress copy and then
  // wrote to the same path — so one run failed and the other could verify data
  // it had not written. The identity also keeps the outer catch from deleting a
  // file another instance is still verifying or linking.
  const startedAt = performance.now();
  const temp = `${target}.${fileSafeIdentity()}.${process.pid}.partial`;
  // Registered for the duration of the copy so the sweep can skip exactly the
  // files being written, rather than inferring it from the name. A container
  // restart often reuses the pid and the identity is stable, so a suffix match
  // also protected partials left behind by a *killed earlier run* — which then
  // accumulated on EFS at up to a database each, the thing the sweep exists to
  // prevent.
  inProgressPartials.add(temp);
  try {
    rmSync(temp, { force: true });
    // Not bindable: VACUUM INTO takes a literal. The path is built from a
    // code-owned label and a timestamp, never from user input.
    db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);

    // Verified before it is allowed to become the snapshot: a backup nobody has
    // checked is only a hope, and this is the one moment it is cheap to check.
    //
    // `quick_check`, not `integrity_check`, and for the same reason the live
    // open uses it: both read every page, but `integrity_check` adds an
    // index-vs-table cross-check that is typically slower than the VACUUM it
    // follows. Since both run synchronously on the main thread, the size guard
    // above could not honestly bound the stall while the heavier check was in
    // play. Page-level damage — `SQLITE_CORRUPT`, which is what this incident
    // was — is caught by either.
    const check = new Database(temp, { readonly: true });
    try {
      const result = check.pragma('quick_check', { simple: true });
      if (String(result) !== 'ok') {
        throw new Error(`snapshot failed its own integrity check: ${result}`);
      }
    } finally {
      check.close();
    }

    // Flushed to disk before it is allowed to take the snapshot's name.
    // `VACUUM INTO` is not documented to leave its output durable, and
    // `synchronous = NORMAL` on the source does not change that — so after a
    // power loss or an EFS client crash the "verified" file could come back
    // truncated or zero-filled while still being the newest snapshot pruning
    // keeps. That is the one failure mode a backup cannot have.
    //
    // Fatal, on reflection: publishing an unflushed copy is worse than not
    // publishing one. The new file would be counted as good by pruning, which
    // would then delete an older snapshot that *is* on disk — so a crash could
    // leave the newest copy truncated and the last verified one already gone.
    // Failing here keeps the previous snapshot, because pruning only runs after
    // a successful write.
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    const copyMs = Math.round(performance.now() - startedAt);
    if (copyMs > SLOW_SNAPSHOT_MS) {
      // Logged, because the size guard bounds the *input* and not the time: the
      // copy and the check both run synchronously on the main thread, so the
      // only honest way to know what they cost on real data is to measure it.
      // A deployment that sees this regularly wants the verification moved to a
      // worker thread, which is the recorded follow-up.
      console.warn(
        `[Snapshot] ${label} took ${copyMs}ms of synchronous work ` +
          `(${Math.round(bytes / 1e6)}MB); the event loop was blocked for ` +
          `that long`,
      );
    }

    // `link` then `unlink`, not `rename`: rename silently overwrites on POSIX,
    // so two instances that produced the same timestamped name could replace a
    // good snapshot. `link` fails with EEXIST instead, which is the no-clobber
    // guarantee this function promises — and it is atomic, unlike the
    // `existsSync` check above (that one is only an early, friendly error).
    //
    // Falls back to rename where hard links are unavailable. EFS supports them,
    // but a filesystem that does not would otherwise fail every snapshot
    // forever: a weaker no-clobber guarantee is much better than no backups.
    let renamed = false;
    try {
      linkSync(temp, target);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code === 'EEXIST') throw err;
      if (
        code !== 'EPERM' &&
        code !== 'ENOSYS' &&
        code !== 'EOPNOTSUPP' &&
        code !== 'EXDEV' &&
        code !== 'EMLINK'
      ) {
        throw err;
      }
      console.warn(
        `[Snapshot] Hard links unavailable here (${code}); installing ${label} ` +
          `with rename, whose no-clobber check cannot be atomic`,
      );
      // Re-checked immediately before the rename. `rename(2)` overwrites
      // silently on POSIX, so without this the fallback quietly replaced a
      // snapshot another instance had created since the early check — breaking
      // the one guarantee this function makes. The check is not atomic (Linux
      // has `renameat2(RENAME_NOREPLACE)`, which Node does not expose), so the
      // residual window is between this `existsSync` and the `rename`; that is
      // microseconds against the minutes between snapshots, and it only applies
      // on filesystems without hard-link support at all.
      if (existsSync(target)) {
        throw new Error(
          `refusing to overwrite an existing snapshot at ${target}`,
        );
      }
      renameSync(temp, target);
      // Falls through to the directory flush below rather than returning here:
      // the rename publishes a *name*, and on the filesystems that take this
      // path a crash could otherwise leave that name missing while the caller
      // reported the snapshot as published — so pruning would delete an older
      // snapshot that is on disk in favour of one that is not.
      renamed = true;
    }
    // The directory entry is flushed too. Flushing the file's *contents* does
    // not make its new name durable: after a crash the data can be on disk with
    // no entry pointing at it, which is the same missing snapshot by another
    // route. Non-fatal, because by this point the snapshot does exist.
    try {
      const dirFd = openSync(dirname(target), 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch (err) {
      console.warn(
        `[Snapshot] Published ${label} but could not flush the directory ` +
          `entry; the name may not survive a crash:`,
        err,
      );
    }

    // Only the link path has a temp file left to remove; rename moved it.
    //
    // Outside the try above, and non-fatal: by this point the snapshot exists
    // at `target`. A failing unlink used to be caught as a *link* failure —
    // EPERM took the rename fallback and logged a misleading "hard links
    // unavailable" warning (and POSIX rename between two links to the same
    // inode is a no-op, so the .partial stayed), and any other code was
    // rethrown, reporting a snapshot that had in fact succeeded as failed.
    try {
      if (!renamed) rmSync(temp, { force: true });
    } catch (err) {
      console.warn(
        `[Snapshot] Wrote ${label} but could not remove the temporary file ` +
          `${temp}; it will be swept on a later run:`,
        err,
      );
    }
  } catch (err) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Nothing more to do; the throw below is what matters.
    }
    throw err;
  } finally {
    // Deregistered on every path, success or failure, so a failed run cannot
    // shield its leftover partial from the sweep forever.
    inProgressPartials.delete(temp);
  }
  return target;
}

/** The `YYYY-MM-DDTHH-MM-SS-mmmZ` part of a snapshot file name. */
function timestampOf(name: string): string {
  return /(\d{4}-\d{2}-\d{2}T[\d-]+Z)/.exec(name)?.[1] ?? '';
}

/** Delete all but the newest `keep` snapshots for a label. Returns what went. */
export function pruneSnapshots(
  label: string,
  keep: number = DEFAULT_KEEP,
  dir: string = snapshotDir(),
  /**
   * Never deleted, whatever the ordering says. Pruning keeps the newest
   * `keep` *by name*, so a snapshot written with an older timestamp than the
   * ones already there — a restored instance, a skewed clock — would otherwise
   * be deleted the instant it was created, and the caller would be handed a
   * path that no longer exists.
   */
  protect?: string,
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
  // Ordered by the UTC timestamp in the *name*, not by mtime. The name already
  // carries the creation instant, so mtime adds a failure mode without adding
  // information: restoring the backups directory, or copying it with an rsync
  // that does not preserve times, resets every mtime and would make pruning
  // delete the newest snapshots and keep the oldest. ISO-8601 with fixed width
  // sorts lexicographically, so plain string order is chronological.
  // Future-dated snapshots are prune candidates *first*, whatever the ordering
  // says. A clock-skewed instance can write a name hours or days ahead, and
  // name order would then let those occupy every retention slot and evict the
  // real recent backups one by one. A small margin keeps ordinary clock jitter
  // (and the snapshot being written right now) out of it.
  const horizon = new Date(Date.now() + FUTURE_SKEW_MARGIN_MS)
    .toISOString()
    .replace(/[:.]/g, '-');
  const matching = names.filter((n) => mineRe.test(n));
  const future: string[] = [];
  const present: string[] = [];
  for (const name of matching) {
    (timestampOf(name) > horizon ? future : present).push(name);
  }
  const byNameDescending = (a: string, b: string) =>
    a < b ? 1 : a > b ? -1 : 0;
  const mine = [
    ...present.sort(byNameDescending),
    ...future.sort(byNameDescending),
  ].map((n) => join(dir, n));
  if (future.length > 0) {
    console.warn(
      `[Snapshot] ${future.length} ${label} snapshot(s) are dated in the ` +
        `future, which means a skewed clock somewhere; they are pruned before ` +
        `the real ones so they cannot evict recent backups`,
    );
  }

  // Clamped to at least one, and validated: `keep: 0` would select every
  // snapshot for deletion including the one just written, and a NaN from a
  // config or env parse makes `Math.max` return NaN, which `slice` treats as 0
  // — the same outcome. Pruning must never be able to leave zero copies.
  const safeKeep = Number.isFinite(keep) ? Math.max(Math.floor(keep), 1) : 1;
  const doomed = mine.slice(safeKeep).filter((p) => p !== protect);

  // Stale `.partial` files from a killed run are swept too. They do not match
  // the snapshot filter (deliberately — a partial must never be mistaken for a
  // snapshot), each carries its own timestamp so a later run's temp name never
  // collides with it, and each can be as large as the database. Left alone they
  // simply accumulate on EFS.
  // Anchored on the timestamp like the snapshot filter, so `permissions` cannot
  // sweep `permissions-audit`'s temp files — and only swept once old enough to
  // be abandoned. During the deploy overlap another instance may be mid-VACUUM,
  // and deleting its temp file would fail its integrity check or rename and
  // waste the run.
  // Matches the per-writer suffix as well as the bare form, so partials left
  // by *any* instance (including ones with a different identity) are swept.
  // Still anchored on the timestamp rather than the label alone, so
  // `permissions` cannot sweep `permissions-audit`'s temp files.
  const partialRe = new RegExp(
    `^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z\\.db(?:\\..+)?\\.partial$`,
  );
  const abandonedBefore = Date.now() - PARTIAL_ABANDONED_AFTER_MS;
  // A copy this process is *actively writing* is never swept, whatever its
  // mtime says: `VACUUM INTO` and `quick_check` do not necessarily touch the
  // file as they work, so a run slow enough to exceed the abandonment window
  // could have its own in-progress copy deleted underneath it. Tracked by path
  // rather than matched by name, so a partial from an earlier (killed) run is
  // still swept even when the pid has been reused.
  for (const name of names.filter(
    (n) => partialRe.test(n) && !inProgressPartials.has(join(dir, n)),
  )) {
    const partial = join(dir, name);
    try {
      if (statSync(partial).mtimeMs > abandonedBefore) continue;
      rmSync(partial, { force: true });
    } catch {
      // Vanished, or retried on the next run.
    }
  }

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
    //
    // Skipped entirely if the lease moved while the copy ran: pruning counts
    // every instance's files, so a former holder deleting by retention could
    // evict snapshots the *new* holder had just written.
    try {
      if (!holdsWriteLease()) {
        // Inside the guard, not above it: a throwing lease check escaped
        // `snapshotOnce` entirely and the remaining targets in the run were
        // never snapshotted — breaking the one promise this function makes.
        console.warn(
          `[Snapshot] Wrote ${label} but no longer hold the write lease; ` +
            `leaving pruning to the current holder`,
        );
        return { label, path };
      }
      pruneSnapshots(label, keep, dir, path);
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
  /** Returns whether at least one snapshot was written. */
  const tick = (): boolean => {
    try {
      if (!holdsWriteLease()) return false;
      const results = snapshotOnce(targets, keep);
      // Escalated when nothing at all got written: a per-target error is
      // already logged, but a run where *every* target failed is the state that
      // silently leaves the deployment with no backups, so it gets its own line
      // for the metric filters to match on.
      if (results.length > 0 && results.every((r) => r.error)) {
        console.error(
          '[Snapshot] Every snapshot in this run failed: ' +
            results.map((r) => `${r.label}: ${r.error}`).join('; '),
        );
        return false;
      }
      return results.some((r) => r.path);
    } catch (err) {
      console.error('[Snapshot] Scheduled snapshot failed:', err);
      return false;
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
  // Declared before the primer that reassigns it, so the ordering is readable
  // rather than relying on the callback firing after the declaration.
  let timer = setInterval(tick, intervalMs);
  timer.unref?.();
  // Checked by the primer before it reinstalls the interval: `stop()` can be
  // called while the primer is inside `tick()`, and without this the primer
  // would install a fresh interval *after* `stop()` cleared the old one,
  // leaving an orphaned timer running against a closed database.
  let stopped = false;
  /** Consecutive primer attempts, which widen its retry delay. */
  let primerAttempts = 0;

  let primer = setTimeout(function attempt() {
    // Wrapped like `tick`: this also runs in a timer callback, so a throwing
    // lease check would be an uncaught exception — and it would stop the retry
    // chain, so no first snapshot would ever be taken.
    try {
      // Retried, not counted as done, when the run produced nothing. The
      // primer exists to close the gap between boot and the first interval, and
      // treating a wholly failed run as success put that first snapshot a full
      // interval away again — the very outcome it was added to prevent.
      if (holdsWriteLease() && tick()) {
        if (stopped) return;
        // The interval is restarted from here, so the first scheduled snapshot
        // is a full interval after the primer's rather than whatever remained
        // of the original one — otherwise two land close together and burn a
        // retention slot on near-duplicates.
        clearInterval(timer);
        timer = setInterval(tick, intervalMs);
        timer.unref?.();
        return;
      }
    } catch (err) {
      console.error('[Snapshot] Lease check failed; will retry:', err);
    }
    if (stopped) return;
    // Backed off, and capped. Each attempt runs a synchronous `VACUUM INTO`
    // plus a whole-file `quick_check` on the main thread, so repeating that
    // every two minutes for a *persistent* failure — a snapshot that keeps
    // failing its own integrity check, a full disk — would block the event loop
    // indefinitely for work that is not going to succeed. Doubling up to the
    // schedule's own interval means a stuck primer costs no more than the
    // regular cadence, and the interval timer is still running either way.
    primerAttempts += 1;
    const delay = Math.min(
      firstRunDelay * 2 ** Math.max(primerAttempts - 1, 0),
      intervalMs,
    );
    primer = setTimeout(attempt, delay);
    primer.unref?.();
  }, firstRunDelay);
  primer.unref?.();

  // Both timers, because the one-shot primer would otherwise still fire after
  // shutdown (or after a test's teardown) against a closed database.
  return {
    stop: () => {
      stopped = true;
      clearTimeout(primer);
      clearInterval(timer);
    },
  };
}

export const SNAPSHOT_TUNING = {
  MAX_SNAPSHOT_BYTES,
  PARTIAL_ABANDONED_AFTER_MS,
  DEFAULT_KEEP,
  DEFAULT_INTERVAL_MS,
  FIRST_RUN_DELAY_MS,
};
