/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { mkdirSync, readdirSync, rmSync, statSync } from 'fs';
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
  // Not bindable: VACUUM INTO takes a literal. The path is built from a
  // code-owned label and a timestamp, never from user input.
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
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

  const mine = names
    .filter((n) => n.startsWith(`${label}-`) && n.endsWith('.db'))
    .map((n) => join(dir, n))
    // By mtime rather than by name: a clock change would reorder names, and
    // deleting the wrong file here loses the only good copy.
    .map((p) => ({ path: p, at: statSync(p).mtimeMs }))
    .sort((a, b) => b.at - a.at);

  const doomed = mine.slice(Math.max(keep, 0)).map((f) => f.path);
  for (const path of doomed) {
    try {
      rmSync(path, { force: true });
    } catch {
      // A snapshot we failed to delete is harmless; it is retried next run.
    }
  }
  return doomed;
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
): { label: string; path?: string; error?: string }[] {
  return targets.map(({ label, database }) => {
    try {
      const path = writeSnapshot(database(), label, at);
      pruneSnapshots(label, keep);
      return { label, path };
    } catch (err) {
      // Worth a line each time: a backup that is quietly not happening is the
      // thing that turned this incident into a hand-rebuild.
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[Snapshot] Could not snapshot ${label}: ${error}`);
      return { label, error };
    }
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
  options: { intervalMs?: number; keep?: number } = {},
): NodeJS.Timeout {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const keep = options.keep ?? DEFAULT_KEEP;

  const timer = setInterval(() => {
    if (!holdsWriteLease()) return;
    snapshotOnce(targets, keep);
  }, intervalMs);
  timer.unref?.();
  return timer;
}

export const SNAPSHOT_TUNING = { DEFAULT_KEEP, DEFAULT_INTERVAL_MS };
