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
/**
 * The module instance the running test is using. Held so `afterEach` can
 * release the lease and stop the watcher even when an assertion throws first —
 * inline cleanup at the end of a test body does not run on failure, and a
 * leaked watcher keeps polling a temp directory that has since been deleted.
 */
type LeaseModule = typeof import('./write-lease.js');
let mod: LeaseModule | undefined;

/** `MAT_DATA_DIR` is read at module load, so import fresh per test. */
async function loadModule(): Promise<LeaseModule> {
  vi.resetModules();
  mod = await import('./write-lease.js');
  return mod;
}

/**
 * A rival holder, standing in for the other instance during a deploy. A separate
 * connection taking SQLite's EXCLUSIVE lock is the same `fcntl` byte-range lock
 * the real second instance takes; verified across two EC2 instances on EFS in
 * `.claude/tasks/fix-permissions-db-corruption/lock-verification.md`.
 */
const rivals: Database.Database[] = [];
/** Timers a test created, cleared in `afterEach`. */
const timers: NodeJS.Timeout[] = [];

/**
 * Wait for a condition the watcher brings about, instead of sleeping.
 *
 * A fixed delay sized to "one watcher poll" fails on a loaded CI worker even
 * when the code is correct, and passes for the wrong reason when the poll is
 * faster than expected.
 */
async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => timers.push(setTimeout(r, 10)));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function rivalHolder(): Database.Database {
  const db = new Database(path.join(tmpDir, 'lease.db'), { timeout: 0 });
  // Tracked *before* the pragmas and the BEGIN, not after: any of them can
  // throw — `BEGIN EXCLUSIVE` with SQLITE_BUSY when the code under test still
  // holds the lease is the likely one — and a connection that was never
  // tracked holds its lock on lease.db for the rest of the worker's life,
  // breaking every later test in the file and the temp-dir removal with it.
  rivals.push(db);
  db.pragma('journal_mode = TRUNCATE');
  db.pragma('busy_timeout = 0');
  db.exec('BEGIN EXCLUSIVE');
  return db;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-lease-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
  vi.stubEnv('MAT_DATA_SHARED', '1');
  vi.stubEnv('MAT_INSTANCE_ID', 'i-self');
});

afterEach(() => {
  for (const t of timers.splice(0, timers.length)) clearTimeout(t);
  for (const db of rivals.splice(0, rivals.length)) {
    try {
      db.close();
    } catch {
      // Already closed inline by the test.
    }
  }
  mod?.stopWriteLease();
  mod = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('on local storage', () => {
  it('needs no lease and always permits writes', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '0');
    const { writeLeaseRequired, holdsWriteLease, writeLeaseStatus } =
      await loadModule();

    expect(writeLeaseRequired()).toBe(false);
    expect(holdsWriteLease()).toBe(true);
    expect(writeLeaseStatus()).toMatchObject({ required: false, held: true });
  });

  it('creates no lease file', async () => {
    vi.stubEnv('MAT_DATA_SHARED', '0');
    const { startWriteLease } = await loadModule();

    await expect(startWriteLease()).resolves.toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'lease.db'))).toBe(false);
  });
});

