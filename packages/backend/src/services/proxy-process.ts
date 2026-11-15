/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * In-dev-container Traefik reverse proxy (`traefik-process` mode).
 *
 * Instead of running Traefik as a container on the host Docker daemon (see
 * `startTraefik` in docker-client.ts), this runs the baked Traefik binary as a
 * child process inside the dev container. It exposes a single unified entrypoint
 * that fronts the frontend, backend (API + WSS), kiro-agent, and every engine —
 * so the browser reaches the whole app through one (random) host port and
 * multiple MAT instances can run on one host simultaneously.
 *
 * Because the dev container uses docker-outside-of-docker, engine containers run
 * on the host daemon; Traefik reaches them via `host.docker.internal:<hostPort>`
 * through a file-provider dynamic config that is regenerated whenever engines
 * start or stop.
 */
import * as fs from 'fs';

import {
  BACKEND_PORT,
  IN_CONTAINER_PROXY_PORT,
  KIRO_AGENT_PORT,
  atomicWriteFileSync,
  matDataPath,
} from ':mat/common';
import { type ChildProcess, spawn } from 'child_process';

import { getAllEnginesWithPortStatus } from './container-manager.js';
import { engineEvents } from './engine-events.js';
import { engineAuthzAddress } from './networking-strategy.js';
import { TASK_PATH_SEGMENT } from '../middleware/engine-authz.js';

/** Path to the Traefik binary baked into the dev-container image. */
const TRAEFIK_BINARY = '/usr/local/bin/traefik';

/** Port the frontend dev server (piral debug) listens on inside the container. */
const FRONTEND_PORT = 1234;

const PROXY_DIR = matDataPath('proxy');
const STATIC_CONFIG_PATH = matDataPath('proxy', 'traefik-static.json');
const DYNAMIC_CONFIG_PATH = matDataPath('proxy', 'dynamic.json');

let proxyProcess: ChildProcess | undefined;
let regenTimer: NodeJS.Timeout | undefined;
let cleanupRegistered = false;

/** Sanitize a container name into a Traefik router/service id. */
function routerId(containerName: string): string {
  return containerName.replace(/[^a-zA-Z0-9-]/g, '-');
}

/**
 * Build the file-provider dynamic config from the current engine set. Routers
 * use explicit priorities so specific prefixes beat the frontend catch-all.
 */
export async function buildDynamicConfig(): Promise<Record<string, unknown>> {
  const routers: Record<string, unknown> = {
    backend: {
      rule: 'PathPrefix(`/api`) || PathPrefix(`/wss`)',
      service: 'backend',
      priority: 100,
    },
    kiro: {
      rule: 'PathPrefix(`/invocations`)',
      service: 'kiro',
      priority: 100,
    },
    frontend: {
      rule: 'PathPrefix(`/`)',
      service: 'frontend',
      priority: 1,
    },
  };
  const middlewares: Record<string, unknown> = {};
  const services: Record<string, unknown> = {
    frontend: {
      loadBalancer: { servers: [{ url: `http://127.0.0.1:${FRONTEND_PORT}` }] },
    },
    backend: {
      loadBalancer: { servers: [{ url: `http://127.0.0.1:${BACKEND_PORT}` }] },
    },
    kiro: {
      loadBalancer: {
        servers: [{ url: `http://127.0.0.1:${KIRO_AGENT_PORT}` }],
      },
    },
  };

  let engines: Awaited<ReturnType<typeof getAllEnginesWithPortStatus>> = [];
  try {
    engines = await getAllEnginesWithPortStatus();
  } catch (e) {
    console.error('[proxy] Failed to read engines for dynamic config:', e);
  }

  for (const engine of engines) {
    // engineUrl is the browser-facing path (`/registered-engines/<name>`) built
    // by the traefik-process networking strategy; only ready engines have it.
    const prefix = engine.engineUrl;
    const apiHostPort = engine.portStatus?.api?.hostPort;
    const mcpHostPort = engine.portStatus?.mcp?.hostPort;
    if (!prefix || !prefix.startsWith('/registered-engines/') || !apiHostPort) {
      continue;
    }
    const id = routerId(prefix.slice('/registered-engines/'.length));
    const stripName = `strip-${id}`;
    middlewares[stripName] = { stripPrefix: { prefixes: [prefix] } };

    // The same gateway authorization the deployed mode applies through Docker labels
    // (networking-strategy.ts). Local mode bypasses the decision itself (R2), but the
    // middleware is wired identically so the two modes cannot drift — a route that works
    // here and not on AWS is the failure this avoids.
    const authzName = `authz-${id}`;
    middlewares[authzName] = {
      forwardAuth: { address: engineAuthzAddress() },
    };
    const taskPathName = `task-${id}`;
    middlewares[taskPathName] = {
      replacePathRegex: {
        regex: `^${prefix}/${TASK_PATH_SEGMENT}/[^/]+(/.*)?$`,
        replacement: '$1',
      },
    };

    // MCP route first (higher priority) so /registered-engines/<name>/mcp does
    // not get swallowed by the api route.
    if (mcpHostPort) {
      routers[`engine-${id}-mcp`] = {
        rule: `PathPrefix(\`${prefix}/mcp\`)`,
        service: `engine-${id}-mcp`,
        middlewares: [stripName],
        priority: 95,
      };
      services[`engine-${id}-mcp`] = {
        loadBalancer: {
          servers: [{ url: `http://host.docker.internal:${mcpHostPort}` }],
        },
      };
    }

    // Task-scoped requests (what a pilet makes) are authorized and have the token
    // stripped; priority above the plain engine route, whose prefix they also match.
    routers[`engine-${id}-task`] = {
      rule: `PathPrefix(\`${prefix}/${TASK_PATH_SEGMENT}/\`)`,
      service: `engine-${id}-api`,
      middlewares: [authzName, taskPathName],
      priority: 92,
    };

    routers[`engine-${id}-api`] = {
      rule: `PathPrefix(\`${prefix}\`)`,
      service: `engine-${id}-api`,
      middlewares: [authzName, stripName],
      priority: 90,
    };
    services[`engine-${id}-api`] = {
      loadBalancer: {
        servers: [{ url: `http://host.docker.internal:${apiHostPort}` }],
      },
    };
  }

  // Traefik's file provider rejects an empty `middlewares` map ("middlewares
  // cannot be a standalone element"), which would invalidate the whole dynamic
  // config — including the frontend/backend/kiro routes — whenever no engine is
  // registered. Only include the key when there is at least one middleware.
  const http: Record<string, unknown> = { routers, services };
  if (Object.keys(middlewares).length > 0) {
    http.middlewares = middlewares;
  }
  return { http };
}

