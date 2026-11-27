/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';

import { AppRouter, appRouter } from './router.js';
import {
  BACKEND_PORT,
  IS_AWS_DEPLOYMENT,
  MAT_PROXY_MODE,
  matDataPath,
} from ':mat/common';
import {
  CreateHTTPContextOptions,
  createHTTPServer,
} from '@trpc/server/adapters/standalone';
import {
  CreateWSSContextFnOptions,
  applyWSSHandler,
} from '@trpc/server/adapters/ws';
import {
  discoverEngineTasks,
  rehydrateRegistryDimensions,
} from './procedures/engines.js';
import {
  reconcileManagedEngineVersions,
  relaunchRegisteredEngines,
} from './services/container-manager.js';
import {
  startProxyProcess,
  writeDynamicConfig,
} from './services/proxy-process.js';

import { IMiddlewareContext } from './middleware/index.js';
import { installCrashGuard } from './crash-guard.js';
import { assertDataDirIsLockable } from './services/sqlite/data-dir-mode.js';
import {
  startSnapshotSchedule,
  type SnapshotSchedule,
} from './services/sqlite/snapshot.js';
import { getPermissionDatabase } from './services/permissions/db.js';
import { getRegistryDatabase } from './services/resource-registry/db.js';
import { getResourceRegistryStore } from './services/resource-registry/index.js';
import {
  holdsWriteLease,
  releaseWriteLease,
  startWriteLease,
  stopWriteLease,
  whenWriteLeaseAcquired,
  writeLeaseStatus,
} from './services/sqlite/write-lease.js';
import { WebSocketServer } from 'ws';
import cors from 'cors';
import { ensureCoreEngineRegistered } from './services/core-engine.js';
import { ensureStarterRoleTemplates, ensureSystemRoles } from './authz/seed.js';
import { taskManager } from './procedures/task-definitions/task-definitions.js';
import { startTraefik } from './services/docker-client.js';
import {
  ENGINE_AUTHZ_PATH,
  handleEngineAuthz,
} from './middleware/engine-authz.js';

// Before anything else does async work: log every unhandled fault with its
// stack, so the faulting path is findable. A stray *rejection* must not take the
// platform (and every in-flight migration) down with it; an uncaught *exception*
// still exits, so systemd restarts us rather than leaving a process that faulted
// during startup alive and never listening. See crash-guard.ts.
const crashGuard = installCrashGuard();

// Before any database is opened: if the data directory is shared storage whose
// mount handles file locks on the client rather than the NFS server, the write
// lease cannot do its job and two instances would write concurrently — which is
// what corrupted the permission database. Refuse to start rather than run in a
// configuration whose guarantee is silently absent.
assertDataDirIsLockable();

if (!IS_AWS_DEPLOYMENT && !process.env.KIRO_API_KEY) {
  try {
    const key = fs.readFileSync(matDataPath('kiro-api-key'), 'utf-8').trim();
    if (key) {
      process.env.KIRO_API_KEY = key;
    }
  } catch {
    // Credentials file may not exist — ignore
  }
}

const createContext = (
  opts: CreateHTTPContextOptions | CreateWSSContextFnOptions,
): IMiddlewareContext => {
  return {
    logger: undefined,
    metrics: undefined,
    tracer: undefined,
    request: 'req' in opts ? opts.req : undefined,
    response: 'res' in opts ? opts.res : undefined,
    authenticatedUser: undefined,
  } as IMiddlewareContext;
};

/**
 * The gateway's authorization endpoint sits in front of tRPC rather than inside it: Traefik
 * calls it with the *original* request's headers, and it answers with a status rather than a
 * tRPC payload. See middleware/engine-authz.ts for why browser→engine traffic needs it.
 */
const withEngineAuthz = (
  req: Parameters<ReturnType<typeof cors>>[0] & { url?: string },
  res: Parameters<ReturnType<typeof cors>>[1],
  next: () => void,
) => {
  if ((req.url ?? '').startsWith(ENGINE_AUTHZ_PATH)) {
    void handleEngineAuthz(req as never, res as never);
    return;
  }
  cors()(req, res, next);
};

const server = createHTTPServer({
  router: appRouter,
  middleware: withEngineAuthz as never,
  createContext,
  basePath: '/api/',
});
// Above the ALB idle timeout (300 s), see infra network.ts.
server.keepAliveTimeout = 330_000;