describe('acquisition', () => {
  it('takes the lease when it is free', async () => {
    const { tryAcquireWriteLease, holdsWriteLease, stopWriteLease } =
      await loadModule();

    expect(tryAcquireWriteLease()).toBe(true);
    expect(holdsWriteLease()).toBe(true);
    stopWriteLease();
  });

  // The core guarantee: two writers must be impossible.
  it('refuses the lease while another holder has it', async () => {
    const { tryAcquireWriteLease, holdsWriteLease, writeLeaseStatus } =
      await loadModule();
    const rival = rivalHolder();

    try {
      expect(tryAcquireWriteLease()).toBe(false);
      expect(holdsWriteLease()).toBe(false);
      expect(writeLeaseStatus().detail).toMatch(/locked|busy/i);
    } finally {
      rival.close();
    }
  });

  it('takes the lease as soon as the other holder goes away', async () => {
    const { tryAcquireWriteLease, stopWriteLease } = await loadModule();
    const rival = rivalHolder();
    expect(tryAcquireWriteLease()).toBe(false);

    // Closing the connection is what a stopped backend does; the kernel drops
    // the lock with the fd, which is why no stale-lock reaping is needed.
    rival.close();

    expect(tryAcquireWriteLease()).toBe(true);
    stopWriteLease();
  });

  it('is idempotent once held', async () => {
    const { tryAcquireWriteLease, stopWriteLease } = await loadModule();

    expect(tryAcquireWriteLease()).toBe(true);
    expect(tryAcquireWriteLease()).toBe(true);
    stopWriteLease();
  });

  it('records the holder in a sentinel file and removes it on release', async () => {
    const { tryAcquireWriteLease, releaseWriteLease } = await loadModule();
    const owner = path.join(tmpDir, 'lease.owner');

    tryAcquireWriteLease();
    expect(JSON.parse(fs.readFileSync(owner, 'utf-8')).owner).toBe('i-self');

    releaseWriteLease();
    expect(fs.existsSync(owner)).toBe(false);
  });

  it('reports who holds it when we do not', async () => {
    const { writeLeaseStatus } = await loadModule();
    const rival = rivalHolder();
    fs.writeFileSync(
      path.join(tmpDir, 'lease.owner'),
      JSON.stringify({ owner: 'i-other' }),
    );

    try {
      const status = writeLeaseStatus();
      expect(status.held).toBe(false);
      expect(status.heldBy).toBe('i-other');
    } finally {
      rival.close();
    }
  });

  // A hard-killed holder leaves its sentinel behind. The sentinel must never be
  // what decides whether the lease is takeable — only the lock may decide.
  it('ignores a stale sentinel from a holder that died', async () => {
    const { tryAcquireWriteLease, stopWriteLease } = await loadModule();
    fs.writeFileSync(
      path.join(tmpDir, 'lease.owner'),
      JSON.stringify({ owner: 'i-dead' }),
    );

    expect(tryAcquireWriteLease()).toBe(true);
    stopWriteLease();
  });
});

describe('release', () => {
  it('frees the lease for another holder', async () => {
    const { tryAcquireWriteLease, releaseWriteLease } = await loadModule();
    tryAcquireWriteLease();

    releaseWriteLease();

    const rival = rivalHolder();
    expect(rival).toBeDefined();
    rival.close();
  });

  it('is safe to call when not held', async () => {
    const { releaseWriteLease } = await loadModule();
    expect(() => releaseWriteLease()).not.toThrow();
    expect(() => releaseWriteLease()).not.toThrow();
  });
});

describe('handoff requests', () => {
  it('posts a request naming this instance', async () => {
    const { requestHandoff } = await loadModule();

    requestHandoff();

    const req = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'lease.request'), 'utf-8'),
    );
    expect(req.requester).toBe('i-self');
    expect(req.at).toBeTruthy();
  });

  it('does not report our own request back to us', async () => {
    const { requestHandoff, pendingHandoffRequest } = await loadModule();
    requestHandoff('i-self');

    expect(pendingHandoffRequest('i-self')).toBeNull();
  });

  it('reports another instance asking for the lease', async () => {
    const { requestHandoff, pendingHandoffRequest } = await loadModule();
    requestHandoff('i-incoming');

    expect(pendingHandoffRequest('i-self')).toBe('i-incoming');
  });

  // Otherwise a request left behind by an instance that never arrived would ask
  // the holder to hand over to nobody, forever.
  it('ignores a request old enough to be abandoned', async () => {
    const { requestHandoff, pendingHandoffRequest, WRITE_LEASE_TUNING } =
      await loadModule();
    requestHandoff('i-incoming');

    const wellPast = Date.now() + WRITE_LEASE_TUNING.REQUEST_TTL_MS + 1_000;
    expect(pendingHandoffRequest('i-self', wellPast)).toBeNull();
  });

  it('clears the request once we have the lease it asked for', async () => {
    const { requestHandoff, tryAcquireWriteLease, stopWriteLease } =
      await loadModule();
    requestHandoff('i-self');

    tryAcquireWriteLease();

    expect(fs.existsSync(path.join(tmpDir, 'lease.request'))).toBe(false);
    stopWriteLease();
  });

  it('surfaces a pending handoff on the holder, for a stalled deploy', async () => {
    const {
      tryAcquireWriteLease,
      requestHandoff,
      writeLeaseStatus,
      stopWriteLease,
    } = await loadModule();
    tryAcquireWriteLease();

    requestHandoff('i-incoming');

    expect(writeLeaseStatus().handoffRequestedBy).toBe('i-incoming');
    stopWriteLease();
  });

  it('tolerates an unreadable request file', async () => {
    const { pendingHandoffRequest } = await loadModule();
    fs.writeFileSync(path.join(tmpDir, 'lease.request'), 'not json at all');

    expect(pendingHandoffRequest('i-self')).toBeNull();
  });
});

