/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AppRouter } from ':mat/backend';
import { BACKEND_PORT } from ':mat/common';
import { useQueryClient } from '@tanstack/react-query';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { FC, PropsWithChildren, useMemo } from 'react';
import {
  createTRPCClient,
  createWSClient,
  httpLink,
  splitLink,
  TRPCClient,
  wsLink,
} from '@trpc/client';
import { useFetch } from '../hooks/useFetch';
import {
  getHttpApiUrl,
  getWebSocketApiUrl,
  isLocalDevelopment,
} from '../utils/api-config';

const BACKEND_HTTP_URL = getHttpApiUrl(BACKEND_PORT);
const BACKEND_WS_URL = getWebSocketApiUrl(BACKEND_PORT);

// Log API configuration in development mode
if (import.meta.env.DEV) {
  console.log('[API Config]', {
    mode: isLocalDevelopment() ? 'local' : 'production',
    http: BACKEND_HTTP_URL,
    ws: BACKEND_WS_URL,
  });
}

export const BackendTRPCContext: ReturnType<
  typeof createTRPCContext<AppRouter>
> = createTRPCContext<AppRouter>();

export const createBackendClient = (
  _fetch?: typeof fetch,
): TRPCClient<AppRouter> => {
  const wsClient = createWSClient({
    url: BACKEND_WS_URL,
  });
  return createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition: (op) => op.type === 'subscription',
        true: wsLink({ client: wsClient }),
        false: httpLink({
          url: BACKEND_HTTP_URL,
          fetch: _fetch,
        }),
      }),
    ],
  });
};

export const BackendClientProvider: FC<PropsWithChildren> = ({ children }) => {
  const queryClient = useQueryClient();
  const fetch = useFetch();

  const trpcClient = useMemo(() => {
    return createBackendClient(fetch);
  }, [fetch]);

  return (
    <BackendTRPCContext.TRPCProvider
      trpcClient={trpcClient}
      queryClient={queryClient}
    >
      {children}
    </BackendTRPCContext.TRPCProvider>
  );
};

export default BackendClientProvider;
