/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { BACKEND_PORT, serviceTokenHeaders } from ':mat/common';
import { createTRPCClient, httpLink } from '@trpc/client';

import type { AppRouter } from ':mat/backend';
import { PLATFORM_SERVICE_HOST } from './service-host.js';

const BACKEND_URL = `http://${PLATFORM_SERVICE_HOST}:${BACKEND_PORT}/api`;

/**
 * The agent authenticates to the backend with MAT's **service token**, which
 * identifies it as an internal platform component and resolves to a narrow,
 * fixed permission set (listing engines is all this client calls). In a
 * deployment the token comes from `MAT_SERVICE_TOKEN`, since this container has
 * no `$MAT_DATA_DIR` volume of its own.
 */
export const backendClient = createTRPCClient<AppRouter>({
  links: [
    httpLink({
      url: BACKEND_URL,
      headers: () => serviceTokenHeaders('chat-agent'),
    }),
  ],
});