/**
 * Regenerate the dynamic config file so Traefik (file provider `watch: true`)
 * hot-reloads engine routes as engines start/stop.
 */
export async function writeDynamicConfig(): Promise<void> {
  const config = await buildDynamicConfig();
  fs.mkdirSync(PROXY_DIR, { recursive: true });
  atomicWriteFileSync(DYNAMIC_CONFIG_PATH, JSON.stringify(config, null, 2));
}

/** Debounced regeneration to coalesce the burst of events during boot relaunch. */
function scheduleDynamicConfigRegen(): void {
  if (regenTimer) {
    clearTimeout(regenTimer);
  }
  regenTimer = setTimeout(() => {
    regenTimer = undefined;
    void writeDynamicConfig().catch((e) =>
      console.error('[proxy] Failed to regenerate dynamic config:', e),
    );
  }, 250);
}

/**
 * Start the in-container Traefik process. Idempotent — returns early if a live
 * process is already tracked.
 */
export async function startProxyProcess(): Promise<void> {
  if (proxyProcess && proxyProcess.exitCode === null) {
    console.log('[proxy] Traefik process already running');
    return;
  }

  if (!fs.existsSync(TRAEFIK_BINARY)) {
    throw new Error(
      `[proxy] Traefik binary not found at ${TRAEFIK_BINARY}. ` +
        'Rebuild the dev container to bake the Traefik binary into the image.',
    );
  }

  fs.mkdirSync(PROXY_DIR, { recursive: true });

  const staticConfig = {
    entryPoints: {
      web: { address: `:${IN_CONTAINER_PROXY_PORT}` },
    },
    providers: {
      file: { filename: DYNAMIC_CONFIG_PATH, watch: true },
    },
    ping: { entryPoint: 'web' },
    log: { level: 'INFO' },
  };
  atomicWriteFileSync(
    STATIC_CONFIG_PATH,
    JSON.stringify(staticConfig, null, 2),
  );

  // Write an initial valid dynamic config so frontend/backend/kiro routing works
  // even before any engine is registered.
  await writeDynamicConfig();

  console.log(
    `[proxy] Starting Traefik process on port ${IN_CONTAINER_PROXY_PORT}...`,
  );
  proxyProcess = spawn(TRAEFIK_BINARY, ['--configFile', STATIC_CONFIG_PATH], {
    stdio: 'inherit',
  });

  proxyProcess.on('exit', (code, signal) => {
    console.error(
      `[proxy] Traefik process exited (code=${code} signal=${signal})`,
    );
    proxyProcess = undefined;
  });

  registerCleanup();

  // Keep the dynamic config in sync as engines change lifecycle state.
  engineEvents.on('progress', (event) => {
    if (
      event.eventType === 'ready' ||
      event.eventType === 'running' ||
      event.eventType === 'tasks_registered' ||
      event.eventType === 'stopped' ||
      event.eventType === 'deleted' ||
      event.eventType === 'deploy_failed' ||
      event.eventType === 'error'
    ) {
      scheduleDynamicConfigRegen();
    }
  });

  console.log('[proxy] Traefik reverse proxy process is running');
}

/** Kill the Traefik child process (idempotent). */
export function stopProxyProcess(): void {
  if (regenTimer) {
    clearTimeout(regenTimer);
    regenTimer = undefined;
  }
  if (proxyProcess && proxyProcess.exitCode === null) {
    proxyProcess.kill();
    proxyProcess = undefined;
  }
}

function registerCleanup(): void {
  if (cleanupRegistered) {
    return;
  }
  cleanupRegistered = true;
  process.on('exit', stopProxyProcess);
  process.on('SIGINT', () => {
    stopProxyProcess();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stopProxyProcess();
    process.exit(0);
  });
}