const wss = new WebSocketServer({
  server,
  path: '/wss',
});
applyWSSHandler<AppRouter>({
  wss,
  router: appRouter,
  createContext,
  keepAlive: { enabled: true },
});

if (MAT_PROXY_MODE === 'traefik-host') {
  startTraefik()
    .then(() => console.log('Traefik reverse proxy is ready'))
    .catch((e) => console.error('Failed to start Traefik reverse proxy', e));
} else if (MAT_PROXY_MODE === 'traefik-process') {
  startProxyProcess()
    .then(() => console.log('In-container Traefik reverse proxy is ready'))
    .catch((e) =>
      console.error('Failed to start in-container reverse proxy', e),
    );
}

// Only once we are actually accepting connections does "log a stray rejection
// and keep serving" become the right trade — before that, a rejected bootstrap
// promise must exit so systemd restarts us instead of leaving a process that
// never listens. See crash-guard.ts.
server.listen(BACKEND_PORT, () => crashGuard.markStarted());

console.log(`TRPC server listening on port ${BACKEND_PORT}`);

/**
 * Everything that *writes* to a platform database waits for the write lease.
 *
 * On shared storage (EFS mode) two instances overlap for minutes during a
 * deploy, and only the lease holder may write — the stores open read-only
 * otherwise, so these calls would fail rather than corrupt anything.
 *
 * Registered through `whenWriteLeaseAcquired` rather than run behind an `if`:
 * a replacement normally boots *without* the lease and becomes the writer
 * minutes later, so skipping this work at boot would mean an instance that
 * never reconciles code-owned roles, never rehydrates registry dimensions and
 * never takes a snapshot. A release that adds a role would then never upgrade
 * in place.
 *
 * Reads are already serving by this point: `server.listen` is above, and the
 * health check does not wait for the lease. See
 * `services/sqlite/write-lease.ts`.
 */
/** Attempts at reconciling the code-owned roles before giving up. */
const ROLE_SEED_ATTEMPTS = 5;
const ROLE_SEED_RETRY_MS = 10_000;

let snapshotSchedule: SnapshotSchedule | undefined;
/**
 * Pending role-reconciliation retry, tracked so releasing the lease cancels it.
 * A retry that fired after the lease was gone would write without holding it —
 * which is the whole thing this change exists to stop.
 */
let roleRetryTimer: NodeJS.Timeout | undefined;

/** Cancel work that must not outlive this instance's hold on the lease. */
function stopLeaseBoundWork(): void {
  snapshotSchedule?.stop();
  snapshotSchedule = undefined;
  if (roleRetryTimer) clearTimeout(roleRetryTimer);
  roleRetryTimer = undefined;
  // The registry's deferred index retry is lease-bound too: fired after the
  // lease has gone it would attempt a write, log a read-only failure and burn
  // an attempt for nothing.
  try {
    getResourceRegistryStore().stopIndexRetries();
  } catch (error) {
    console.error('[Boot] Could not cancel pending index retries:', error);
  }
}
/**
 * Set by the signal handlers below. Checked by `seedAndSchedule` because the
 * lease can be *acquired* after shutdown has begun — the wait loop is
 * asynchronous — and seeding or starting a snapshot schedule at that point
 * would write after the lease was released and leave a schedule nothing stops.
 */
let shuttingDown = false;

/**
 * True while a `whenWriteLeaseAcquired(seedAndSchedule)` registration is queued
 * and has not run yet.
 *
 * The SIGHUP path re-registers so a later reacquisition restarts the snapshot
 * schedule. If the signal arrives *before* this instance ever took the lease,
 * the boot registration is still pending, and registering again would simply
 * run `seedAndSchedule` twice on acquisition — idempotent, but duplicated work
 * and duplicated logs at the noisiest moment.
 */
let seedRegistrationPending = false;

function registerSeedAndSchedule(): void {
  if (seedRegistrationPending) return;
  seedRegistrationPending = true;
  whenWriteLeaseAcquired(() => {
    seedRegistrationPending = false;
    try {
      seedAndSchedule();
    } catch (error) {
      // `whenWriteLeaseAcquired` catches too, on both of its paths; this keeps
      // the boot-specific message that names what failed.
      console.error('[Boot] Schema seed failed:', error);
    }
  });
}

