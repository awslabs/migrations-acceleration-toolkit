/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { readFileSync, realpathSync } from 'fs';
import { resolve } from 'path';
import { MAT_DATA_DIR } from ':mat/common';
import type { DataDirMode } from '../../schema/sqlite.js';

/**
 * Whether `$MAT_DATA_DIR` is a disk only this instance can see, or a network
 * file system two instances can mount at once — and what that means for SQLite.
 *
 * This exists because of a real incident. Both platform databases were opened
 * with `journal_mode = WAL` regardless of where the file lived, and in EFS mode
 * the platform deliberately runs a replacement instance alongside the outgoing
 * one. WAL keeps its index in a `-shm` file that every connection must see
 * through a *coherent* `mmap`; NFS does not provide coherence between clients,
 * so two instances each believed they owned the WAL index and corrupted the
 * permission database's `users` b-tree beyond repair.
 *
 * Byte-range locking (`fcntl`), by contrast, *is* mediated by the NFS server and
 * works correctly on EFS — verified across two instances. So on shared storage
 * we drop to a rollback journal, where concurrent access degrades to lock
 * contention (`SQLITE_BUSY`: loud and retryable) instead of silent corruption,
 * and add a cross-instance write lease on top so that it does not even contend.
 */

/**
 * Set to `1` by the infrastructure when `/data` is a shared file system
 * (`dataStorage: 'efs'`). Explicit rather than sniffed: the infrastructure
 * already knows which mode it deployed, and a wrong guess here is the
 * difference between a loud error and a corrupt database.
 */
const SHARED_ENV = 'MAT_DATA_SHARED';

/**
 * Spellings accepted besides `1`. The infrastructure sets `1`, but a hand-set
 * `true` used to select *local* mode on a shared file system — WAL with no busy
 * timeout, which is the corruption this file exists to prevent. Accepting the
 * obvious synonyms — including `efs`, the infrastructure's own name for
 * this mode — removes the foot-gun rather than only logging it.
 */
const SHARED_VALUES = new Set(['1', 'true', 'yes', 'on', 'shared', 'efs']);
const LOCAL_VALUES = new Set(['', '0', 'false', 'no', 'off', 'local']);

const warnedValues = new Set<string>();

export function dataDirMode(): DataDirMode {
  // Read through rather than cached so tests can flip the env var.
  const raw = process.env[SHARED_ENV];
  if (raw === undefined) return 'local';
  const value = raw.trim().toLowerCase();
  if (SHARED_VALUES.has(value)) return 'shared';
  if (LOCAL_VALUES.has(value)) return 'local';
  // An unrecognised value resolves to *shared*, not local. A typo like "ture"
  // used to select local mode — WAL with no busy timeout — which on EFS is
  // precisely the configuration that corrupted the permission database, so the
  // function failed open into the case it exists to prevent. Shared mode is the
  // safe guess in both directions: on genuinely shared storage it is correct,
  // and on a single instance the only cost is a rollback journal instead of
  // WAL, because one writer never contends with itself.
  if (!warnedValues.has(value)) {
    warnedValues.add(value);
    console.warn(
      `[Sqlite] ${SHARED_ENV}="${raw}" is not recognised; use "1" to enable ` +
        `shared-storage mode or "0" for local. Assuming shared, which is the ` +
        `safe guess: a rollback journal costs some write throughput, whereas ` +
        `WAL on a shared file system corrupts the database.`,
    );
  }
  return 'shared';
}

/**
 * The journal mode a database file on this storage may safely use.
 *
 * `TRUNCATE` rather than `DELETE` on shared storage: both are rollback journals
 * with identical locking, but `TRUNCATE` truncates the journal instead of
 * unlinking it, which avoids a directory metadata round trip per commit — the
 * expensive operation on NFS.
 */
export function journalModeFor(mode: DataDirMode = dataDirMode()): string {
  return mode === 'shared' ? 'TRUNCATE' : 'WAL';
}

/**
 * Kept well under the load balancer's health-check tolerance. `better-sqlite3`
 * is synchronous, so this is also how long a contended statement can block the
 * event loop — a longer wait would stall the health check and get the instance
 * replaced as unhealthy, trading a failed write for a lost instance. Five
 * seconds is far more than a cross-instance commit needs on EFS, and
 * contention should only happen inside the brief handoff window anyway, since
 * the write lease is what normally keeps writers from overlapping.
 */
const SHARED_BUSY_TIMEOUT_MS = 5_000;

