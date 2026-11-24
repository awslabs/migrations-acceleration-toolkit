/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { hostname } from 'os';
import Database from 'better-sqlite3';
import { matDataPath } from ':mat/common';
import type { WriteLeaseStatus } from '../../schema/sqlite.js';
import {
  busyTimeoutMsFor,
  dataDirMode,
  journalModeFor,
} from './data-dir-mode.js';

/**
 * The cross-instance write lease: on shared storage, exactly one backend may
 * write to the platform databases at a time.
 *
 * The lock *is* an `fcntl` byte-range lock — we hold `BEGIN EXCLUSIVE` open on a
 * dedicated file for the lifetime of the process, which is how SQLite takes its
 * EXCLUSIVE lock on unix. That buys two things no hand-rolled lock file can:
 *
 * - **The kernel releases it when we die.** Crash, SIGKILL, OOM, `docker stop` —
 *   the lock goes when the fd closes. No heartbeat, no stale-lock reaping.
 * - **The NFS server releases it when the instance dies.** A partitioned client's
 *   lock state expires with its lease. Measured at ~85 s on EFS, which is what
 *   `DEFAULT_WAIT_MS` has to clear.
 *
 * Reads are deliberately *not* gated. "Many readers, at most one writer" is the
 * configuration SQLite supports on a network file system, and gating reads would
 * deadlock the deploy — the replacement cannot be declared healthy until it can
 * read, and the outgoing instance does not release until the replacement is
 * healthy. See `.claude/tasks/fix-permissions-db-corruption/design-correction.md`.
 */

const LEASE_FILE = 'lease.db';
/** Who holds it. Advisory only — diagnostics, never an input to acquisition. */
const OWNER_FILE = 'lease.owner';
/** An incoming instance asking the holder to hand over. */
const REQUEST_FILE = 'lease.request';
/**
 * The host telling *this* process to stop being the writer, once it has left
 * the load balancer.
 *
 * A file rather than a signal, because signals do not arrive. The container's
 * PID 1 is `/bin/sh -c "... & node backend/index.js & ... & wait -n"`, so
 * `docker kill -s HUP` is delivered to the shell and node never sees it —
 * verified on a deployed instance, where the lease stayed held and the handler
 * never ran. Since this module already polls the data directory every few
 * seconds, an instruction file reuses a loop that is known to work instead of
 * depending on the container's process topology.
 */
const RELEASE_FILE = 'lease.release';
/**
 * This process's *positive* acknowledgement that it has stopped being the
 * writer, in answer to a release instruction.
 *
 * Needed because absence proves nothing. The handoff script used to read "no
 * owner sentinel" as "the release happened", but a holder can legitimately have
 * no sentinel — the write that creates it can fail on a full disk, and only the
 * watcher's next poll repairs it. The script would then delete its records and
 * return to phase 1 with the instance deregistered and nobody to put it back.
 *
 * An explicit ack removes the ambiguity: either this file names the instance, or
 * the owner sentinel names somebody else. Nothing else counts as released.
 */
const RELEASED_FILE = 'lease.released';

/**
 * Must comfortably exceed the NFS lock-lease expiry, or a hard failure of the
 * previous instance would make us give up on a lease that was seconds from
 * being free. Measured at ~85 s on EFS; 180 s leaves margin and still fits
 * inside the deploy's health-wait budget.
 */
const DEFAULT_WAIT_MS = 180_000;
const DEFAULT_POLL_MS = 5_000;
/** A handoff request older than this is treated as abandoned. */
const REQUEST_TTL_MS = 10 * 60_000;
/**
 * How long a release instruction keeps an instance off the lease. Long enough
 * to cover a termination, short enough that a rolled-back deploy which leaves
 * the instance in service recovers by itself.
 */
const RELEASE_TTL_MS = 10 * 60_000;
/**
 * How long a recorded stand-down keeps this instance from asking for the lease
 * back.
 *
 * Longer than `RELEASE_TTL_MS`, because its whole purpose is to outlive the
 * instruction across a container restart — but finite, so a rolled-back deploy
 * that leaves this instance in service recovers rather than serving refused
 * writes until the replacement dies. An instance that really did hand over is
 * terminated by the ASG long before this elapses.
 */
const STAND_DOWN_TTL_MS = 60 * 60_000;

/**
 * Identity used in the owner, request and release files.
 *
 * Must be stable across restarts of this process. `mat-backend.sh` restarts the
 * container in a loop, and the release instruction is matched against this
 * identity precisely so that a restarted backend stays stood down — so a pid in
 * here would defeat it: the restarted process would no longer match its own
 * instruction and would take the lease back from its replacement. Hostname is
 * the per-instance, restart-stable fallback; deployed instances get the real
 * EC2 id through `MAT_INSTANCE_ID`.
 */
export function instanceIdentity(): string {
  return process.env.MAT_INSTANCE_ID || hostname();
}

