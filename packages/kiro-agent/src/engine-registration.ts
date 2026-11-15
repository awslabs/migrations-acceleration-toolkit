/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { ChatAgentConfig, McpServerConfig } from './types.js';
import {
  DOCKER_HOST_ADDRESS,
  IS_AWS_DEPLOYMENT,
  KIRO_MCP_PORT,
  MIGRATIONS_MCP_PORT,
  TRAEFIK_HOST,
  TRAEFIK_MCP_PORT,
  atomicWriteFile,
  serviceTokenHeaders,
} from ':mat/common';
import { backendClient } from './backend-client.js';

import os from 'os';
import path from 'path';
import { readFile } from 'fs/promises';

const CONFIG_PATH = IS_AWS_DEPLOYMENT
  ? '/root/.kiro/agents/chat-agent.json'
  : path.join(os.homedir(), '.kiro', 'agents', 'chat-agent.json');

const PLATFORM_MCP_HOST = DOCKER_HOST_ADDRESS;

/**
 * Resolves the MCP URL for an engine container.
 *
 * When `TRAEFIK_HOST` is set (EC2 deployment on mat-network), rewrites the
 * backend-provided `backendMcpUrl` so the origin points to Traefik's internal
 * address (`TRAEFIK_HOST:TRAEFIK_MCP_PORT`) while preserving the URL path.
 *
 * When `TRAEFIK_HOST` is not set (local development), returns the
 * `backendMcpUrl` as-is or falls back to a direct host-port URL using
 * `DOCKER_HOST_ADDRESS`.
 */
export function resolveEngineMcpUrl(
  backendMcpUrl: string | undefined,
  engineHostPort?: number,
): string {
  if (TRAEFIK_HOST && backendMcpUrl) {
    // Replace origin with Traefik's internal address on mat-network
    const url = new URL(backendMcpUrl);
    url.protocol = 'http:';
    url.hostname = TRAEFIK_HOST;
    url.port = String(TRAEFIK_MCP_PORT);
    return url.toString();
  }
  // In traefik-process mode the backend returns a relative, browser-facing MCP
  // path (`/registered-engines/<name>/mcp`). kiro-agent runs in the dev container
  // and must reach the engine directly on its published host port, not through
  // the browser proxy — so only use backendMcpUrl when it is an absolute URL.
  const isAbsolute = !!backendMcpUrl && /^https?:\/\//i.test(backendMcpUrl);
  if (isAbsolute) {
    return backendMcpUrl!;
  }
  return `http://${DOCKER_HOST_ADDRESS}:${engineHostPort}/mcp`;
}

const readChatAgentConfig = async (): Promise<ChatAgentConfig> => {
  try {
    console.log(`[EngineRegistration] Reading config from: ${CONFIG_PATH}`);
    const content = await readFile(CONFIG_PATH, 'utf-8');
    return JSON.parse(content) as ChatAgentConfig;
  } catch (error) {
    console.error(
      `[EngineRegistration] Failed to read config: ${(error as Error).message}`,
    );
    throw new Error(
      `Failed to read configuration file: ${CONFIG_PATH} - ${(error as Error).message}`,
    );
  }
};

const writeChatAgentConfig = async (config: ChatAgentConfig): Promise<void> => {
  try {
    const content = JSON.stringify(config, null, 2);
    console.log(`[EngineRegistration] Writing config to: ${CONFIG_PATH}`);
    await atomicWriteFile(CONFIG_PATH, content);
    console.log(`[EngineRegistration] Config written successfully`);
  } catch (error) {
    console.error(
      `[EngineRegistration] Failed to write config: ${(error as Error).message}`,
    );
    throw new Error(
      `Failed to write configuration file: ${CONFIG_PATH} - ${(error as Error).message}`,
    );
  }
};

export interface RegisterEnginesResult {
  success: boolean;
  registeredEngines: string[];
  count: number;
  message: string;
  error?: string;
}