/**
 * How long a statement waits on another connection's lock before failing.
 *
 * Only meaningful on shared storage, where a lock may be held by a *different
 * instance*. Zero on local storage preserves the previous behaviour, where a
 * single process serialises its own writes and a wait would indicate a bug.
 */
export function busyTimeoutMsFor(mode: DataDirMode = dataDirMode()): number {
  return mode === 'shared' ? SHARED_BUSY_TIMEOUT_MS : 0;
}

/** Result of inspecting how the data directory is mounted. */
export interface MountLockCheck {
  /** `nfs`/`nfs4` when we could identify it, else null. */
  fsType: string | null;
  /** The `local_lock` mount option, when present. */
  localLock: string | null;
  /**
   * True only when we positively established that locks are *not* mediated by
   * the server, which makes a cross-instance lease worthless.
   */
  locksAreHostLocal: boolean;
  /** Human-readable summary for the boot log. */
  detail: string;
}

interface MountEntry {
  mountPoint: string;
  fsType: string;
  superOptions: string;
}

/**
 * `/proc/self/mountinfo` octal-escapes space, tab, newline and backslash in
 * paths (`\040` for a space). Left undecoded, a data directory under such a
 * mount point never matches its real entry — the lookup falls back to `/`,
 * which is not NFS, so the lock guard passes silently even with
 * `local_lock=all`.
 */
function unescapeMountPath(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_m, oct: string) =>
    String.fromCharCode(parseInt(oct, 8)),
  );
}

function parseMountInfo(contents: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of contents.split('\n')) {
    if (!line.trim()) continue;
    // /proc/self/mountinfo: ... mountPoint ... - fsType source superOptions
    const [before, after] = line.split(' - ');
    if (!after) continue;
    const beforeFields = before.split(' ');
    const afterFields = after.split(' ');
    const mountPoint = beforeFields[4]
      ? unescapeMountPath(beforeFields[4])
      : beforeFields[4];
    const fsType = afterFields[0];
    const superOptions = afterFields[2] ?? '';
    if (mountPoint && fsType) {
      entries.push({ mountPoint, fsType, superOptions });
    }
  }
  return entries;
}

/**
 * Every mount entry whose mount point is the longest prefix of `target`.
 *
 * Returns all of them rather than picking one. `/proc/self/mountinfo` is
 * ordered by mount **id**, not by mount order, and ids are reused — so after
 * mount churn a hidden, overmounted entry can appear *after* the visible one
 * and there is no reliable way to tell which of several same-mount-point
 * entries is in force. Picking the last was a guess that could read
 * `local_lock` off the wrong entry and let the guard pass silently. The caller
 * therefore treats the directory as host-locked if *any* candidate says so,
 * which is the conservative direction: the cost of a false positive is a
 * diagnostic message, the cost of a false negative is two writers.
 */
function mountsFor(entries: MountEntry[], target: string): MountEntry[] {
  let longest = -1;
  const candidates: MountEntry[] = [];
  for (const entry of entries) {
    const mp = entry.mountPoint;
    const isPrefix =
      target === mp || target.startsWith(mp === '/' ? '/' : `${mp}/`);
    if (!isPrefix) continue;
    if (mp.length > longest) {
      longest = mp.length;
      candidates.length = 0;
    }
    if (mp.length === longest) candidates.push(entry);
  }
  return candidates;
}

/**
 * Inspect how the data directory is mounted, to catch the one configuration that
 * would make the write lease silently useless.
 *
 * The lease rests entirely on locks being handled by the NFS *server*. With
 * `local_lock=all` or `local_lock=flock` the kernel handles them on the client
 * instead, so two instances would each acquire "the" lock and we would be back
 * to two writers — with no error anywhere. Production is correct today only
 * because it inherits the default (`local_lock=none`); nothing states that
 * intent, which is exactly the kind of accident worth asserting on.
 *
 * Deliberately only reports `locksAreHostLocal` on *positive* detection. The
 * backend runs in a container where `/data` is a bind mount, so inspection can
 * legitimately come back indeterminate; refusing to boot on a failed lookup
 * would turn a diagnostic into an outage.
 */