describe('release instruction from the host', () => {
  // Replaces SIGHUP, which does not reach node: the container's PID 1 is the
  // shell that backgrounds it, so `docker kill -s HUP` is delivered to the
  // shell. Verified on a deployed instance — the lease stayed held and the
  // handler never ran, leaving the instance out of the load balancer but still
  // the writer.
  it('is recognised when it names this instance', async () => {
    const { instructRelease, releaseInstructedForUs } = await loadModule();

    instructRelease('i-self');

    expect(releaseInstructedForUs('i-self')).toBe(true);
  });

  it('is ignored when it names a different instance', async () => {
    const { instructRelease, releaseInstructedForUs } = await loadModule();

    instructRelease('i-someone-else');

    expect(releaseInstructedForUs('i-self')).toBe(false);
  });

  it('is absent by default', async () => {
    const { releaseInstructedForUs } = await loadModule();
    expect(releaseInstructedForUs('i-self')).toBe(false);
  });

  it('makes the watcher drop the lease', async () => {
    const {
      startWriteLease,
      holdsWriteLease,
      instructRelease,
      stopWriteLease,
    } = await loadModule();
    await startWriteLease({ waitMs: 50, pollMs: 10 });
    expect(holdsWriteLease()).toBe(true);

    instructRelease('i-self');
    await waitFor(() => !holdsWriteLease());

    expect(holdsWriteLease()).toBe(false);
    stopWriteLease();
  });

  // The flaw in the first version of this fix, found on a deployed instance:
  // the loop that releases is also the loop that re-acquires, so it took the
  // lease straight back on the next tick and starved the replacement it had
  // just handed to.
  it('does not let the watcher re-acquire after standing down', async () => {
    const {
      startWriteLease,
      holdsWriteLease,
      instructRelease,
      stopWriteLease,
    } = await loadModule();
    await startWriteLease({ waitMs: 50, pollMs: 10 });
    instructRelease('i-self');
    await waitFor(() => !holdsWriteLease());
    expect(holdsWriteLease()).toBe(false);

    // Many further ticks; it must stay off the lease.
    await new Promise((r) => timers.push(setTimeout(r, 200)));

    expect(holdsWriteLease()).toBe(false);
    stopWriteLease();
  });

  // `mat-backend.sh` restarts the container in a loop, so an in-memory flag
  // would be forgotten and the instance would take the lease back on restart.
  it('keeps a restarted process off the lease', async () => {
    const { instructRelease } = await loadModule();
    instructRelease('i-self');

    // A fresh module load is a fresh process as far as this state is concerned.
    const restarted = await loadModule();

    expect(restarted.tryAcquireWriteLease()).toBe(false);
    expect(restarted.holdsWriteLease()).toBe(false);
    expect(restarted.writeLeaseStatus().detail).toMatch(/stood down/i);
  });

  // A deploy that rolls back must not strand this instance read-only for life.
  it('expires, so a rolled-back deploy recovers', async () => {
    const { instructRelease, releaseInstructedForUs, WRITE_LEASE_TUNING } =
      await loadModule();
    instructRelease('i-self');
    expect(releaseInstructedForUs('i-self')).toBe(true);

    const wellPast = Date.now() + WRITE_LEASE_TUNING.RELEASE_TTL_MS + 1_000;

    expect(releaseInstructedForUs('i-self', wellPast)).toBe(false);
  });
});

