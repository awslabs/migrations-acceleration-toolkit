/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DOCKER_HOST_ADDRESS, MAT_PROXY_MODE } from ':mat/common';

/**
 * Host the chat agent uses to reach the MAT platform services that run next
 * to it: the backend API (2022), the platform MCP server (8000) and the
 * agent's own UI-action MCP server (8088).
 *
 * - On AWS / docker-compose the agent is its own container and reaches those
 *   services through the Docker host (`MAT_DOCKER_HOST`, e.g.
 *   `host.docker.internal`).
 * - In `traefik-process` mode (dev container) the agent runs *in the same
 *   container as the backend*, so they are on loopback. `MAT_DOCKER_HOST` is
 *   still set there (for engine containers on the host daemon), but the
 *   backend ports are not published to the host, so going through the
 *   gateway fails with ECONNREFUSED.
 *
 * Engine MCP servers are a separate case handled by `resolveEngineMcpUrl`.
 */
export const PLATFORM_SERVICE_HOST: string =
  MAT_PROXY_MODE === 'traefik-process' ? 'localhost' : DOCKER_HOST_ADDRESS;