/**
 * The identity, reduced to characters that are safe in a file name.
 *
 * `MAT_INSTANCE_ID` comes from the environment, so it can contain anything —
 * and both the temp-file names here and the snapshot partials embed it. A `/`
 * would make the write land outside its directory (or simply fail), and
 * whitespace makes the sweeping patterns harder to reason about. Truncated as
 * well, since a path component has a length limit and a snapshot name already
 * carries a label and a timestamp.
 */
export function fileSafeIdentity(): string {
  const safe = instanceIdentity().replace(/[^A-Za-z0-9._-]/g, '-');
  return (safe.replace(/^[.-]+/, '') || 'unknown').slice(0, 64);
}

/**
 * Whether this instance has a *recorded* stand-down on disk.
 *
 * The in-memory record alone is process memory, and `mat-backend.sh` restarts the
 * container in a loop — so a restart cleared it, and once the release
 * instruction aged past `RELEASE_TTL_MS` the restarted process could take the
 * lease back or post a request that drains the replacement. That is exactly the
 * ping-pong the flag exists to prevent.
 *
 * No new file is needed: the acknowledgement written when this instance
 * released on instruction already persists, and it is deleted the moment the
 * instance acquires the lease again. So "the ack names me" means precisely
 * "I stood down and have not been the writer since", with no TTL — which is
 * the right shape, because the stand-down should last until this instance is
 * legitimately the writer again or is terminated.
 */
/**
 * Whether the acknowledgement on disk is *ours*, whatever its age.
 *
 * The question for deletion is ownership, not liveness: an acknowledgement this
 * instance wrote is this instance's to clean up even when it is undated or long
 * expired. Gating the delete on {@link standDownRecorded} instead left an
 * undated ack on the shared volume forever, because that function now — quite
 * rightly — reads an undated one as expired.
 */
function ackNamesUs(): boolean {
  return (
    readJsonFile<{ instance?: string }>(releasedPath())?.instance ===
    instanceIdentity()
  );
}

function standDownRecorded(now = Date.now()): boolean {
  const ack = readJsonFile<{ instance?: string; at?: string }>(releasedPath());
  if (ack?.instance !== instanceIdentity()) return false;
  // Bounded, like the instruction it answers. An unbounded stand-down defeated
  // the recovery `RELEASE_TTL_MS` exists to provide: after a rolled-back deploy
  // this instance stays *in service* while the replacement holds the lease, and
  // a permanent stand-down means it never asks for the lease back, so its
  // writes are refused until the replacement dies. The window only has to
  // outlive the instruction's own TTL — long enough that a restart inside the
  // handoff cannot bid again — not the life of the process.
  // An undated or unparseable acknowledgement reads as *expired*, exactly as
  // `releaseInstructedForUs` treats an undated instruction. Returning true was
  // a stand-down with no bound at all, which is precisely what this TTL was
  // added to remove: a corrupt `lease.released` naming this instance would
  // block its handoff requests for the life of the process, so after a
  // rolled-back deploy its writes stay refused until the replacement dies.
  const at = ack.at ? Date.parse(ack.at) : NaN;
  if (Number.isNaN(at)) return false;
  return now - at <= STAND_DOWN_TTL_MS;
}

/**
 * True when this instance must not ask a holder for the lease.
 *
 * Both halves expire. The in-memory half records *when* the instruction was
 * honoured rather than merely that it was, because a permanent flag defeats the
 * recovery `STAND_DOWN_TTL_MS` provides just as surely as an unbounded file
 * would: a rolled-back deploy leaves this instance in service, and it has to be
 * able to ask for the lease back eventually.
 */
function isStoodDown(now = Date.now()): boolean {
  if (
    state.stoodDownAt !== null &&
    now - state.stoodDownAt <= STAND_DOWN_TTL_MS
  ) {
    return true;
  }
  return standDownRecorded(now);
}

/** Record that an instruction to stand down was honoured, as of now. */
function markStoodDown(): void {
  state.stoodDownAt = Date.now();
}

/** Process-wide lease state. The open `db` handle *is* the held lock. */
interface LeaseState {
  db: Database.Database | null;
  heldSince: string | null;
  lastDetail: string | undefined;
  /** Set when retrying cannot help, so callers stop waiting and report. */
  permanentFailure: string | undefined;
  /**
   * When this instance released the lease because the host instructed *it* to,
   * or `null`. Outlives the release instruction, which itself
   * expires after `RELEASE_TTL_MS` so a stale file cannot lock a deployment out
   * of its own lease forever — but that expiry used to let a stood-down
   * instance start bidding again, posting a handoff request that drains the
   * replacement, which then stands down, and so on. An instance told to stand
   * down is on its way out; it may still take a *free* lease (harmless, and
   * useful if the replacement never arrives), but for
   * {@link STAND_DOWN_TTL_MS} it never asks a healthy holder to give one up.
   */
  stoodDownAt: number | null;
  /** Whether the last failure was contention — the only case worth a handoff. */
  contended: boolean;
  watcher: NodeJS.Timeout | null;
  acquiring: boolean;
  stopped: boolean;
}

