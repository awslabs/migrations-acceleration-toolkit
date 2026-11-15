/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Discovery of the MCP servers a chat agent should be able to call:
 * the MAT platform MCP server, the agent's own UI-action MCP server, and one
 * server per running engine that exposes MCP.
 *
 * This module is harness-agnostic. Each agent runtime maps the returned
 * {@link McpServerConfig} record onto its own configuration format.
 */
import {
  DOCKER_HOST_ADDRESS,
  IS_AWS_DEPLOYMENT,
  KIRO_MCP_PORT,
  MIGRATIONS_MCP_PORT,
  TRAEFIK_HOST,
  TRAEFIK_MCP_PORT,
  serviceTokenHeaders,
} from ':mat/common';
import { backendClient } from './backend-client.js';
import { PLATFORM_SERVICE_HOST } from './service-host.js';
import type { McpServerConfig } from './types.js';

const PLATFORM_MCP_HOST = PLATFORM_SERVICE_HOST;

/** MCP server name of the MAT platform (backend) MCP server. */
export const PLATFORM_MCP_SERVER_NAME = 'mat-platform';

/** MCP server name of the chat agent's own UI-action MCP server. */
export const LOCAL_MCP_SERVER_NAME = 'mat-chat-local';

/**
 * Longest MCP server name handed to the agent. The server name becomes the
 * tool prefix (`<server>_<tool>`) and Strands rejects tool names over 64
 * characters, so the prefix must leave room for the engine's own tool names
 * (the database engine's longest is 42 characters). A 20-character prefix
 * keeps every current tool under the limit; an engine id (43 characters) does
 * not, which is why engines are keyed by name here rather than by id.
 */
export const MAX_MCP_SERVER_NAME_LENGTH = 20;

/**
 * Pick the MCP server name for an engine: its display name reduced to the
 * characters allowed in tool names and capped at
 * {@link MAX_MCP_SERVER_NAME_LENGTH}. Two engines with the same name get
 * `-2`, `-3`, ... so their tools never collide.
 */
export function engineServerName(
  engineName: string,
  takenNames: Set<string>,
): string {
  const base =
    engineName
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, MAX_MCP_SERVER_NAME_LENGTH) || 'engine';
  let candidate = base;
  let suffix = 2;
  while (takenNames.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Resolves the MCP URL for an engine container.
 *
 * When `TRAEFIK_HOST` is set (EC2 deployment on mat-network), rewrites the
 * backend-provided `backendMcpUrl` so the origin points to Traefik's internal
 * address (`TRAEFIK_HOST:TRAEFIK_MCP_PORT`) while preserving the URL path.
 *
 * When `TRAEFIK_HOST` is not set (local development), returns the
 * `backendMcpUrl` as-is or falls back to a direct host-port URL using
 * `DOCKER_HOST_ADDRESS`. Returns `undefined` when neither yields a usable
 * URL (a relative `backendMcpUrl` with no published host port), so the caller
 * can skip the engine instead of registering an unreachable `:undefined` URL.
 */
export function resolveEngineMcpUrl(
  backendMcpUrl: string | undefined,
  engineHostPort?: number,
): string | undefined {
  if (TRAEFIK_HOST && backendMcpUrl) {
    // Replace origin with Traefik's internal address on mat-network
    const url = new URL(backendMcpUrl);
    url.protocol = 'http:';
    url.hostname = TRAEFIK_HOST;
    url.port = String(TRAEFIK_MCP_PORT);
    return url.toString();
  }
  // In traefik-process mode the backend returns a relative, browser-facing MCP
  // path (`/registered-engines/<name>/mcp`). The agent runs in the dev container
  // and must reach the engine directly on its published host port, not through
  // the browser proxy — so only use backendMcpUrl when it is an absolute URL.
  const isAbsolute = !!backendMcpUrl && /^https?:\/\//i.test(backendMcpUrl);
  if (isAbsolute) {
    return backendMcpUrl;
  }
  if (engineHostPort == null) {
    return undefined;
  }
  return `http://${DOCKER_HOST_ADDRESS}:${engineHostPort}/mcp`;
}

export interface McpRegistry {
  /** All MCP servers keyed by server name (platform, local, and engines). */
  servers: Record<string, McpServerConfig>;
  /** Display names of the engines that contributed an MCP server. */
  engineNames: string[];
}

/**
 * Fetches running engines from the backend and builds the complete set of MCP
 * servers for a chat session. Always includes the mat-platform MCP server and
 * the agent's local UI-action MCP server alongside any engine MCP servers.
 */
export const collectMcpServers = async (): Promise<McpRegistry> => {
  console.log('[McpRegistry] Fetching engines from backend...');
  const { engines } = await backendClient.engines.listEngines.query();
  console.log(`[McpRegistry] Fetched ${engines.length} engine(s) from backend`);

  const enginesWithMcpServers = engines.filter(
    (x) =>
      // Support both Traefik (mcpUrl) and direct port (hostPort) modes
      x.mcpUrl ||
      (x.portStatus?.mcp?.exposed && x.portStatus?.mcp?.hostPort != null),
  );
  console.log(
    `[McpRegistry] ${enginesWithMcpServers.length} engine(s) have exposed MCP servers`,
  );

  // MAT's service token, so a platform MCP server that authenticates its
  // callers sees an internal component rather than an unidentified request.
  const backendMcpHeaders = IS_AWS_DEPLOYMENT
    ? serviceTokenHeaders('chat-agent')
    : undefined;

  const servers: Record<string, McpServerConfig> = {
    [PLATFORM_MCP_SERVER_NAME]: {
      url: `http://${PLATFORM_MCP_HOST}:${MIGRATIONS_MCP_PORT}/mcp`,
      ...(backendMcpHeaders && { headers: backendMcpHeaders }),
    },
    [LOCAL_MCP_SERVER_NAME]: {
      url: `http://${PLATFORM_MCP_HOST}:${KIRO_MCP_PORT}/mcp`,
      ...(backendMcpHeaders && { headers: backendMcpHeaders }),
    },
  };

  const registeredEngines: string[] = [];
  for (const engine of enginesWithMcpServers) {
    const url = resolveEngineMcpUrl(
      engine.mcpUrl ?? undefined,
      engine.portStatus?.mcp?.hostPort ?? undefined,
    );
    if (!url) {
      console.warn(
        `[McpRegistry] Skipping engine ${engine.id} (${engine.name}): MCP URL ${engine.mcpUrl} is relative and no host port is published`,
      );
      continue;
    }
    const serverName = engineServerName(
      engine.name,
      new Set(Object.keys(servers)),
    );
    console.log(
      `[McpRegistry] Adding engine ${engine.id} (${engine.name}) as ${serverName} -> ${url}`,
    );
    registeredEngines.push(engine.name);
    servers[serverName] = {
      url,
      ...(backendMcpHeaders && { headers: backendMcpHeaders }),
    };
  }

  console.log(
    `[McpRegistry] MCP servers: ${JSON.stringify(Object.keys(servers))}`,
  );

  return {
    servers,
    engineNames: registeredEngines,
  };
};