describe('startWriteLease', () => {
  it('acquires immediately when free and reports success', async () => {
    const { startWriteLease, holdsWriteLease, stopWriteLease } =
      await loadModule();

    await expect(startWriteLease({ waitMs: 50, pollMs: 10 })).resolves.toBe(
      true,
    );
    expect(holdsWriteLease()).toBe(true);
    stopWriteLease();
  });

  // Not fatal: the backend serves reads without the lease, which is what keeps
  // the deploy from deadlocking.
  it('gives up after the wait window without throwing, and posts a request', async () => {
    const { startWriteLease, holdsWriteLease, stopWriteLease } =
      await loadModule();
    const rival = rivalHolder();

    try {
      await expect(startWriteLease({ waitMs: 60, pollMs: 20 })).resolves.toBe(
        false,
      );
      expect(holdsWriteLease()).toBe(false);
      // The holder needs to know somebody is waiting, so it can drain early.
      expect(fs.existsSync(path.join(tmpDir, 'lease.request'))).toBe(true);
    } finally {
      stopWriteLease();
      rival.close();
    }
  });

  it('acquires on a later poll once the holder releases', async () => {
    const { startWriteLease, holdsWriteLease, stopWriteLease } =
      await loadModule();
    const rival = rivalHolder();
    // Handle kept so afterEach clears it: an uncleared timer fires after the
    // temp dir has been removed when the assertions below throw first.
    timers.push(setTimeout(() => rival.close(), 30));

    try {
      await expect(
        startWriteLease({ waitMs: 2_000, pollMs: 10 }),
      ).resolves.toBe(true);
      expect(holdsWriteLease()).toBe(true);
    } finally {
      stopWriteLease();
    }
  });
});

// `whenWriteLeaseAcquired` is one-shot *and* immediate when the lease is already
// held. Both halves matter to callers: the SIGHUP path re-registers
// `seedAndSchedule` after the settling window and relies on it running straight
// away when the lease turned out not to have moved, and the registry's index
// retry relies on it *not* re-firing, which is why a failed retry has to
// register a new callback.
describe('whenWriteLeaseAcquired', () => {
  it('runs immediately when the lease is already held', async () => {
    const { whenWriteLeaseAcquired, tryAcquireWriteLease, stopWriteLease } =
      await loadModule();
    try {
      expect(tryAcquireWriteLease()).toBe(true);
      const ran: string[] = [];
      whenWriteLeaseAcquired(() => ran.push('now'));
      // Synchronously, not on a later tick or a later acquisition.
      expect(ran).toEqual(['now']);
    } finally {
      stopWriteLease();
    }
  });

  it('catches a throwing callback on the lease-held path', async () => {
    const { whenWriteLeaseAcquired, tryAcquireWriteLease, stopWriteLease } =
      await loadModule();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(tryAcquireWriteLease()).toBe(true);
      // Must not propagate: callers register this during boot, where a throw
      // would abort startup.
      expect(() =>
        whenWriteLeaseAcquired(() => {
          throw new Error('boom');
        }),
      ).not.toThrow();
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
      stopWriteLease();
    }
  });

  it('runs a deferred callback once, not on every acquisition', async () => {
    const {
      whenWriteLeaseAcquired,
      tryAcquireWriteLease,
      releaseWriteLease,
      stopWriteLease,
    } = await loadModule();
    const rival = rivalHolder();
    let runs = 0;
    try {
      // Not held, so the callback is queued rather than run.
      expect(tryAcquireWriteLease()).toBe(false);
      whenWriteLeaseAcquired(() => {
        runs += 1;
      });
      expect(runs).toBe(0);

      rival.close();
      expect(tryAcquireWriteLease()).toBe(true);
      expect(runs).toBe(1);

      // A release and a second acquisition must not re-run it.
      releaseWriteLease();
      expect(tryAcquireWriteLease()).toBe(true);
      expect(runs).toBe(1);
    } finally {
      stopWriteLease();
    }
  });
});

