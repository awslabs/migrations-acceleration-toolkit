/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  BACKEND_PORT,
  DOCKER_HOST_ADDRESS,
  serviceTokenHeaders,
} from ':mat/common';
import { createTRPCClient, httpLink } from '@trpc/client';

import type { AppRouter } from ':mat/backend';

// When running inside a Docker container, MAT_DOCKER_HOST resolves to the Docker host
// (e.g. host.docker.internal) so we can reach the backend on the same EC2/compose host.
const BACKEND_HOST = DOCKER_HOST_ADDRESS;

const BACKEND_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}/api`;

/**
 * The agent authenticates to the backend with MAT's **service token**, which
 * identifies it as an internal platform component and resolves to a narrow, fixed
 * permission set (listing engines is all this client calls; the agent's migration
 * reads go through the MCP server, which carries its own set).
 *
 * It replaces a JWT-shaped string this client used to forge, which never parsed —
 * so the request arrived with no identity, today meaning unrestricted access.
 * In a deployment the token comes from `MAT_SERVICE_TOKEN`, since this container
 * has no `$MAT_DATA_DIR` volume of its own.
 */
export const backendClient = createTRPCClient<AppRouter>({
  links: [
    httpLink({
      url: BACKEND_URL,
      headers: () => serviceTokenHeaders('chat-agent'),
    }),
  ],
});