function seedAndSchedule(): void {
  if (shuttingDown) {
    console.log('[Boot] Shutting down; not seeding or scheduling snapshots');
    return;
  }

  // Idempotent: the lease can be lost (SIGHUP) and reacquired, which fires this
  // callback again. Without stopping the previous work first, handles would be
  // overwritten, timers leaked, and snapshots taken twice.
  stopLeaseBoundWork();

  // Each step is isolated, so a transient SQLite failure in one does not stop
  // the others — in particular it must not stop snapshots from starting, since
  // this callback does not run again unless the lease moves.
  //
  // Reconcile the code-owned predefined system roles into the permission
  // database, so a release that adds a role or a permission upgrades in place
  // (R8). Retried with a backoff rather than logged once: because the callback
  // does not run again unless the lease moves, a transient SQLite error here
  // used to leave the predefined roles behind this build until a restart.
  const reconcileRoles = (attempt = 1): void => {
    try {
      ensureSystemRoles();
      if (attempt > 1) {
        console.log(`[Boot] Reconciled system roles on attempt ${attempt}`);
      }
    } catch (error) {
      if (attempt >= ROLE_SEED_ATTEMPTS) {
        console.error(
          `[Boot] Could not reconcile system roles after ${attempt} attempts; ` +
            `predefined roles may be behind this build:`,
          error,
        );
        return;
      }
      console.warn(
        `[Boot] Could not reconcile system roles (attempt ${attempt}); retrying:`,
        error,
      );
      roleRetryTimer = setTimeout(() => {
        roleRetryTimer = undefined;
        // Re-checked at the point of use, not just at entry: by the time a
        // retry fires the lease may have been released (SIGHUP) or shutdown
        // begun, and writing then is exactly what must not happen.
        if (shuttingDown || !holdsWriteLease()) {
          console.warn(
            '[Boot] Skipping a system-role retry: no longer the writer',
          );
          return;
        }
        reconcileRoles(attempt + 1);
      }, ROLE_SEED_RETRY_MS * attempt);
      roleRetryTimer.unref?.();
    }
  };
  reconcileRoles();

  // Give an installation with no migration role templates the starter ones, so the
  // create-migration form has something to offer and a new migration gets more than
  // its owner's role. Once they exist they are the operator's to curate — unlike the
  // roles above, they are never restored or overwritten.
  //
  // Deferred while no engine task has been discovered: the database starter template is
  // built around the database engine's tasks, and at this point in boot the engines are
  // usually not up. The first read of the templates seeds them instead.
  //
  // Caught rather than discarded: a rejection here (the store going read-only on a
  // lease loss, say) would otherwise surface as an unhandled rejection and reach the
  // crash guard.
  // Wrapped as well as `.catch`-ed: a *synchronous* throw from the call itself
  // would escape the promise chain and skip the snapshot schedule below, which
  // contradicts the per-step isolation this block promises.
  try {
    void ensureStarterRoleTemplates({
      deferWhileNoTasksKnown: true,
      listTaskDefinitions: () => taskManager.listTasks(),
      // Re-checked after task discovery, which is what this call waits on: the
      // lease can have moved, or shutdown begun, by the time it resumes.
      shouldProceed: () => holdsWriteLease() && !shuttingDown,
    }).catch((error) =>
      console.error('[Boot] Could not seed starter role templates:', error),
    );
  } catch (error) {
    console.error('[Boot] Could not seed starter role templates:', error);
  }

  // Index retries that `stopLeaseBoundWork` put aside. This is the point at
  // which they can actually run — and the only point at which re-queuing them
  // cannot immediately undo a stop, since that runs while the lease is still
  // held.
  try {
    getResourceRegistryStore().resumeIndexRetries();
  } catch (error) {
    console.error('[Boot] Could not resume dimension-index retries:', error);
  }

  // Consistent, restorable copies of both databases. The schedule itself also
  // re-checks the lease on every tick, so it stops producing snapshots if this
  // instance stops being the writer.
  snapshotSchedule = startSnapshotSchedule([
    { label: 'permissions', database: getPermissionDatabase },
    { label: 'resource-registry', database: getRegistryDatabase },
  ]);
}