// A stood-down instance must never ask the holder to hand the lease back. The
// release instruction has its own TTL so a stale file cannot lock a deployment
// out of its lease forever, but that expiry used to let the outgoing instance
// start bidding again — draining the replacement it had just handed over to,
// which then stands down, which hands back, and so on.
describe('standing down is sticky', () => {
  it('does not request a handoff after the release instruction expires', async () => {
    const {
      startWriteLease,
      instructRelease,
      instanceIdentity,
      holdsWriteLease,
      stopWriteLease,
      WRITE_LEASE_PATHS,
    } = await loadModule();
    const rival = rivalHolder();

    try {
      // Stood down by the host while the rival holds the lease.
      instructRelease(instanceIdentity());
      await startWriteLease({ waitMs: 30, pollMs: 10 });
      expect(holdsWriteLease()).toBe(false);
      expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(false);

      // The instruction ages out, as it is designed to.
      fs.rmSync(WRITE_LEASE_PATHS.releasePath(), { force: true });

      // A second attempt must not post a request *at all*. Asserted on the log
      // rather than only on the file: the give-up path also withdraws a request
      // it posted, so an absent file alone cannot tell "never asked" from
      // "asked and took it back" — and the difference matters, because a
      // request that exists even briefly can be acted on by the holder's
      // host-side drain.
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await startWriteLease({ waitMs: 30, pollMs: 10 });
        expect(holdsWriteLease()).toBe(false);
        expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(false);
        expect(
          log.mock.calls
            .map((c) => String(c[0]))
            .some((line) => line.includes('without requesting a handoff')),
        ).toBe(true);
      } finally {
        log.mockRestore();
      }
    } finally {
      rival.close();
      stopWriteLease();
    }
  });

  it('still takes a lease that is simply free', async () => {
    const {
      startWriteLease,
      instructRelease,
      instanceIdentity,
      holdsWriteLease,
      stopWriteLease,
      WRITE_LEASE_PATHS,
    } = await loadModule();

    // Created before the try, and tracked by `rivalHolder` itself, so
    // `afterEach` closes it however this test exits.
    const rival = rivalHolder();
    try {
      instructRelease(instanceIdentity());
      await startWriteLease({ waitMs: 30, pollMs: 10 });
      expect(holdsWriteLease()).toBe(false);

      // Isolating *why*: with the instruction gone but the rival still holding
      // it, the lease must still be refused — otherwise the next step would
      // pass because the stand-down lapsed rather than because the lease became
      // free, and the test would not distinguish the two.
      fs.rmSync(WRITE_LEASE_PATHS.releasePath(), { force: true });
      fs.rmSync(WRITE_LEASE_PATHS.releasedPath(), { force: true });
      await startWriteLease({ waitMs: 30, pollMs: 10 });
      expect(holdsWriteLease()).toBe(false);

      // Now nobody holds it: standing down must not mean refusing a lease
      // nobody else wants, or a rolled-back deploy would leave the deployment
      // with no writer at all.
      rival.close();
      await startWriteLease({ waitMs: 500, pollMs: 10 });
      expect(holdsWriteLease()).toBe(true);
    } finally {
      stopWriteLease();
    }
  });
});

