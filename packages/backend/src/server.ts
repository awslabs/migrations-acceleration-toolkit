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
import { startSnapshotSchedule } from './services/sqlite/snapshot.js';
import { getPermissionDatabase } from './services/permissions/db.js';
import { getRegistryDatabase } from './services/resource-registry/db.js';
import {
  releaseWriteLease,
  startWriteLease,
  stopWriteLease,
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

const wss = new WebSocketServer({
  server,
  path: '/wss',
});
applyWSSHandler<AppRouter>({
  wss,
  router: appRouter,
  createContext,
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
 * otherwise, so these calls would fail rather than corrupt anything. Running
 * them behind the lease means a replacement does its schema and seed work once
 * it is genuinely the writer, instead of racing the instance it is replacing.
 *
 * Reads are already serving by this point: `server.listen` is above, and the
 * health check does not wait for the lease. See
 * `services/sqlite/write-lease.ts`.
 */
async function bootstrapDatabaseWrites(): Promise<void> {
  const held = await startWriteLease();
  if (!held) {
    console.warn(
      '[Boot] Write lease not held; skipping schema seed. It will run once the ' +
        'lease is acquired and this instance becomes the writer.',
    );
    return;
  }

  // Reload declared registry dimensions from persisted engine records so they
  // survive a backend restart ahead of any re-discovery.
  rehydrateRegistryDimensions();

  // Reconcile the code-owned predefined system roles into the permission database,
  // so a release that adds a role or a permission upgrades in place (R8).
  ensureSystemRoles();

  // Give an installation with no migration role templates the starter ones, so the
  // create-migration form has something to offer and a new migration gets more than
  // its owner's role. Once they exist they are the operator's to curate — unlike the
  // roles above, they are never restored or overwritten.
  //
  // Deferred while no engine task has been discovered: the database starter template is
  // built around the database engine's tasks, and at this point in boot the engines are
  // usually not up. The first read of the templates seeds them instead.
  void ensureStarterRoleTemplates({
    deferWhileNoTasksKnown: true,
    listTaskDefinitions: () => taskManager.listTasks(),
  });

  // Consistent, restorable copies of both databases. Only the lease holder
  // takes them, so a deploy does not produce two snapshots of the same moment.
  startSnapshotSchedule([
    { label: 'permissions', database: getPermissionDatabase },
    { label: 'resource-registry', database: getRegistryDatabase },
  ]);
}

void bootstrapDatabaseWrites().catch((error) =>
  console.error('[Boot] Database bootstrap failed:', error),
);

// Give up the lease on an orderly stop so the replacement can take it without
// waiting out the NFS lock lease (~85s). A hard kill is covered too, just more
// slowly: the kernel drops the lock when the process dies, and the NFS server
// drops it when the instance does.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    stopWriteLease();
    process.exit(0);
  });
}

// SIGHUP means "stop being the writer, but keep serving". The host's handoff
// unit sends it once this instance has left the load balancer, so the
// replacement can take the lease immediately instead of waiting out the
// deregistration delay. Reads continue; the stores notice the lease is gone and
// reopen read-only by themselves.
process.on('SIGHUP', () => {
  console.log(
    '[WriteLease] SIGHUP: releasing the write lease, continuing to serve reads',
  );
  releaseWriteLease();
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
