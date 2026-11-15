/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared tRPC client setup for the database engine pilet components.
 */
import { createTRPCContext } from '@trpc/tanstack-react-query';
import {
  createTRPCClient,
  httpLink,
  splitLink,
  wsLink,
  createWSClient,
} from '@trpc/client';
import type { AppRouter } from '@mat/engine-database-api';

export const EngineDatabaseApiContext: ReturnType<
  typeof createTRPCContext<AppRouter>
> = createTRPCContext<AppRouter>();

export const useEngineDatabaseApi = EngineDatabaseApiContext.useTRPC;

/**
 * Create a tRPC client with HTTP for queries/mutations and WebSocket for subscriptions.
 */
export const createEngineDatabaseApiClient = (engineUrl: string) => {
  return createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition: (op) => op.type === 'subscription',
        true: wsLink({
          client: createWSClient({
            url: `${engineUrl.replace(/^http/, 'ws')}/wss`,
          }),
        }),
        false: httpLink({ url: `${engineUrl}/api` }),
      }),
    ],
  });
};