// The ROLLBACK is what drops the fcntl lock, not the later `close()`. While
// `state.db` stayed set across that window, `holdsWriteLease()` reported true
// after the lock had gone, so another module could start a write believing it
// was protected.
describe('releaseWriteLease', () => {
  it('stops reporting the lease as held as soon as the lock is gone', async () => {
    const {
      tryAcquireWriteLease,
      releaseWriteLease,
      holdsWriteLease,
      writeLeaseStatus,
      stopWriteLease,
    } = await loadModule();
    try {
      expect(tryAcquireWriteLease()).toBe(true);
      releaseWriteLease();
      expect(holdsWriteLease()).toBe(false);
      expect(writeLeaseStatus().heldSince).toBeNull();

      // And the lock really is free: another connection can take it.
      const other = rivalHolder();
      other.close();
    } finally {
      stopWriteLease();
    }
  });
});

// A bid that has aged past REQUEST_TTL_MS is ignored by the holder, so leaving
// it on disk is no better than having none — the holder is never asked to drain
// again and the waiter has to wait for the ASG to terminate it. The watcher has
// to treat an expired request as absent, not just a missing one.
describe('the watcher refreshes a stale bid', () => {
  it('re-posts a request that has aged out while still waiting', async () => {
    const {
      startWriteLease,
      stopWriteLease,
      pendingHandoffRequest,
      instanceIdentity,
      WRITE_LEASE_PATHS,
      WRITE_LEASE_TUNING,
    } = await loadModule();
    const rival = rivalHolder();

    try {
      // Bids, times out, and keeps watching — the request stays on disk.
      await startWriteLease({ waitMs: 30, pollMs: 10 });
      const requestPath = WRITE_LEASE_PATHS.requestPath();
      expect(fs.existsSync(requestPath)).toBe(true);

      // Age it past the TTL. A holder would now ignore it.
      const stale = new Date(
        Date.now() - WRITE_LEASE_TUNING.REQUEST_TTL_MS - 60_000,
      ).toISOString();
      fs.writeFileSync(
        requestPath,
        JSON.stringify({ requester: instanceIdentity(), at: stale }, null, 2),
      );
      expect(pendingHandoffRequest('someone-else')).toBeNull();

      // Polled rather than slept, for the same reason.
      await waitFor(
        () => pendingHandoffRequest('someone-else') === instanceIdentity(),
      );
      expect(pendingHandoffRequest('someone-else')).toBe(instanceIdentity());
    } finally {
      rival.close();
      stopWriteLease();
    }
  });
});

