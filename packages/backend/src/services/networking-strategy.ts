/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  BACKEND_PORT,
  DOCKER_HOST_ADDRESS,
  MAT_PROXY_MODE,
  PUBLIC_BASE_URL,
  TRAEFIK_API_PORT,
  TRAEFIK_MCP_PORT,
} from ':mat/common';

import type { PortStatus } from './container-manager.js';
import {
  ENGINE_AUTHZ_PATH,
  TASK_PATH_SEGMENT,
} from '../middleware/engine-authz.js';

/** The name a container on the host's Docker resolves to the host, through ExtraHosts. */
export const HOST_GATEWAY_NAME = 'host.docker.internal';

/**
 * Where Traefik reaches MAT to ask whether an engine request may proceed. It
 * has to resolve from Traefik:
 *
 * - `traefik-host`: Traefik is a container, and the backend is not on
 *   `mat-network`: it runs on the host, or on the default bridge when deployed.
 *   Traefik reaches it through `host.docker.internal`, which its container maps
 *   to the host gateway, as engine containers do to call the platform back.
 * - `traefik-process`: Traefik runs as a process beside the backend, so
 *   loopback is correct.
 */
export function engineAuthzAddress(): string {
  const host =
    MAT_PROXY_MODE === 'traefik-host' ? HOST_GATEWAY_NAME : '127.0.0.1';
  return `http://${host}:${BACKEND_PORT}${ENGINE_AUTHZ_PATH}`;
}

/** Internal API port that engine containers expose (inside the container) */
const ENGINE_API_PORT = 3000;
/** Internal MCP port that engine containers expose (inside the container) */
const ENGINE_MCP_PORT = 3001;

export { ENGINE_API_PORT, ENGINE_MCP_PORT };

const MAT_NETWORK = 'mat-network';

export { MAT_NETWORK };

export interface NetworkingStrategy {
  beforeCreate(ensureNetwork: () => Promise<void>): Promise<void>;
  labels(containerName: string): Record<string, string>;
  hostConfig(): Record<string, unknown>;
  networkingConfig(): Record<string, unknown> | undefined;
  requiresPortBindingWait: boolean;
  /** Internal URLs for backend-to-engine communication (health checks, MCP proxy) */
  resolveUrls(
    engineId: string,
    containerName: string,
    portStatus?: { api?: PortStatus | null; mcp?: PortStatus | null },
  ): { api?: string; mcp?: string };
  /** Public URLs for browser-facing API responses. Falls back to resolveUrls when PUBLIC_BASE_URL is not set. */
  resolvePublicUrls(
    engineId: string,
    containerName: string,
    portStatus?: { api?: PortStatus | null; mcp?: PortStatus | null },
  ): { api?: string; mcp?: string };
  normalizePortStatus(portStatus: PortStatus | undefined): PortStatus | null;
}

const traefikStrategy: NetworkingStrategy = {
  async beforeCreate(ensureNetwork) {
    await ensureNetwork();
  },
  labels(containerName: string) {
    const routerId = containerName.replace(/[^a-zA-Z0-9-]/g, '-');
    const prefix = `/registered-engines/${containerName}`;
    return {
      'traefik.enable': 'true',
      // Every engine route is authorized by MAT before Traefik forwards it
      // (middleware/engine-authz.ts). The engine itself still authorizes nothing (R1);
      // what changed is that the platform is back on the path, as R11 always described.
      [`traefik.http.middlewares.${routerId}-authz.forwardauth.address`]:
        engineAuthzAddress(),
      // A task-scoped request (`…/mat-task/<token>/…`) is what a pilet makes. The token is
      // stripped here, along with the engine prefix, so the engine sees the path it always
      // saw — one rewrite rather than a strip plus a strip.
      [`traefik.http.middlewares.${routerId}-task.replacepathregex.regex`]: `^${prefix}/${TASK_PATH_SEGMENT}/[^/]+(/.*)?$`,
      [`traefik.http.middlewares.${routerId}-task.replacepathregex.replacement`]:
        '$1',
      // Task-scoped router first: its prefix is longer, and Traefik would otherwise match
      // the plain engine route.
      [`traefik.http.routers.${routerId}-task.rule`]: `PathPrefix(\`${prefix}/${TASK_PATH_SEGMENT}/\`)`,
      [`traefik.http.routers.${routerId}-task.entrypoints`]: 'api',
      [`traefik.http.routers.${routerId}-task.priority`]: '100',
      [`traefik.http.routers.${routerId}-task.middlewares`]: `${routerId}-authz,${routerId}-task`,
      [`traefik.http.routers.${routerId}-task.service`]: `${routerId}-api`,
      [`traefik.http.routers.${routerId}-api.rule`]: `PathPrefix(\`${prefix}\`)`,
      [`traefik.http.routers.${routerId}-api.entrypoints`]: 'api',
      [`traefik.http.routers.${routerId}-api.priority`]: '90',
      [`traefik.http.routers.${routerId}-api.middlewares`]: `${routerId}-authz,${routerId}-strip`,
      [`traefik.http.routers.${routerId}-api.service`]: `${routerId}-api`,
      [`traefik.http.services.${routerId}-api.loadbalancer.server.port`]: `${ENGINE_API_PORT}`,
      [`traefik.http.routers.${routerId}-mcp.rule`]: `PathPrefix(\`/registered-engines/${containerName}/mcp\`)`,
      [`traefik.http.routers.${routerId}-mcp.entrypoints`]: 'mcp',
      [`traefik.http.routers.${routerId}-mcp.middlewares`]: `${routerId}-strip`,
      [`traefik.http.routers.${routerId}-mcp.service`]: `${routerId}-mcp`,
      [`traefik.http.services.${routerId}-mcp.loadbalancer.server.port`]: `${ENGINE_MCP_PORT}`,
      [`traefik.http.middlewares.${routerId}-strip.stripprefix.prefixes`]: `/registered-engines/${containerName}`,
      'traefik.docker.network': MAT_NETWORK,
    };
  },
  hostConfig() {
    return {
      ExtraHosts: [`${HOST_GATEWAY_NAME}:host-gateway`],
    };
  },
  networkingConfig() {
    return { EndpointsConfig: { [MAT_NETWORK]: {} } };
  },
  requiresPortBindingWait: false,
  resolveUrls(_engineId, containerName) {
    return {
      api: `http://${DOCKER_HOST_ADDRESS}:${TRAEFIK_API_PORT}/registered-engines/${containerName}`,
      mcp: `http://${DOCKER_HOST_ADDRESS}:${TRAEFIK_MCP_PORT}/registered-engines/${containerName}/mcp`,
    };
  },
  resolvePublicUrls(_engineId, containerName) {
    if (PUBLIC_BASE_URL) {
      return {
        api: `${PUBLIC_BASE_URL}/registered-engines/${containerName}`,
        mcp: `${PUBLIC_BASE_URL}/registered-engines/${containerName}/mcp`,
      };
    }
    // Fall back to internal URLs when PUBLIC_BASE_URL is not set (local dev)
    return {
      api: `http://${DOCKER_HOST_ADDRESS}:${TRAEFIK_API_PORT}/registered-engines/${containerName}`,
      mcp: `http://${DOCKER_HOST_ADDRESS}:${TRAEFIK_MCP_PORT}/registered-engines/${containerName}/mcp`,
    };
  },
  normalizePortStatus() {
    // No point revealing Traefik internal port bindings
    return { exposed: true, hostPort: null };
  },
};