/**
 * Fetches running engines from the backend and replaces all MCP server
 * entries in the chat-agent.json configuration file. Always includes the
 * mat-platform MCP server alongside any engine MCP servers.
 * This is called automatically during kiro session startup.
 */
export const registerEngines = async (): Promise<RegisterEnginesResult> => {
  console.log('[EngineRegistration] Starting engine MCP registration...');

  try {
    console.log('[EngineRegistration] Fetching engines from backend...');
    const { engines } = await backendClient.engines.listEngines.query();
    console.log(
      `[EngineRegistration] Fetched ${engines.length} engine(s) from backend`,
    );

    const enginesWithMcpServers = engines.filter(
      (x) =>
        // Support both Traefik (mcpUrl) and direct port (hostPort) modes
        x.mcpUrl ||
        (x.portStatus?.mcp?.exposed && x.portStatus?.mcp?.hostPort != null),
    );
    console.log(
      `[EngineRegistration] ${enginesWithMcpServers.length} engine(s) have exposed MCP servers`,
    );

    const existingConfig = await readChatAgentConfig();

    // Build the complete set of MCP servers — always include mat-platform and mat-kiro-local
    // MAT's service token, so a platform MCP server that authenticates its
    // callers sees an internal component rather than an unidentified request.
    const backendMcpHeaders = IS_AWS_DEPLOYMENT
      ? serviceTokenHeaders('chat-agent')
      : undefined;

    const mcpServers: Record<string, McpServerConfig> = {
      'mat-platform': {
        url: `http://${PLATFORM_MCP_HOST}:${MIGRATIONS_MCP_PORT}/mcp`,
        ...(backendMcpHeaders && { headers: backendMcpHeaders }),
      },
      'mat-kiro-local': {
        url: `http://${PLATFORM_MCP_HOST}:${KIRO_MCP_PORT}/mcp`,
        ...(backendMcpHeaders && { headers: backendMcpHeaders }),
      },
    };

    for (const engine of enginesWithMcpServers) {
      const url = resolveEngineMcpUrl(
        engine.mcpUrl ?? undefined,
        engine.portStatus?.mcp?.hostPort ?? undefined,
      );
      console.log(
        `[EngineRegistration] Adding engine ${engine.id} (${engine.name}) -> ${url}`,
      );
      mcpServers[engine.id] = {
        url,
        ...(backendMcpHeaders && { headers: backendMcpHeaders }),
      };
    }

    // Build tool references and allowed tool patterns for all MCP servers
    const serverIds = Object.keys(mcpServers);
    const tools = [...serverIds.map((id) => `@${id}`)];
    const allowedTools = [...serverIds.map((id) => `@${id}/*`)];

    console.log(
      `[EngineRegistration] MCP servers: ${JSON.stringify(Object.keys(mcpServers))}`,
    );
    console.log(`[EngineRegistration] Tools: ${JSON.stringify(tools)}`);
    console.log(
      `[EngineRegistration] AllowedTools: ${JSON.stringify(allowedTools)}`,
    );

    // Replace all MCP servers, tools, and allowedTools
    const updatedConfig: ChatAgentConfig = {
      ...existingConfig,
      mcpServers,
      tools,
      allowedTools,
    };

    await writeChatAgentConfig(updatedConfig);

    const engineNames = enginesWithMcpServers.map((e) => e.name);
    console.log(
      `[EngineRegistration] Registration complete. Registered engines: ${engineNames.join(', ') || '(none)'}`,
    );
    return {
      success: true,
      message: 'Successfully registered MCP servers',
      registeredEngines: engineNames,
      count: enginesWithMcpServers.length,
    };
  } catch (error) {
    console.error(
      `[EngineRegistration] Registration failed: ${(error as Error).message}`,
    );
    console.error(`[EngineRegistration] Stack:`, (error as Error).stack);
    return {
      success: false,
      message: 'Failed to register MCP servers',
      registeredEngines: [],
      count: 0,
      error: (error as Error).message,
    };
  }
};