export function checkMountLocking(
  dataDir: string = MAT_DATA_DIR,
  mountInfoPath = '/proc/self/mountinfo',
): MountLockCheck {
  let entries: MountEntry[];
  try {
    entries = parseMountInfo(readFileSync(mountInfoPath, 'utf-8'));
  } catch (err) {
    return {
      fsType: null,
      localLock: null,
      locksAreHostLocal: false,
      detail: `could not read ${mountInfoPath} (${err instanceof Error ? err.message : String(err)})`,
    };
  }

  // Symlinks resolved, not just the path normalised: /proc/self/mountinfo lists
  // real mount points, so a MAT_DATA_DIR that is a symlink to the NFS mount
  // would otherwise fall back to the `/` entry — which is not NFS, so the guard
  // would pass silently even with local_lock=all.
  let target: string;
  try {
    target = realpathSync(resolve(dataDir));
  } catch {
    target = resolve(dataDir);
  }
  const candidates = mountsFor(entries, target);
  if (candidates.length === 0) {
    return {
      fsType: null,
      localLock: null,
      locksAreHostLocal: false,
      detail: `no mount entry covers ${dataDir}`,
    };
  }

  // Each candidate is inspected and the *worst* verdict wins — see `mountsFor`
  // for why one cannot be singled out. A false positive costs a diagnostic
  // message; a false negative costs two writers.
  const inspected = candidates.map((entry) => {
    const localLock =
      /(?:^|,)local_lock=([^,]*)/.exec(entry.superOptions)?.[1] ?? null;
    const isNetwork = entry.fsType === 'nfs' || entry.fsType === 'nfs4';
    // `nolock` makes every lock host-local regardless of `local_lock`, so it is
    // a positive detection like `local_lock=all`.
    //
    // An NFS version below 4 is *not*: v3 with a running lockd locks through
    // the server perfectly well, and whether lockd is running is not visible
    // here. Refusing to boot on it would turn this diagnostic into an outage,
    // which is what this function is explicitly not allowed to do — so it is
    // reported in `detail` and left to the operator.
    const noLock = /(?:^|,)nolock(?:,|$)/.test(entry.superOptions);
    const version = /(?:^|,)vers=(\d+)/.exec(entry.superOptions)?.[1];
    // Only `none` keeps both flock() and POSIX locks server-side.
    const locksAreHostLocal =
      isNetwork && (noLock || (localLock !== null && localLock !== 'none'));
    return {
      entry,
      localLock,
      noLock,
      version,
      locksAreHostLocal,
      detail:
        `on ${entry.fsType}` +
        (localLock !== null
          ? ` with local_lock=${localLock}`
          : ' (local_lock not reported)') +
        (noLock ? ', nolock' : '') +
        (version !== undefined ? `, vers=${version}` : ''),
    };
  });

  const offender = inspected.find((i) => i.locksAreHostLocal);
  const chosen = offender ?? inspected[inspected.length - 1];

  return {
    fsType: chosen.entry.fsType,
    localLock: chosen.localLock,
    locksAreHostLocal: offender !== undefined,
    detail:
      `${dataDir} is ${chosen.detail}` +
      // Named explicitly when ambiguous, so the operator can see that more than
      // one mount claims the same mount point rather than wondering why the
      // reported options do not match `mount` output.
      (inspected.length > 1
        ? ` (${inspected.length} mount entries share this mount point: ` +
          `${inspected.map((i) => i.detail).join('; ')})`
        : ''),
  };
}

/** Raised when the data directory cannot support a cross-instance lease. */
export class UnsafeSharedStorageError extends Error {
  constructor(detail: string) {
    super(
      // The inspected path comes from `detail`; naming the global here could
      // point at a directory the check never looked at.
      `Refusing to start: this instance's shared data directory's mount ` +
        `handles file locks on the client rather than the NFS server, so the ` +
        `cross-instance write lease cannot work and two instances would write ` +
        // Both causes are named, because the advice for one does not fix the
        // other: with `nolock` in effect, remounting with `local_lock=none`
        // changes nothing and the instance still refuses to start, so an
        // operator following the old message would have been sent in a circle.
        `concurrently. Remount with local_lock=none, and without nolock ` +
        `(nolock makes every lock client-local on its own, whatever ` +
        `local_lock says). (${detail})`,
    );
    this.name = 'UnsafeSharedStorageError';
  }
}

/**
 * Fail fast when shared storage cannot support the lease the design depends on.
 * Logs what it found either way, so the boot log records the basis for trusting
 * the lease.
 */
export function assertDataDirIsLockable(
  mode: DataDirMode = dataDirMode(),
  check: MountLockCheck = checkMountLocking(),
): void {
  if (mode !== 'shared') return;
  if (check.locksAreHostLocal) {
    throw new UnsafeSharedStorageError(check.detail);
  }
  console.log(
    `[Sqlite] shared data directory; journal_mode=${journalModeFor(mode)}; ${check.detail}`,
  );
}