const directPortStrategy: NetworkingStrategy = {
  async beforeCreate() {
    /* no-op */
  },
  labels() {
    return {};
  },
  hostConfig() {
    return {
      PortBindings: {
        [`${ENGINE_API_PORT}/tcp`]: [{ HostPort: '0' }],
        [`${ENGINE_MCP_PORT}/tcp`]: [{ HostPort: '0' }],
      },
    };
  },
  networkingConfig() {
    return undefined;
  },
  requiresPortBindingWait: true,
  resolveUrls(_engineId, _containerName, portStatus) {
    return {
      api: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.api?.hostPort}`,
      mcp: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.mcp?.hostPort}/mcp`,
    };
  },
  resolvePublicUrls(_engineId, _containerName, portStatus) {
    // Direct port mode is local dev only — same as internal URLs
    return {
      api: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.api?.hostPort}`,
      mcp: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.mcp?.hostPort}/mcp`,
    };
  },
  normalizePortStatus(portStatus) {
    return portStatus ?? null;
  },
};

/**
 * Networking for the in-dev-container Traefik process (`traefik-process` mode).
 *
 * Because the dev container uses docker-outside-of-docker, engine containers run
 * on the *host* daemon, so the in-container Traefik process cannot reach them via
 * Docker labels/DNS. Instead engines publish random host ports (like
 * `directPortStrategy`) and Traefik routes to `host.docker.internal:<hostPort>`
 * via a file-provider config.
 *
 * Container config mirrors `directPortStrategy`; the difference is browser-facing
 * URLs, which are returned as same-origin *relative* paths so the browser routes
 * through the unified in-container proxy (on its random host port).
 */
const traefikProcessStrategy: NetworkingStrategy = {
  async beforeCreate() {
    /* no-op — engines are reached by published host port, not mat-network */
  },
  labels() {
    return {};
  },
  hostConfig() {
    return {
      ExtraHosts: [`${HOST_GATEWAY_NAME}:host-gateway`],
      PortBindings: {
        [`${ENGINE_API_PORT}/tcp`]: [{ HostPort: '0' }],
        [`${ENGINE_MCP_PORT}/tcp`]: [{ HostPort: '0' }],
      },
    };
  },
  networkingConfig() {
    return undefined;
  },
  requiresPortBindingWait: true,
  resolveUrls(_engineId, _containerName, portStatus) {
    // Backend-to-engine calls go directly to the published host port.
    return {
      api: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.api?.hostPort}`,
      mcp: `http://${DOCKER_HOST_ADDRESS}:${portStatus?.mcp?.hostPort}/mcp`,
    };
  },
  resolvePublicUrls(_engineId, containerName) {
    // Browser-facing: same-origin relative paths routed through the in-container
    // proxy. Resolve against window.location.origin (the random host port).
    return {
      api: `/registered-engines/${containerName}`,
      mcp: `/registered-engines/${containerName}/mcp`,
    };
  },
  normalizePortStatus(portStatus) {
    // Preserve the real host port — kiro-agent (in-container) reaches engine MCP
    // directly by host port, and writeDynamicConfig needs it to build routes.
    return portStatus ?? null;
  },
};

export const networkStrategy: NetworkingStrategy =
  MAT_PROXY_MODE === 'traefik-host'
    ? traefikStrategy
    : MAT_PROXY_MODE === 'traefik-process'
      ? traefikProcessStrategy
      : directPortStrategy;
