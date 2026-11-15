/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import { useTranslation } from 'react-i18next';

import { GuidanceMarkdown } from './guidance-markdown';
import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import { DeployCheckTable } from './DeployCheckTable';

// ─── Main DeployInfrastructure Content ───────────────────────────────────────

const DeployInfrastructureContent: React.FC<{
  token: string;
  migrationId: string;
  engineUrl: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}> = ({ token }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();

  const stateQuery = useQuery({
    ...api.deployInfrastructure.getState.queryOptions({ token }),
    retry: 10,
    retryDelay: 2000,
  });

  const guidanceQuery = useQuery({
    ...api.deployInfrastructure.getGuidance.queryOptions({ token }),
    enabled: !!stateQuery.data,
  });

  // Read while the task is open: once it is completed the wave has moved on,
  // and A1 / A2 read the same things themselves.
  const databasesQuery = useQuery({
    ...api.deployInfrastructure.getDatabases.queryOptions({ token }),
    enabled: stateQuery.data?.status === 'pending',
    retry: false,
    refetchOnWindowFocus: false,
  });

  const proceedMutation = useMutation(
    api.deployInfrastructure.proceed.mutationOptions({
      onSuccess: () => {
        stateQuery.refetch();
      },
      onError: (err: any) => {
        console.error('[DeployInfrastructure] Failed to proceed:', err);
      },
    }),
  );

  if (stateQuery.isLoading) {
    return (
      <Box textAlign="center" padding="l">
        <Spinner size="large" />
      </Box>
    );
  }

  if (stateQuery.isError) {
    return (
      <Alert type="error" header={t('common.errorLoadingTask')}>
        {t('deployInfrastructure.errorLoadingTask')}
      </Alert>
    );
  }

  const isCompleted = stateQuery.data?.status === 'completed';

  return (
    <SpaceBetween size="m">
      {isCompleted && (
        <Alert type="success" header={t('common.stepCompleted')}>
          {t('deployInfrastructure.completedMessage')}
        </Alert>
      )}

      {!isCompleted && !!databasesQuery.data?.rows.length && (
        <DeployCheckTable
          rows={databasesQuery.data.rows}
          loading={databasesQuery.isFetching}
          error={databasesQuery.error?.message}
          onCheck={() => databasesQuery.refetch()}
        />
      )}
      {!isCompleted && databasesQuery.isLoading && (
        <Box textAlign="center" padding="s">
          <Spinner />
        </Box>
      )}
      {!isCompleted && databasesQuery.error && !databasesQuery.data && (
        <Alert type="error" header={t('deployInfrastructure.check.failed')}>
          {databasesQuery.error.message}
        </Alert>
      )}

      <Container
        header={
          <Header
            variant="h2"
            actions={
              !isCompleted ? (
                <Button
                  variant="primary"
                  onClick={() => proceedMutation.mutate({ token })}
                  loading={proceedMutation.isPending}
                >
                  {t('common.proceed')}
                </Button>
              ) : undefined
            }
          >
            {t('deployInfrastructure.header')}
          </Header>
        }
      >
        {guidanceQuery.isLoading ? (
          <Box textAlign="center" padding="l">
            <Spinner size="large" />
          </Box>
        ) : guidanceQuery.error ? (
          <Alert type="error" header={t('common.errorLoadingGuidance')}>
            {guidanceQuery.error.message}
          </Alert>
        ) : guidanceQuery.data?.markdown ? (
          <Box padding="s">
            <GuidanceMarkdown markdown={guidanceQuery.data.markdown} />
          </Box>
        ) : (
          <Box padding="l" textAlign="center" color="text-body-secondary">
            {t('common.noGuidanceAvailable')}
          </Box>
        )}
      </Container>
    </SpaceBetween>
  );
};

// ─── Wrapper with providers ──────────────────────────────────────────────────

interface DeployInfrastructureExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}

const DeployInfrastructure: React.FC<{
  params: DeployInfrastructureExtensionParams;
}> = ({ params }) => {
  const { token, engineUrl, migrationId, waveId, waveName, navigate } = params;

  const queryClient = useMemo(() => new QueryClient(), []);
  const trpcClient = useMemo(
    () => createEngineDatabaseApiClient(engineUrl),
    [engineUrl],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <EngineDatabaseApiContext.TRPCProvider
        trpcClient={trpcClient}
        queryClient={queryClient}
      >
        <DeployInfrastructureContent
          token={token}
          migrationId={migrationId}
          engineUrl={engineUrl}
          waveId={waveId}
          waveName={waveName}
          navigate={navigate}
        />
      </EngineDatabaseApiContext.TRPCProvider>
    </QueryClientProvider>
  );
};

export default DeployInfrastructure;
