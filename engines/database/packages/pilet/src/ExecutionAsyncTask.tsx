/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Task page for an Async Task, one of MAT's steps in an execution workflow.
 *
 * It shows the task's live status, its error in full when it has one, and the
 * guidance markdown describing what MAT runs and how to check on it, so that
 * "MAT is working" and "MAT is stuck" never look the same.
 *
 * The status is polled while the task is pending/running and left alone once it
 * reaches a terminal state, so a finished page is not still issuing requests
 * hours later.
 */
import React, { useMemo } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Container from '@cloudscape-design/components/container';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '@mat/format-duration';

import {
  EngineDatabaseApiContext,
  createEngineDatabaseApiClient,
  useEngineDatabaseApi,
} from './api-client';
import {
  ExecutionTaskCaption,
  GuidanceBody,
  useExecutionTaskProcedures,
  useGuidance,
} from './execution-task-shared';
import type { ExecutionTaskExtensionParams } from './execution-task-shared';
import { FailureMarkdown } from './guidance-markdown';
import type { ExecutionTaskDescriptor } from './execution-task-descriptors';
import {
  ValidationDetails,
  ValidationVerdictCell,
  type ValidatedDatabase,
} from './ValidationResults';
import { isValidationOutput } from './validation-summary';

const POLL_INTERVAL_MS = 5000;

/** One database's result for this task (the engine's RosterStepResultSchema). */
interface DatabaseStep {
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
  attempts: number;
  startedAt?: string;
  completedAt?: string;
  message?: string;
  importStarted?: boolean;
  /** This database's output of the task. */
  output?: unknown;
}

const STEP_INDICATOR: Record<
  DatabaseStep['status'],
  'pending' | 'in-progress' | 'success' | 'error' | 'stopped'
> = {
  pending: 'pending',
  running: 'in-progress',
  succeeded: 'success',
  failed: 'error',
  skipped: 'stopped',
};

/**
 * Each database this task worked on, with its own status and error, unless
 * the failure alert above shows it. Elapsed time is all there is for
 * progress: DataPump's byte counter stays at 0 for most of an Export (04 §5).
 */
const DatabaseSteps: React.FC<{
  steps: Record<string, DatabaseStep>;
  failureShown: boolean;
}> = ({ steps, failureShown }) => {
  const { t } = useTranslation('engine-database');
  const items = Object.entries(steps).map(([id, step]) => ({ id, ...step }));
  const validated = validatedDatabases(steps);
  return (
    <Table
      variant="embedded"
      items={items}
      trackBy="id"
      header={
        <Header variant="h3" counter={`(${items.length})`}>
          {t('executionTask.databases.asyncHeader')}
        </Header>
      }
      columnDefinitions={[
        {
          id: 'database',
          header: t('executionTask.databases.column.database'),
          cell: (item) => item.id,
        },
        {
          id: 'status',
          header: t('executionTask.databases.column.status'),
          cell: (item) => (
            <StatusIndicator type={STEP_INDICATOR[item.status]}>
              {t(`executionTask.databases.stepStatus.${item.status}`)}
            </StatusIndicator>
          ),
        },
        {
          id: 'attempts',
          header: t('executionTask.databases.column.attempts'),
          cell: (item) => item.attempts,
        },
        {
          id: 'elapsed',
          header: t('executionTask.databases.column.elapsed'),
          // The shell's formatter, so a database's elapsed time reads the same
          // as the Platform's durations (`1h 2m`, `<1s`, `3d`).
          cell: (item) =>
            item.startedAt
              ? formatDuration(item.startedAt, item.completedAt)
              : '—',
        },
        {
          id: 'message',
          header: t('executionTask.databases.column.message'),
          cell: (item) => (
            <SpaceBetween size="xxs">
              {item.message && !(failureShown && item.status === 'failed') && (
                <Box variant="small">{item.message}</Box>
              )}
              {item.importStarted && item.status === 'failed' && (
                <StatusIndicator type="warning">
                  {t('executionTask.databases.importStarted')}
                </StatusIndicator>
              )}
            </SpaceBetween>
          ),
        },
        ...(validated.length > 0
          ? [
              {
                id: 'validation',
                header: t('executionTask.validation.column.result'),
                cell: (item: (typeof items)[number]) => (
                  <ValidationVerdictCell
                    validation={
                      isValidationOutput(item.output) ? item.output : undefined
                    }
                  />
                ),
              },
            ]
          : []),
      ]}
    />
  );
};

/** "Compare source and target data": each database's result (06 §6.16). */
function validatedDatabases(
  steps: Record<string, DatabaseStep>,
): ValidatedDatabase[] {
  return Object.entries(steps).flatMap(([id, step]) =>
    isValidationOutput(step.output)
      ? [{ dbIdentifier: id, validation: step.output }]
      : [],
  );
}

type AsyncStatus = 'pending' | 'running' | 'completed' | 'failed';