// The handoff script reads this file as positive evidence that the backend has
// stopped being the writer. Absence proves nothing — a holder can legitimately
// have no owner sentinel, because the write that creates it can fail — so
// without an explicit ack the script could conclude a release that never
// happened and strand a deregistered instance that is still the writer.
describe('release acknowledgement', () => {
  it('is written when the host instructs a release, and names this instance', async () => {
    const {
      startWriteLease,
      stopWriteLease,
      instructRelease,
      instanceIdentity,
      holdsWriteLease,
      WRITE_LEASE_PATHS,
    } = await loadModule();

    try {
      await expect(startWriteLease({ waitMs: 200, pollMs: 10 })).resolves.toBe(
        true,
      );
      expect(holdsWriteLease()).toBe(true);
      const ack = WRITE_LEASE_PATHS.releasedPath();
      expect(fs.existsSync(ack)).toBe(false);

      instructRelease(instanceIdentity());
      // Polled, not slept: a fixed delay makes this fail on a loaded CI worker
      // even when the code is correct.
      await waitFor(() => !holdsWriteLease() && fs.existsSync(ack));

      expect(holdsWriteLease()).toBe(false);
      expect(JSON.parse(fs.readFileSync(ack, 'utf-8')).instance).toBe(
        instanceIdentity(),
      );
    } finally {
      stopWriteLease();
    }
  });

  // The stand-down has to outlive the release instruction (so a container
  // restart inside a handoff cannot bid again) but not outlive the recovery the
  // instruction's own TTL provides: after a rolled-back deploy this instance
  // stays in service, and a permanent stand-down means its writes are refused
  // until the replacement dies.
  it('stops standing the instance down once the record has aged out', async () => {
    const {
      startWriteLease,
      stopWriteLease,
      instanceIdentity,
      WRITE_LEASE_PATHS,
      WRITE_LEASE_TUNING,
    } = await loadModule();
    const rival = rivalHolder();

    try {
      // A recorded stand-down, well past its window.
      const longAgo = new Date(
        Date.now() - WRITE_LEASE_TUNING.STAND_DOWN_TTL_MS - 60_000,
      ).toISOString();
      fs.writeFileSync(
        WRITE_LEASE_PATHS.releasedPath(),
        JSON.stringify({ instance: instanceIdentity(), at: longAgo }),
      );

      await startWriteLease({ waitMs: 30, pollMs: 10 });

      // Bidding again, which is what lets a rolled-back deploy recover.
      expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(true);
    } finally {
      rival.close();
      stopWriteLease();
    }
  });

  // The watcher must not re-stamp the in-memory record on every poll. Doing so
  // moved the window forward 5s at a time, so it never expired while the
  // process ran — and the recovery the TTL exists for could never happen.
  // Observable without waiting out the real hour: remove the *file* after some
  // polls and see whether the instance bids again. If the watcher had stamped
  // the in-memory copy, it would not.
  it('does not refresh the stand-down window on every poll', async () => {
    const {
      startWriteLease,
      stopWriteLease,
      instanceIdentity,
      WRITE_LEASE_PATHS,
    } = await loadModule();
    const rival = rivalHolder();

    try {
      // A recorded stand-down, freshly dated, with no live instruction.
      fs.writeFileSync(
        WRITE_LEASE_PATHS.releasedPath(),
        JSON.stringify({
          instance: instanceIdentity(),
          at: new Date().toISOString(),
        }),
      );
      await startWriteLease({ waitMs: 30, pollMs: 10 });
      expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(false);

      // Several watcher polls go by while the record stands.
      await new Promise((r) => timers.push(setTimeout(r, 60)));

      // The record goes. Nothing in memory should be standing this instance
      // down any more, so the watcher must start bidding again.
      fs.rmSync(WRITE_LEASE_PATHS.releasedPath(), { force: true });
      await waitFor(() => fs.existsSync(WRITE_LEASE_PATHS.requestPath()));
      expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(true);
    } finally {
      rival.close();
      stopWriteLease();
    }
  });

  // An undated or unparseable acknowledgement reads as *expired*, exactly as an
  // undated release instruction does. The alternative is a stand-down with no
  // bound at all, which is what the TTL exists to remove: a corrupt file naming
  // this instance would block its handoff requests for the life of the process.
  it('does not stand the instance down on an undated acknowledgement', async () => {
    const {
      startWriteLease,
      stopWriteLease,
      instanceIdentity,
      WRITE_LEASE_PATHS,
    } = await loadModule();
    const rival = rivalHolder();

    try {
      fs.writeFileSync(
        WRITE_LEASE_PATHS.releasedPath(),
        JSON.stringify({ instance: instanceIdentity() }),
      );

      await startWriteLease({ waitMs: 30, pollMs: 10 });

      // Bidding, because nothing bounded says otherwise.
      expect(fs.existsSync(WRITE_LEASE_PATHS.requestPath())).toBe(true);
    } finally {
      rival.close();
      stopWriteLease();
    }
  });

  it('is cleared again when this instance becomes the writer', async () => {
    const {
      tryAcquireWriteLease,
      stopWriteLease,
      instanceIdentity,
      WRITE_LEASE_PATHS,
    } = await loadModule();
    const ack = WRITE_LEASE_PATHS.releasedPath();
    // A leftover ack from an earlier episode must not let a later handoff
    // conclude this instance has already let go.
    fs.writeFileSync(
      ack,
      JSON.stringify({ instance: instanceIdentity(), at: 'then' }),
    );

    try {
      expect(tryAcquireWriteLease()).toBe(true);
      expect(fs.existsSync(ack)).toBe(false);
    } finally {
      stopWriteLease();
    }
  });
});
