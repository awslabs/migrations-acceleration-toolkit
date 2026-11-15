/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo, useState, useEffect, useCallback } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { createTRPCClient, httpLink } from '@trpc/client';
import Spinner from '@cloudscape-design/components/spinner';
import Alert from '@cloudscape-design/components/alert';
import ProgressBar from '@cloudscape-design/components/progress-bar';
import type { AppRouter } from ':mat/engine-core-api';

/**
 * Props passed to the wait extension component
 * Per MAT spec, extensions receive token and engineUrl as parameters
 */
interface WaitExtensionParams {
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
 * Inner component that uses the tRPC hooks and renders the progress bar
 */
const WaitContent: React.FC<{ token: string }> = ({ token }) => {
  const api = useEngineCoreApi();
  const { data, isLoading, error } = useQuery(
    api.getWaitState.queryOptions({ token }),
  );

  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<'in-progress' | 'success' | 'error'>(
    'in-progress',
  );

  const calculateProgress = useCallback(() => {
    if (!data) return 0;

    const now = Date.now();
    const start = new Date(data.startTimestamp).getTime();
    const end = new Date(data.endTimestamp).getTime();
    const total = end - start;

    if (total <= 0) return 100;

    const elapsed = now - start;
    const pct = Math.min(100, Math.max(0, (elapsed / total) * 100));
    return Math.round(pct);
  }, [data]);

  useEffect(() => {
    if (!data) return;

    // Calculate initial progress
    const initialProgress = calculateProgress();
    setProgress(initialProgress);

    if (initialProgress >= 100) {
      setStatus('success');
      return;
    }

    // Update progress every second
    const interval = setInterval(() => {
      const currentProgress = calculateProgress();
      setProgress(currentProgress);

      if (currentProgress >= 100) {
        setStatus('success');
        clearInterval(interval);
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [data, calculateProgress]);

  if (isLoading) {
    return <Spinner size="large" />;
  }

  if (error) {
    return (
      <Alert type="error" header="Error loading wait task state">
        {error.message}
      </Alert>
    );
  }

  if (!data) {
    return (
      <Alert type="warning" header="No data found">
        No wait task state found for token: {token}
      </Alert>
    );
  }

  const remainingSeconds = Math.max(
    0,
    Math.ceil((new Date(data.endTimestamp).getTime() - Date.now()) / 1000),
  );

  return (
    <ProgressBar
      status={status}
      value={progress}
      additionalInfo={
        status === 'success'
          ? `Completed at ${new Date(data.endTimestamp).toLocaleTimeString()}`
          : `${remainingSeconds}s remaining of ${data.seconds}s`
      }
      description={`Waiting ${data.seconds} seconds`}
      label="Wait Progress"
    />
  );
};

/**
 * Wait extension component
 * Renders a progress bar that updates every second based on the current time
 * vs the start and target end timestamps fetched from the engine API.
 *
 * This component creates its own tRPC client and QueryClient based on the
 * engineUrl parameter passed from the MAT platform.
 */
const Wait: React.FC<{ params: WaitExtensionParams }> = ({ params }) => {
  const { token, engineUrl } = params;

  // Create QueryClient instance
  const queryClient = useMemo(() => new QueryClient(), []);

  // Create tRPC client with the provided engineUrl
  const trpcClient = useMemo(() => {
    return createEngineCoreApiClient(engineUrl);
  }, [engineUrl]);

  return (
    <QueryClientProvider client={queryClient}>
      <EngineCoreApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <WaitContent token={token} />
      </EngineCoreApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default Wait;