const STATUS_INDICATOR: Record<
  AsyncStatus,
  'pending' | 'in-progress' | 'success' | 'error'
> = {
  pending: 'pending',
  running: 'in-progress',
  completed: 'success',
  failed: 'error',
};

const ExecutionAsyncTaskContent: React.FC<{
  descriptor: ExecutionTaskDescriptor;
  token: string;
}> = ({ descriptor, token }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const taskName = descriptor.name;
  const procedures = useExecutionTaskProcedures(api, taskName);

  const stateQuery = useQuery({
    ...procedures.getState.queryOptions({ token }),
    // Only poll while there is something left to happen. An Import can take
    // hours, so this page is often left open; polling a finished task forever
    // is pure noise.
    refetchInterval: (query) => {
      const status = (query.state.data as { status?: AsyncStatus } | undefined)
        ?.status;
      return status === 'completed' || status === 'failed'
        ? false
        : POLL_INTERVAL_MS;
    },
    retry: 10,
    retryDelay: 2000,
  });

  const state = stateQuery.data as
    | {
        status?: AsyncStatus;
        message?: string;
        progress?: number;
        completedAt?: string;
        importStarted?: boolean;
        entities?: Record<string, DatabaseStep>;
      }
    | undefined;
  const status = state?.status;
  const validated = state?.entities ? validatedDatabases(state.entities) : [];
  const finished = status === 'completed' || status === 'failed';

  const guidanceQuery = useGuidance(procedures, token, finished);

  return (
    <SpaceBetween size="m">
      {status === 'failed' && (
        <Alert type="error" header={t('executionTask.async.failedHeader')}>
          <SpaceBetween size="xs">
            {/* The full message, not a summary: failures carry the database's
                error and the recovery in the message itself, and a truncated
                one sends the operator back to the container logs. */}
            <FailureMarkdown
              markdown={
                state?.message ?? t('executionTask.async.failedNoMessage')
              }
            />
            {state?.importStarted && (
              <Box variant="p">
                <strong>{t('executionTask.async.importStartedWarning')}</strong>
              </Box>
            )}
            {/* The error alone reads as a dead end: say how to run the step
                again, and that a failed wave can still be re-run from the task
                board. */}
            <Box variant="p">
              <strong>{t('executionTask.async.recoveryHeader')}</strong>{' '}
              {t('executionTask.async.recoveryRetry')}
            </Box>
            <Box variant="p">{t('executionTask.async.recoveryRerunWave')}</Box>
          </SpaceBetween>
        </Alert>
      )}

      {status === 'completed' && (
        <Alert type="success" header={t('executionTask.async.completedHeader')}>
          {t('executionTask.async.completedMessage')}
        </Alert>
      )}

      {(status === 'pending' || status === 'running') && (
        <Alert type="info" header={t('executionTask.async.runningHeader')}>
          {t('executionTask.async.runningMessage')}
        </Alert>
      )}

      <Container
        header={
          <Header
            variant="h2"
            actions={
              status ? (
                <StatusIndicator type={STATUS_INDICATOR[status]}>
                  {t(`executionTask.async.status.${status}`)}
                </StatusIndicator>
              ) : undefined
            }
            description={<ExecutionTaskCaption descriptor={descriptor} />}
          >
            {t(`executionTask.tasks.${taskName}.header`)}
          </Header>
        }
      >
        <GuidanceBody query={guidanceQuery} />
      </Container>

      {state?.entities && Object.keys(state.entities).length > 0 && (
        <Container>
          <DatabaseSteps
            steps={state.entities}
            failureShown={status === 'failed' && !!state.message}
          />
        </Container>
      )}

      {validated.length > 0 && (
        <Container>
          <ValidationDetails databases={validated} />
        </Container>
      )}

      {stateQuery.isError && (
        <ExpandableSection
          headerText={t('executionTask.async.stateUnavailable')}
        >
          <Box variant="p" color="text-body-secondary">
            {t('executionTask.async.stateUnavailableDetail')}
          </Box>
        </ExpandableSection>
      )}

      {stateQuery.isLoading && (
        <Box textAlign="center" padding="s">
          <Spinner />
        </Box>
      )}
    </SpaceBetween>
  );
};

export function createExecutionAsyncTaskExtension(
  descriptor: ExecutionTaskDescriptor,
): React.FC<{ params: ExecutionTaskExtensionParams }> {
  const ExecutionAsyncTask: React.FC<{
    params: ExecutionTaskExtensionParams;
  }> = ({ params }) => {
    const { token, engineUrl } = params;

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
          <ExecutionAsyncTaskContent descriptor={descriptor} token={token} />
        </EngineDatabaseApiContext.TRPCProvider>
      </QueryClientProvider>
    );
  };
  ExecutionAsyncTask.displayName = `ExecutionAsyncTask(${descriptor.name})`;
  return ExecutionAsyncTask;
}