// Reload declared registry dimensions from persisted engine records so they
// survive a backend restart ahead of any re-discovery.
//
// Deliberately NOT behind the write lease: the declaration it restores is
// in-memory, and only the expression indexes it then tries to create touch the
// database (a query optimisation that tolerates an unavailable or read-only
// store). A replacement without the lease serves reads for minutes and its
// health check passes, so traffic reaches it — it needs its dimensions.
//
// This cannot write to the shared database before the lease is taken, and that
// is enforced rather than assumed: on shared storage `openWritable()` in
// versioned-database.ts *is* `holdsWriteLease()`, so the connection is opened
// read-only and the index DDL fails with `SQLITE_READONLY`, which
// `registerEngineDimensions` defers to `queueIndexRetry`. The regression test
// `store-write-lease.test.ts` ("writes once the lease is acquired, even though
// it first ran read-only") pins that behaviour.
try {
  rehydrateRegistryDimensions();
} catch (error) {
  console.error('[Boot] Could not rehydrate registry dimensions:', error);
}

/**
 * Registered before the await, not after: if `startWriteLease()` rejects, the
 * await throws and a registration placed below it would never happen — leaving
 * an instance that later becomes the writer with no seeded roles and no
 * snapshots.
 */
registerSeedAndSchedule();

void startWriteLease()
  .then((held) => {
    if (!held) {
      console.warn(
        '[Boot] Write lease not held yet; schema seed and snapshots are ' +
          'deferred until this instance becomes the writer.',
      );
    }
  })
  .catch((error) =>
    console.error('[Boot] Write lease acquisition failed:', error),
  );

// Give up the lease on an orderly stop so the replacement can take it without
// waiting out the NFS lock lease (~85s). A hard kill is covered too, just more
// slowly: the kernel drops the lock when the process dies, and the NFS server
// drops it when the instance does.
// How long to wait for in-flight work before exiting regardless.
const SHUTDOWN_GRACE_MS = 15_000;
/**
 * How long SIGHUP pauses before releasing the lease.
 *
 * Deliberately *not* called a drain: nothing here counts in-flight writes, so
 * this is a fixed settling pause and a long write can still be running when the
 * lease goes. That is tolerable rather than ignored — on shared storage the
 * databases are in a rollback journal, so an overlapping writer contends on
 * SQLite's own file locks (`SQLITE_BUSY`, retried) instead of corrupting
 * anything. The lease removes the contention; it is not what makes the overlap
 * safe. The pause only reduces the churn.
 * Short, because the host has already deregistered this instance by the time it
 * signals, so only requests already running can still be writing.
 */
const SIGHUP_SETTLE_MS = 5_000;

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  // `on`, not `once`: with `once` a second signal fell through to Node's
  // default handler and killed the process without releasing the lease, which
  // also made the `shuttingDown` guard below dead code. Now repeat signals are
  // absorbed by that guard instead.
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;

    let finished = false;
    const finish = () => {
      // Guarded: `server.close()`'s callback also fires on error, and the grace
      // timer below can fire too, so this runs at most once.
      if (finished) return;
      finished = true;
      // Released only after in-flight requests have finished: giving the lease
      // up while a write is still running would let the replacement start
      // writing alongside us, which is the concurrency this whole change exists
      // to prevent.
      //
      // Guarded so the exit always happens: a throw here used to leave the
      // process alive with its listener closed, and the grace timer could not
      // rescue it because `finished` was already set.
      try {
        stopWriteLease();
      } catch (error) {
        console.error('[Shutdown] Error releasing the write lease:', error);
      }
      process.exit(0);
    };

    // Guarded on its own: `shuttingDown` is already true and repeat signals
    // return early, so a throw escaping here left the process alive with the
    // lease held, `finish` never defined on any path and no grace timer — the
    // one shape of shutdown bug nothing else can rescue.
    try {
      stopLeaseBoundWork();
    } catch (error) {
      console.error('[Shutdown] Error stopping lease-bound work:', error);
    }
    try {
      // Existing sockets are terminated, not just the listener closed: an open
      // WebSocket keeps `server.close()` from ever completing, so a shutdown
      // with any connected client would always burn the full grace period and
      // then release the lease from the timeout instead of after the drain.
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.close(finish);
    } catch {
      finish();
      return;
    }
    // A connection that refuses to close must not keep the lease held forever.
    setTimeout(finish, SHUTDOWN_GRACE_MS).unref?.();
  });
}