const state: LeaseState = {
  db: null,
  heldSince: null,
  lastDetail: undefined,
  permanentFailure: undefined,
  stoodDownAt: null,
  contended: false,
  watcher: null,
  acquiring: false,
  stopped: false,
};

const leasePath = () => matDataPath(LEASE_FILE);
const ownerPath = () => matDataPath(OWNER_FILE);
const requestPath = () => matDataPath(REQUEST_FILE);
const releasePath = () => matDataPath(RELEASE_FILE);
const releasedPath = () => matDataPath(RELEASED_FILE);

/**
 * Write one of the small coordination files so a reader never sees it partly
 * written.
 *
 * These files are read by *other instances* and by the host's handoff script,
 * both of which poll. A plain `writeFileSync` truncates and then fills, so a
 * poll landing mid-write parses nothing: `heldBy` would report nobody while the
 * lease was held, and a handoff bid could be dropped on the floor by a reader
 * that treats an unparseable request as absent. `rename` within one directory
 * is atomic, so a reader sees either the old content or the new.
 */
function writeJsonAtomically(path: string, value: unknown): void {
  // Unique per writer, not a fixed `.tmp`: several instances write
  // `lease.request` and `lease.release` on *shared* storage, and two of them
  // truncating and filling the same temp file would let a rename publish
  // interleaved JSON — which `readJsonFile` turns into null, silently losing a
  // bid or an instruction. The pid is included as well as the identity because
  // `mat-backend.sh` restarts the container in a loop, so two processes on one
  // instance can briefly overlap.
  const temp = `${path}.${fileSafeIdentity()}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(temp, path);
  } catch (err) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort; the original error is what matters.
    }
    throw err;
  }
}

function readJsonFile<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return null;
  }
}

/**
 * Callbacks to run the first time this process becomes the writer.
 *
 * On shared storage a replacement usually boots *without* the lease, so work
 * that needs to write — reconciling code-owned roles, rehydrating registry
 * dimensions, starting snapshots — cannot simply be skipped at boot: the
 * instance goes on to become the writer minutes later and would never do it.
 */
const onAcquired: (() => void)[] = [];

/** Register work to run once, as soon as this process holds the lease. */
export function whenWriteLeaseAcquired(fn: () => void): void {
  if (holdsWriteLease()) {
    // Caught here as well as in `runAcquiredCallbacks`, so the two paths behave
    // the same way. Otherwise whether a failing task takes down its *caller*
    // depended on whether the lease happened to be held at registration time —
    // and callers register this during boot, where a throw is fatal.
    try {
      fn();
    } catch (err) {
      console.error('[WriteLease] post-acquire task failed:', err);
    }
    return;
  }
  onAcquired.push(fn);
}

function runAcquiredCallbacks(): void {
  // Spliced out before running so a callback that throws cannot be retried in a
  // loop, and so re-entrancy cannot double-run it.
  const pending = onAcquired.splice(0, onAcquired.length);
  for (const fn of pending) {
    try {
      fn();
    } catch (err) {
      console.error('[WriteLease] post-acquire task failed:', err);
    }
  }
}

/** True when this process may write to the platform databases. */
export function holdsWriteLease(): boolean {
  if (dataDirMode() !== 'shared') return true;
  return state.db !== null;
}

/** Whether a lease is needed at all on this storage. */
export function writeLeaseRequired(): boolean {
  return dataDirMode() === 'shared';
}

export function writeLeaseStatus(): WriteLeaseStatus {
  const required = writeLeaseRequired();
  if (!required) {
    return {
      required: false,
      held: true,
      heldSince: null,
      heldBy: null,
      handoffRequestedBy: null,
    };
  }
  const held = state.db !== null;
  const owner = held
    ? null
    : (readJsonFile<{ owner?: string }>(ownerPath())?.owner ?? null);
  return {
    required: true,
    held,
    heldSince: state.heldSince,
    heldBy: owner,
    handoffRequestedBy: held ? pendingHandoffRequest() : null,
    ...(state.lastDetail ? { detail: state.lastDetail } : {}),
  };
}

/**
 * One acquisition attempt. Returns true if we now hold the lease.
 *
 * No table is created and nothing is written inside the transaction: a
 * zero-length file is a valid SQLite database, and `BEGIN EXCLUSIVE` takes the
 * EXCLUSIVE lock on its own. Keeping the transaction empty means a contending
 * instance fails on `BEGIN` with a clean `SQLITE_BUSY` rather than part-way
 * through a statement.
 */
export function tryAcquireWriteLease(): boolean {
  if (state.db) return true;

  // Cleared per attempt: it describes *this* attempt. Left set, a condition the
  // operator has since fixed would still report permanent, and an ordinary
  // contention failure afterwards would take the "cannot be acquired" branch
  // and skip the handoff request and the wait.
  state.permanentFailure = undefined;

  // Stood down by the host: this instance has left the load balancer and is on
  // its way out, so taking the lease back would starve the replacement that is
  // waiting for it.
  if (releaseInstructedForUs()) {
    state.lastDetail = 'stood down by the host after leaving the load balancer';
    return false;
  }

  let db: Database.Database | null = null;
  try {
    // `timeout: 0` matters: better-sqlite3 otherwise installs a 5s busy handler,
    // which would make every probe below *block* for five seconds while another
    // instance holds the lease instead of failing fast. The caller owns the
    // retry cadence, so an attempt must return immediately either way.
    db = new Database(leasePath(), { timeout: 0 });

    // Never WAL: a WAL database locks through its `-shm` index, which is the
    // thing that does not work on a network file system. Setting this can
    // itself need the lock, so a failure here is not fatal — the file is
    // created in rollback mode and nothing ever switches it, and if another
    // instance holds the lease the BEGIN below reports it properly.
    let switchContended = false;
    try {
      db.pragma('journal_mode = TRUNCATE');
    } catch (err) {
      // Contended; the BEGIN below is the real test. Remembered, though,
      // because it changes what a WAL reading below *means*.
      const code = (err as { code?: unknown }).code;
      switchContended =
        typeof code === 'string' &&
        (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
    }

    const mode = String(db.pragma('journal_mode', { simple: true }));
    if (mode.toLowerCase() === 'wal' && switchContended) {
      // The file is in WAL *and* the switch out of it was blocked by another
      // connection. That is contention, not a permanent condition: the usual
      // cause is a holder that has the file open, and the operator advice
      // ("delete it") would be wrong and destructive. Reported as ordinary
      // contention so the normal wait-and-request-handoff path runs.
      state.lastDetail =
        `${leasePath()} is in WAL mode and the switch to TRUNCATE was ` +
        `blocked by another connection`;
      state.contended = true;
      try {
        db.close();
      } catch {
        // Nothing useful to do.
      }
      return false;
    }
    if (mode.toLowerCase() === 'wal') {
      // Would silently stop protecting anything, so refuse rather than pretend.
      // Flagged as permanent: this is not contention, so waiting and asking the
      // holder to drain would be 180s of pointless delay plus a handoff request
      // that wrongly tells a healthy holder to step aside.
      state.permanentFailure =
        `${leasePath()} is in WAL mode, which cannot arbitrate between ` +
        `instances on a network file system. Delete it so it is recreated.`;
      throw new Error(state.permanentFailure);
    }

    db.exec('BEGIN EXCLUSIVE');
  } catch (err) {
    // Wrapped: a close that itself throws (an unfinalised statement, an NFS I/O
    // error) would otherwise escape before `lastDetail` is set — and when the
    // caller is the interval watcher, nothing catches it.
    try {
      db?.close();
    } catch {
      // Nothing useful to do; the original error below is what matters.
    }
    state.lastDetail = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: unknown }).code;
    // Only contention means "somebody else holds it". Anything else —
    // SQLITE_CANTOPEN, EACCES, a read-only or full filesystem, an NFS I/O
    // error — means *we* cannot take the lease, and asking the holder to drain
    // would stop the only writer for a replacement that could not take over.
    state.contended =
      typeof code === 'string' &&
      (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
    return false;
  }

  state.db = db;
  state.heldSince = new Date().toISOString();
  state.lastDetail = undefined;
  state.contended = false;

  const identity = instanceIdentity();
  try {
    writeJsonAtomically(ownerPath(), {
      owner: identity,
      since: state.heldSince,
    });
  } catch {
    // Diagnostics only; losing the sentinel does not affect correctness.
  }
  // Our own request, if any, has been satisfied.
  clearHandoffRequest(identity);
  // Only *our own* acknowledgement, exactly as `clearHandoffRequest` scopes
  // the request file. `lease.released` is on shared storage, so deleting it
  // unconditionally erased the **outgoing** instance's stand-down record: once
  // its release instruction aged past `RELEASE_TTL_MS`, a restart of that
  // backend (the supervisor loop restarts it) would find no record, bid again
  // and post a handoff request that drains this instance — the ping-pong the
  // stand-down exists to prevent. It also took away the handoff script's
  // positive evidence for a release that really happened.
  if (ackNamesUs()) {
    try {
      rmSync(releasedPath(), { force: true });
    } catch {
      // Best effort; the handoff script's other test still holds.
    }
  }
  // Cleared with it, so the in-memory flag and the disk record cannot
  // disagree. `isStoodDown()` caches a `true` from the file, so leaving this
  // set after deleting the file meant a stood-down instance that took a *free*
  // lease — the rolled-back-deploy case the stand-down deliberately allows —
  // would then never request a handoff again for the life of the process.
  state.stoodDownAt = null;
  runAcquiredCallbacks();
  return true;
}

/** Release the lease, closing the databases' one writer. Idempotent. */
export function releaseWriteLease(): void {
  if (!state.db) return;

  // ROLLBACK first, because ending the EXCLUSIVE transaction is what frees the
  // `fcntl` lock — not `close()`. That ordering decides everything below:
  //
  //   * ROLLBACK succeeded -> the lock is gone, so this instance is no longer
  //     the writer whatever happens next. Reporting otherwise would let a
  //     replacement take the lock while we still believed we held it, which is
  //     two writers on shared storage: the exact corruption this module exists
  //     to prevent.
  //   * ROLLBACK failed -> the transaction may still be open and the lock may
  //     still be held, so the handle is kept and we keep reporting as the
  //     writer. That is the honest answer, and the kernel frees the lock when
  //     the process exits.
  let rolledBack = true;
  try {
    state.db.exec('ROLLBACK');
  } catch (err) {
    // `cannot rollback - no transaction is active` means there is no
    // transaction to hold the lock either, so that counts as released.
    const message = err instanceof Error ? err.message : String(err);
    rolledBack = /no transaction is active/i.test(message);
    if (!rolledBack) {
      console.error(
        '[WriteLease] ROLLBACK failed, so the lock may still be held; ' +
          'continuing to report this instance as the writer:',
        err,
      );
      return;
    }
  }

  // Cleared immediately, because the ROLLBACK above is what dropped the fcntl
  // lock — not the `close()` further down. While `state.db` stayed set,
  // `holdsWriteLease()` kept reporting true for the whole sentinel-removal and
  // close window, so another module could have started a write believing it was
  // protected when the lock had already gone. The handle is kept in a local so
  // it can still be closed.
  const handle = state.db;
  state.db = null;
  state.heldSince = null;

  // Only now that the lock is actually released. Removing the sentinel earlier
  // meant that in the keep-the-handle case above, this instance was still the
  // holder while every other instance's `heldBy` reported nobody — misleading
  // in precisely the failure it exists to describe.
  if (
    readJsonFile<{ owner?: string }>(ownerPath())?.owner === instanceIdentity()
  ) {
    try {
      rmSync(ownerPath(), { force: true });
    } catch {
      // Diagnostics only.
    }
  }

  try {
    handle.close();
  } catch (err) {
    // Logged, not acted on: the lock went with the ROLLBACK, so the lease is
    // released either way. A descriptor that outlives this is reclaimed at
    // process exit.
    console.error(
      '[WriteLease] Error closing the lease handle after releasing the lock:',
      err,
    );
  }
}

/**
 * Ask the current holder to hand over. Written by an instance that wants the
 * lease but cannot take it.
 */
export function requestHandoff(requester = instanceIdentity()): void {
  try {
    writeJsonAtomically(requestPath(), {
      requester,
      at: new Date().toISOString(),
    });
  } catch {
    // If we cannot post the request we simply wait for the holder to exit.
  }
}

function clearHandoffRequest(onlyIfRequester?: string): void {
  if (onlyIfRequester) {
    const current = readJsonFile<{ requester?: string }>(requestPath());
    // An unreadable file is left alone rather than deleted: the usual cause is
    // another instance partway through writing its own request, and removing it
    // would lose that instance's bid and leave the holder never asked to drain.
    if (!current || current.requester !== onlyIfRequester) return;
  }
  try {
    rmSync(requestPath(), { force: true });
  } catch {
    // Best effort.
  }
}

/**
 * Instruct a holder to stop being the writer. Written by the host's handoff
 * unit *after* it has taken the instance out of the load balancer, so the
 * ordering — stop serving, then stop writing — is preserved.
 */
export function instructRelease(instance: string): void {
  try {
    writeJsonAtomically(releasePath(), {
      instance,
      at: new Date().toISOString(),
    });
  } catch {
    // The holder will release when it stops; this only makes it prompt.
  }
}

/**
 * True when the host has told *this* process to give up the lease and stay off
 * it.
 *
 * The file, not a flag in memory, is the state — which matters because
 * `mat-backend.sh` restarts the container in a loop. A flag would be forgotten
 * on restart and the instance would take the lease straight back, which is
 * exactly the race this is meant to end: it has already left the load balancer,
 * so it must not become the writer again.
 *
 * Expires, so that a deploy which rolls back and leaves this instance in
 * service does not strand it read-only for the rest of its life.
 */
export function releaseInstructedForUs(
  self = instanceIdentity(),
  now = Date.now(),
): boolean {
  const note = readJsonFile<{ instance?: string; at?: string }>(releasePath());
  if (note?.instance !== self) return false;
  const at = note.at ? Date.parse(note.at) : NaN;
  // An undated or unparseable instruction reads as expired. The alternative —
  // treating it as fresh forever — would strand this instance read-only for the
  // rest of its life, which is exactly what RELEASE_TTL_MS exists to prevent.
  if (Number.isNaN(at) || now - at > RELEASE_TTL_MS) return false;
  return true;
}

/**
 * True when no request on disk would still be acted on by a holder.
 *
 * Covers the three cases that are all equivalent from a bidder's point of view:
 * the file is missing, it is unreadable, or it is present and *expired* — a
 * holder ignores an expired request, so leaving it there is the same as having
 * none. Only the missing/unreadable cases used to count, so this instance's own
 * bid was never refreshed once it aged past `REQUEST_TTL_MS`: the holder was
 * never asked to drain again and the waiter had to wait for the ASG to
 * terminate it.
 */
function noActionableRequest(now = Date.now()): boolean {
  const req = readJsonFile<{ requester?: string; at?: string }>(requestPath());
  if (!req?.requester) return true;
  const at = req.at ? Date.parse(req.at) : NaN;
  return Number.isNaN(at) || now - at > REQUEST_TTL_MS;
}

/** A live handoff request from somebody other than us, if there is one. */
export function pendingHandoffRequest(
  self = instanceIdentity(),
  now = Date.now(),
): string | null {
  const req = readJsonFile<{ requester?: string; at?: string }>(requestPath());
  if (!req?.requester || req.requester === self) return null;
  const at = req.at ? Date.parse(req.at) : NaN;
  // An abandoned request must not make us hand over to nobody, forever — and an
  // undated one is indistinguishable from an abandoned one, so it reads the same
  // way rather than staying actionable indefinitely.
  if (Number.isNaN(at) || now - at > REQUEST_TTL_MS) return null;
  return req.requester;
}

/**
 * Bring this process to a steady state with respect to the lease, and keep it
 * there. Resolves once the lease is held, or once `waitMs` has elapsed without
 * it — the backend serves reads either way, so a timeout is not fatal.
 */
export async function startWriteLease(
  options: { waitMs?: number; pollMs?: number } = {},
): Promise<boolean> {
  /** Whether this attempt posted a handoff request that may need withdrawing. */
  let requested = false;
  if (!writeLeaseRequired()) return true;
  if (state.acquiring) return holdsWriteLease();

  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  state.acquiring = true;
  state.stopped = false;

  try {
    if (tryAcquireWriteLease()) {
      console.log('[WriteLease] acquired immediately');
    } else if (releaseInstructedForUs()) {
      // Stood down: this instance has already handed over and left the load
      // balancer. Posting a request here would ask the replacement that is now
      // the legitimate writer to drain for us, and the lease would ping-pong.
      //
      // Recorded stickily, because the instruction file expires after
      // `RELEASE_TTL_MS`: without this, the expiry let a stood-down instance
      // start bidding again and drain the replacement it had just handed over
      // to.
      markStoodDown();
      console.log(
        '[WriteLease] stood down by the host; not requesting a handoff. Serving reads only.',
      );
    } else if (state.permanentFailure) {
      console.error(
        `[WriteLease] cannot be acquired: ${state.permanentFailure}`,
      );
    } else if (!state.contended) {
      // Not contention: this instance cannot take the lease at all, so asking
      // the holder to drain would cost the deployment its only writer for a
      // replacement that could not take over.
      console.error(
        `[WriteLease] cannot be acquired, and not because another instance ` +
          `holds it: ${state.lastDetail ?? 'unknown'}. Serving reads only.`,
      );
    } else if (isStoodDown()) {
      // Stood down earlier by the host. It may still acquire a free lease, but
      // it must not ask the holder to hand one over — that is the ping-pong the
      // stand-down exists to prevent.
      console.log(
        '[WriteLease] held by another instance, and this one has already been ' +
          'stood down; waiting without requesting a handoff',
      );
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline && !state.stopped) {
        await new Promise((r) => setTimeout(r, pollMs));
        if (state.stopped || releaseInstructedForUs()) break;
        if (tryAcquireWriteLease()) break;
        if (!state.contended) break;
      }
    } else {
      // Tell the holder we are here, so it drains promptly instead of holding
      // until the ASG terminates it minutes later. Tracked so the request can
      // be withdrawn if this instance gives up without acquiring.
      requestHandoff();
      requested = true;
      const holder = writeLeaseStatus().heldBy ?? 'another instance';
      console.log(
        `[WriteLease] held by ${holder}; requested handoff, waiting up to ${Math.round(waitMs / 1000)}s`,
      );
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline && !state.stopped) {
        await new Promise((r) => setTimeout(r, pollMs));
        // Re-checked after the sleep: `stopWriteLease()` may have run during
        // it, and acquiring then would take a lease nobody wants — held past
        // the start of shutdown, running the post-acquire callbacks, and
        // blocking the replacement until this process exits.
        if (state.stopped) break;
        // A release instruction naming this instance means the host is handing
        // *this* instance's lease away — it must stand down, not keep bidding.
        if (releaseInstructedForUs()) {
          markStoodDown();
          console.log(
            '[WriteLease] a release was instructed for this instance while ' +
              'waiting; standing down',
          );
          break;
        }
        if (tryAcquireWriteLease()) {
          console.log('[WriteLease] acquired after handoff');
          break;
        }
        // Stopped on a failure that waiting cannot fix. Keyed off
        // `state.contended`, not `permanentFailure`: only the WAL-mode check
        // sets the latter, while CANTOPEN, EACCES, a read-only filesystem and
        // an NFS I/O error all land in the catch that clears `contended` — so
        // the previous version of this guard never fired for exactly the cases
        // its comment named. The pre-loop branches already treat those as
        // non-retryable, so polling the full window here was inconsistent: it
        // delayed startup by up to three minutes *and* left the handoff request
        // posted throughout, which can ask a healthy holder to drain for a
        // requester that could never take over.
        if (!state.contended) {
          console.error(
            `[WriteLease] cannot be acquired, and not because another ` +
              `instance holds it: ${state.permanentFailure ?? state.lastDetail ?? 'unknown'}`,
          );
          break;
        }
      }
    }
  } finally {
    state.acquiring = false;
  }

  if (!holdsWriteLease()) {
    // Not an error when shutdown asked for it: that path deliberately stops
    // trying, and logging it at error level made every clean stop look like a
    // failed acquisition.
    // Withdrawn whenever this instance has genuinely stopped bidding, which is
    // every exit except a plain timeout. A request left on disk stays
    // actionable for its whole TTL, so the holder's host-side handoff could
    // deregister and drain the only writer on behalf of an instance that is
    // shutting down, has been stood down, or cannot open the lease file at all.
    // Only our own request is removed: `clearHandoffRequest` compares the
    // requester and leaves an unreadable file alone, so another instance's bid
    // is never lost.
    //
    // A plain timeout is deliberately excluded: `scheduleWatcher` below keeps
    // trying, so the instance really is still waiting and the request is still
    // a true statement.
    const stoppedBidding = state.stopped || isStoodDown() || !state.contended;
    if (requested && stoppedBidding) clearHandoffRequest(instanceIdentity());

    if (state.stopped) {
      console.log('[WriteLease] acquisition abandoned: stop requested');
      return false;
    }
    console.error(
      `[WriteLease] NOT acquired within the wait window (${state.lastDetail ?? 'unknown'}). ` +
        `Serving reads only; writes will be refused until the lease is free.`,
    );
    // Keep trying: whoever holds it will eventually drain or go away.
    scheduleWatcher(pollMs);
    return false;
  }

  // Not scheduled after a stop: `stopWriteLease()` can run while this function
  // is still in its wait loop, and a watcher installed afterwards would outlive
  // the stop — polling, and re-acquiring, a lease the process is giving up.
  if (!state.stopped) scheduleWatcher(pollMs);
  return true;
}

/**
 * While we do not hold the lease, keep trying to take it, so that the moment the
 * outgoing instance's backend stops we become the writer without waiting for a
 * restart. The stores notice the change by themselves and reopen read-write.
 *
 * Deliberately does **not** release the lease when another instance asks for it.
 * Releasing while still registered with the load balancer would be worse than
 * holding: this instance would keep serving requests it can no longer write for,
 * and with ALB stickiness some users would be pinned to it and have every write
 * refused. An instance must leave the load balancer *before* it stops being the
 * writer — and deregistering is the host's job, not the backend's.
 * `mat-drain.sh` already does exactly that sequence (deregister, wait out
 * in-flight requests, stop the backend) with the AWS CLI and instance role it
 * needs. So the handoff is: this module *posts* the request, a systemd timer on
 * the holder notices it and runs the existing drain, and the lease is released
 * as a consequence of the backend process exiting — by the kernel, which cannot
 * forget.
 */
function scheduleWatcher(pollMs: number): void {
  if (state.watcher) return;
  state.watcher = setInterval(() => {
    if (state.stopped) return;

    if (!state.db) {
      // Not holding. Two bits of upkeep on the request file, both of which make
      // the system self-correcting rather than relying on a single write
      // landing at the right moment:
      const identity = instanceIdentity();
      const instructed = releaseInstructedForUs();
      if (instructed || isStoodDown()) {
        // Stamped only for a *fresh* instruction. Re-stamping on every poll —
        // which is what calling this unconditionally did — moved the window
        // forward 5s at a time, so the in-memory stand-down never expired while
        // the process ran and the recovery `STAND_DOWN_TTL_MS` exists to
        // provide could never happen: after a rolled-back deploy this instance
        // would go on refusing writes until the replacement died.
        if (instructed) markStoodDown();
        // Standing down, so any request this instance posted is no longer true.
        // A plain wait-window timeout deliberately leaves the request in place
        // (the watcher below is still bidding), so without this it would stay
        // actionable for its whole TTL after the host later stood the instance
        // down — long enough for the holder's drain to stop the only writer for
        // an instance on its way out.
        clearHandoffRequest(identity);
      } else if (state.contended && noActionableRequest()) {
        // Still bidding, and nothing on disk would be acted on. The request may
        // have aged out — a holder ignores an expired one, so a stale file is
        // no better than no file — or it may have been removed by another
        // instance's `clearHandoffRequest` between its read and its unlink,
        // which cannot be made atomic with a plain unlink on a shared
        // filesystem. Re-posting here makes both heal within one poll, which is
        // a better guarantee than trying to win the race or than a bid that
        // silently stops counting after ten minutes.
        requestHandoff(identity);
      }
    }

    // Holding: the only thing that makes us let go early is the host telling us
    // it has already taken this instance out of the load balancer.
    if (state.db) {
      // Re-asserted if it is missing or names somebody else. The outgoing
      // instance removes the sentinel *after* its ROLLBACK has freed the lock,
      // so a replacement that acquires in that window can have its own sentinel
      // deleted a moment later — leaving `heldBy` reporting nobody while the
      // lease is held. Rewriting here heals that within one poll, and it is the
      // right place: only the holder can know it is the holder.
      if (
        readJsonFile<{ owner?: string }>(ownerPath())?.owner !==
        instanceIdentity()
      ) {
        try {
          writeJsonAtomically(ownerPath(), {
            owner: instanceIdentity(),
            since: state.heldSince,
          });
        } catch {
          // Diagnostics only; retried on the next poll.
        }
      }
      if (releaseInstructedForUs()) {
        // Sticky, so the instruction's own TTL expiring later cannot let this
        // instance bid for the lease back and drain the replacement it just
        // handed over to.
        markStoodDown();
        console.log(
          '[WriteLease] host instructed release (instance has left the load ' +
            'balancer); giving up the lease, continuing to serve reads',
        );
        releaseWriteLease();
        // Written only after the release, and only when the lock is actually
        // gone, so the script can trust it as positive evidence.
        if (!holdsWriteLease()) acknowledgeRelease();
      }
      return;
    }

    // Not holding. tryAcquire refuses while the instruction stands, so this
    // loop cannot take the lease back from the replacement it just handed to.
    if (tryAcquireWriteLease()) {
      console.log('[WriteLease] acquired (lease became free)');
    }
  }, pollMs);
  state.watcher.unref?.();
}

/**
 * Record that this instance has stopped being the writer on instruction.
 *
 * Best effort: the script's other test (the owner sentinel naming somebody
 * else) still works if this cannot be written, and an instance that is
 * deregistered and not the writer is a safe place to be stuck — it serves
 * nobody and harms nobody until the ASG removes it.
 */
function acknowledgeRelease(): void {
  try {
    writeJsonAtomically(releasedPath(), {
      instance: instanceIdentity(),
      at: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      '[WriteLease] Could not record the release acknowledgement:',
      err,
    );
  }
}

/** Stop watching and release. For shutdown and for tests. */
export function stopWriteLease(): void {
  state.stopped = true;
  if (state.watcher) {
    clearInterval(state.watcher);
    state.watcher = null;
  }
  // Any handoff request this instance posted is withdrawn: it is no longer
  // waiting for the lease, and a request left on disk stays actionable for its
  // whole TTL — long enough for the holder's host-side handoff to deregister
  // and drain the only writer on behalf of a process that has exited. Scoped to
  // our own request, so another instance's bid is untouched.
  clearHandoffRequest(instanceIdentity());
  releaseWriteLease();
}

/** Test seam: forget all state without touching the file system. */
export function resetWriteLeaseForTests(): void {
  if (state.watcher) clearInterval(state.watcher);
  // Rolled back and closed defensively, in that order, and neither allowed to
  // abort the reset: a throwing close used to leave the watcher cleared but
  // `db`, `stopped` and `acquiring` untouched, so the next test inherited a
  // half-reset module that reported a lease it did not hold.
  try {
    state.db?.exec('ROLLBACK');
  } catch {
    // No transaction, or the handle is already gone.
  }
  try {
    state.db?.close();
  } catch {
    // Nothing to do; the fields below are reset regardless.
  }
  state.db = null;
  state.heldSince = null;
  state.lastDetail = undefined;
  state.permanentFailure = undefined;
  state.contended = false;
  state.watcher = null;
  state.acquiring = false;
  state.stopped = false;
  state.stoodDownAt = null;
}

/** Exposed for tests that need the on-disk layout. */
export const WRITE_LEASE_PATHS = {
  leasePath,
  ownerPath,
  requestPath,
  releasePath,
  releasedPath,
};
export const WRITE_LEASE_TUNING = {
  DEFAULT_WAIT_MS,
  STAND_DOWN_TTL_MS,
  DEFAULT_POLL_MS,
  REQUEST_TTL_MS,
  RELEASE_TTL_MS,
  busyTimeoutMsFor,
  journalModeFor,
};
