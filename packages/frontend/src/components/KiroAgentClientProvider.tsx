/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AppRouter } from ':mat/kiro-agent';
import { KIRO_AGENT_PORT } from ':mat/common';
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

const KIRO_HTTP_URL = getHttpApiUrl(KIRO_AGENT_PORT, '/invocations');
const KIRO_WS_URL = getWebSocketApiUrl(KIRO_AGENT_PORT, '/invocations/wss');

// Log API configuration in development mode
if (import.meta.env.DEV) {
  console.log('[Kiro Agent Config]', {
    mode: isLocalDevelopment() ? 'local' : 'production',
    http: KIRO_HTTP_URL,
    ws: KIRO_WS_URL,
  });
}

export const KiroAgentTRPCContext: ReturnType<
  typeof createTRPCContext<AppRouter>
> = createTRPCContext<AppRouter>();

export const createKiroAgentClient = (
  _fetch?: typeof fetch,
): TRPCClient<AppRouter> => {
  const wsClient = createWSClient({
    url: KIRO_WS_URL,
  });
  return createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition: (op) => op.type === 'subscription',
        true: wsLink({ client: wsClient }),
        false: httpLink({
          url: KIRO_HTTP_URL,
          fetch: _fetch,
        }),
      }),
    ],
  });
};

export const KiroAgentClientProvider: FC<PropsWithChildren> = ({
  children,
}) => {
  const queryClient = useQueryClient();
  const fetch = useFetch();

  const trpcClient = useMemo(() => {
    return createKiroAgentClient(fetch);
  }, [fetch]);

  return (
    <KiroAgentTRPCContext.TRPCProvider
      trpcClient={trpcClient}
      queryClient={queryClient}
    >
      {children}
    </KiroAgentTRPCContext.TRPCProvider>
  );
};

export default KiroAgentClientProvider;