// SIGHUP means "stop being the writer, but keep serving". The host's handoff
// unit sends it once this instance has left the load balancer, so the
// replacement can take the lease immediately instead of waiting out the
// deregistration delay. Reads continue; the stores notice the lease is gone and
// reopen read-only by themselves.
let sighupPending = false;
process.on('SIGHUP', () => {
  // Guarded: each signal used to schedule another release timer, so a second
  // SIGHUP — or one arriving after the lease was legitimately reacquired —
  // could release a lease somebody else now depends on.
  if (sighupPending || shuttingDown) return;
  sighupPending = true;
  console.log(
    '[WriteLease] SIGHUP: stopping lease-bound work, pausing ' +
      `${SIGHUP_SETTLE_MS}ms, then releasing the write lease and continuing ` +
      'to serve reads',
  );
  // Lease-bound work is stopped first, which *is* exact: it cancels the
  // snapshot schedule and the role-reconcile retry, so neither starts a new
  // write after this point. The pause that follows is only a settling delay for
  // writes already in flight — see SIGHUP_SETTLE_MS.
  //
  // Guarded like the shutdown path's identical call: a throw here would be
  // uncaught in a signal handler, and `sighupPending` would stay true, so every
  // later SIGHUP was ignored and the handoff could never release the lease.
  try {
    stopLeaseBoundWork();
  } catch (error) {
    console.error('[WriteLease] Error stopping lease-bound work:', error);
  }
  // The lease identity at signal time. The watcher can reacquire the lease
  // inside the settling window — the request this handoff answers may have been
  // withdrawn, or the replacement may have died — and the timer would then
  // release a lease that was *freshly* taken, with no handoff asking for it.
  const heldSinceAtSignal = writeLeaseStatus().heldSince;
  setTimeout(() => {
    sighupPending = false;
    if (shuttingDown) return;
    const now = writeLeaseStatus().heldSince;
    if (now !== heldSinceAtSignal) {
      console.log(
        '[WriteLease] SIGHUP: the lease moved during the settling window ' +
          `(was ${heldSinceAtSignal ?? 'unheld'}, now ${now ?? 'unheld'}); ` +
          'not releasing',
      );
      // Re-registered for the same reason as below: `stopLeaseBoundWork` above
      // cancelled the snapshot schedule, and this instance is still the writer.
      registerSeedAndSchedule();
      return;
    }
    // Guarded so the re-registration below always happens: a throw here left
    // the instance serving reads with no post-acquire work registered, so a
    // later reacquisition never restarted snapshots or role reconciliation.
    try {
      releaseWriteLease();
      console.log('[WriteLease] released after the settling pause');
    } catch (error) {
      console.error(
        '[WriteLease] Error releasing after the settling pause:',
        error,
      );
    }
    // Re-registered because the post-acquire callbacks are one-shot: they were
    // spliced off when this instance first took the lease, so without this a
    // later reacquisition (the replacement fails, the deploy rolls back) would
    // never restart the snapshot schedule or re-reconcile the roles.
    registerSeedAndSchedule();
  }, SIGHUP_SETTLE_MS).unref?.();
});

// Repoint deploy-managed engines at the images this deployment ships before
// relaunching, so the relaunch below pulls the current build rather than the
// build-specific tag the engine was first registered against.
reconcileManagedEngineVersions();

relaunchRegisteredEngines()
  .then((engineIds) => {
    for (const engineId of engineIds) {
      discoverEngineTasks(engineId).catch((error) => {
        console.error(
          `[TaskDiscovery] Background task discovery failed for engine ${engineId}:`,
          error,
        );
      });
    }
  })
  .catch((error) => {
    console.error('[Engine] Failed to relaunch registered engines:', error);
  })
  .finally(() => {
    ensureCoreEngineRegistered().catch((error) =>
      console.error('[Engine] Failed to register the core engine:', error),
    );
    // Engines get fresh host ports on each relaunch — regenerate the proxy's
    // dynamic config so its routes point at the new ports.
    if (MAT_PROXY_MODE === 'traefik-process') {
      writeDynamicConfig().catch((e) =>
        console.error('Failed to regenerate proxy dynamic config', e),
      );
    }
  });
