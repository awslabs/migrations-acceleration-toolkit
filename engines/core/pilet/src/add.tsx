/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { createTRPCClient, httpLink } from '@trpc/client';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import type { AppRouter } from ':mat/engine-core-api';

/**
 * Props passed to the add extension component
 * Per MAT spec, extensions receive token and apiUrl as parameters
 */
interface AddExtensionParams {
  token: string;
  engineUrl: string;
}

/**
 * Create the tRPC context for the engine core API
 */
const EngineCoreApiContext: ReturnType<typeof createTRPCContext<AppRouter>> =
  createTRPCContext<AppRouter>();

/**
 * Hook to use the tRPC tanstack query options proxy
 */
const useEngineCoreApi = EngineCoreApiContext.useTRPC;

/**
 * Create a tRPC client for the engine core API
 */
const createEngineCoreApiClient = (engineUrl: string) => {
  const apiUrl = `${engineUrl}/api`;
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: apiUrl,
      }),
    ],
  });
};

/**
 * Inner component that uses the tRPC hooks
 */
const AddContent: React.FC<{ token: string }> = ({ token }) => {
  const api = useEngineCoreApi();
  const { data, isLoading, error } = useQuery(
    api.getAddResult.queryOptions({ token }),
  );

  if (isLoading) {
    return <Spinner size="large" />;
  }

  if (error) {
    return (
      <Alert type="error" header="Error loading task result">
        {error.message}
      </Alert>
    );
  }

  if (!data) {
    return (
      <Alert type="warning" header="No data found">
        No data found for token: {token}
      </Alert>
    );
  }

  const { input, output } = data;

  return (
    <h2>
      {input.x} + {input.y} = {output.sum}
    </h2>
  );
};

/**
 * Add extension component
 * Renders the input and output numbers in the format `x + y = z`
 *
 * This component creates its own tRPC client and QueryClient based on the
 * apiUrl parameter passed from the MAT platform.
 */
const Add: React.FC<{ params: AddExtensionParams }> = ({ params }) => {
  const { token, engineUrl } = params;

  // Create QueryClient instance
  const queryClient = useMemo(() => new QueryClient(), []);

  // Create tRPC client with the provided apiUrl
  const trpcClient = useMemo(() => {
    return createEngineCoreApiClient(engineUrl);
  }, [engineUrl]);

  return (
    <QueryClientProvider client={queryClient}>
      <EngineCoreApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <AddContent token={token} />
      </EngineCoreApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default Add;
