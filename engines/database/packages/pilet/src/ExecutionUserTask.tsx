/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Task page for a User Task, one of the DBA's steps in an execution workflow.
 *
 * Renders the task's guidance markdown and whatever controls that task actually
 * needs, driven by its entry in `execution-task-descriptors.ts`: a plain
 * Proceed for most, a two-way verdict for a task whose whole purpose is a
 * branch decision, a checkbox for an opt-in, and a decision for each of the
 * wave's databases the task is for. The verdict and the checkbox send the
 * `decision` the task's gateway branches on.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
} from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Checkbox from '@cloudscape-design/components/checkbox';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import { useTranslation } from 'react-i18next';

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
import { WaveDatabaseTable } from './WaveDatabaseTable';
import { SourceHostsTable } from './SourceHostsTable';
import {
  ValidationDetails,
  ValidationHazards,
  type ValidatedDatabase,
} from './ValidationResults';
import {
  applicableRows,
  buildProceedEntities,
  decisionProblems,
  hasProblems,
  leavesWaveEmpty,
  initialDecisions,
  type DatabaseDecision,
  type WaveDatabaseRow,
} from './wave-database-decisions';

const ExecutionUserTaskContent: React.FC<{
  descriptor: ExecutionTaskDescriptor;
  token: string;
}> = ({ descriptor, token }) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const procedures = useExecutionTaskProcedures(api, descriptor.name);
  const taskName = descriptor.name;

  const stateQuery = useQuery({
    ...procedures.getState.queryOptions({ token }),
    retry: 10,
    retryDelay: 2000,
  });

  // Some pages show progress MAT makes while the task waits, such as Ready to
  // cut over's log restores.
  const guidanceQuery = useGuidance(
    procedures,
    token,
    stateQuery.data?.status === 'completed',
  );

  const proceedMutation = useMutation(
    procedures.proceed.mutationOptions({
      onSuccess: () => {
        stateQuery.refetch();
      },
      onError: (err: unknown) => {
        console.error(`[${taskName}] Failed to proceed:`, err);
      },
    }),
  );

  // A checkbox opt-in defaults to the branch that adds no detour, matching its
  // gateway's BPMN `default` flow.
  const [optIn, setOptIn] = useState(false);

  // Every database of the wave, when the wave has a roster (the engine reads
  // it). Without one — a single-database caller from before waves held several
  // — the page keeps the single form below.
  const rows = stateQuery.data?.entities as
    | Record<string, WaveDatabaseRow>
    | undefined;
  const perDatabase = rows !== undefined && Object.keys(rows).length > 0;
  // UA3: each database's last comparison result, for the warning and details
  // around the table (06 §6.16).
  const validated: ValidatedDatabase[] = rows
    ? Object.values(rows).flatMap((row) =>
        row.validation
          ? [{ dbIdentifier: row.dbIdentifier, validation: row.validation }]
          : [],
      )
    : [];
  const [decisions, setDecisions] = useState<
    Record<string, DatabaseDecision> | undefined
  >();
  // Start from the defaults once the rows arrive; the operator's choices then
  // belong to the page, not to whatever a refetch returns.
  useEffect(() => {
    if (rows && decisions === undefined) setDecisions(initialDecisions(rows));
  }, [rows, decisions]);
  const problems = useMemo(
    () => (rows ? decisionProblems(rows, decisions ?? {}) : undefined),
    [rows, decisions],
  );
  const refreshPerDatabase = perDatabase && descriptor.offersRefresh === true;
  const refreshed = perDatabase
    ? applicableRows(rows)
        .filter(([id]) => decisions?.[id]?.result === 'refresh')
        .map(([, row]) => row.dbIdentifier)
    : [];
  const emptiesWave = useMemo(
    () =>
      rows !== undefined &&
      (stateQuery.data?.status === 'completed'
        ? leavesWaveEmpty(
            rows,
            Object.fromEntries(
              Object.entries(rows).map(([id, row]) => [
                id,
                row.result ? { result: row.result } : undefined,
              ]),
            ),
          )
        : leavesWaveEmpty(rows, decisions ?? {})),
    [rows, decisions, stateQuery.data?.status],
  );

  if (stateQuery.isLoading) {
    return (
      <Box textAlign="center" padding="l">
        <Spinner size="large" />
      </Box>
    );
  }

  // A missing state file does not hide the guidance. It used to return early
  // here, which meant a task that failed before recording its state showed an
  // error and nothing else — no account of what the step even was. The controls
  // are withheld (there is no task instance to proceed on) but the instructions
  // are not.
  const stateMissing = stateQuery.isError;
  const isCompleted = stateQuery.data?.status === 'completed';
  const canAct = !stateMissing && !isCompleted;
  const shownFailure = isCompleted ? undefined : stateQuery.data?.failure;

  const submit = (decision?: boolean) => {
    proceedMutation.mutate({
      token,
      ...(decision !== undefined ? { decision } : {}),
      ...(perDatabase
        ? { entities: buildProceedEntities(rows, decisions ?? {}) }
        : {}),
    });
  };

  const submitDisabled =
    proceedMutation.isPending ||
    (perDatabase ? problems === undefined || hasProblems(problems) : false);

  const setDecision = (id: string, next: DatabaseDecision) =>
    setDecisions((prev) => ({ ...prev, [id]: next }));

  // A task whose only purpose is a verdict gets no bare Proceed button: with
  // one, a DBA cannot tell which branch it would take. The emphasised button is
  // whichever value moves the migration forward — see DecisionControl.
  // On a wave, UA3's verdict is taken per database in the table, and the
  // engine works out the branch from it: the two whole-wave buttons would
  // only contradict the rows.
  const decision = refreshPerDatabase ? undefined : descriptor.decision;
  const actions = !canAct ? undefined : decision?.kind === 'choice' ? (
    <SpaceBetween size="xs" direction="horizontal">
      <Button
        onClick={() => submit(!decision.primaryValue)}
        loading={proceedMutation.isPending}
        disabled={submitDisabled}
      >
        {t(`executionTask.tasks.${taskName}.decisionSecondary`)}
      </Button>
      <Button
        variant="primary"
        onClick={() => submit(decision.primaryValue)}
        loading={proceedMutation.isPending}
        disabled={submitDisabled}
      >
        {t(`executionTask.tasks.${taskName}.decisionPrimary`)}
      </Button>
    </SpaceBetween>
  ) : (
    <Button
      variant="primary"
      onClick={() => submit(decision?.kind === 'checkbox' ? optIn : undefined)}
      loading={proceedMutation.isPending}
      disabled={submitDisabled}
    >
      {t('common.proceed')}
    </Button>
  );

  return (
    <SpaceBetween size="m">
      {isCompleted && !emptiesWave && (
        <Alert type="success" header={t('common.stepCompleted')}>
          {stateQuery.data?.autoProceeded
            ? t('executionTask.user.autoProceeded')
            : t('executionTask.user.completedMessage')}
        </Alert>
      )}

      {isCompleted && emptiesWave && (
        <Alert
          type="error"
          header={t('executionTask.databases.waveEmpty.endedHeader')}
        >
          {t('executionTask.databases.waveEmpty.ended')}
        </Alert>
      )}

      {stateMissing && (
        <Alert type="warning" header={t('common.errorLoadingTask')}>
          {t('executionTask.user.stateMissing')}
        </Alert>
      )}

      {shownFailure && (
        <Alert type="error" header={t('executionTask.user.lastAttemptFailed')}>
          <FailureMarkdown markdown={shownFailure} />
        </Alert>
      )}

      {proceedMutation.error && (
        <Alert type="error" header={t('executionTask.user.proceedFailed')}>
          {proceedMutation.error.message}
        </Alert>
      )}

      <Container
        header={
          <Header
            variant="h2"
            actions={actions}
            description={<ExecutionTaskCaption descriptor={descriptor} />}
          >
            {t(`executionTask.tasks.${taskName}.header`)}
          </Header>
        }
      >
        <GuidanceBody query={guidanceQuery} />
      </Container>

      {perDatabase && (
        <Container>
          <SpaceBetween size="l">
            {canAct && !!stateQuery.data?.sourceHosts?.length && (
              <SourceHostsTable hosts={stateQuery.data.sourceHosts} />
            )}
            {canAct && <ValidationHazards databases={validated} />}
            <WaveDatabaseTable
              rows={rows}
              decisions={decisions ?? {}}
              onChange={setDecision}
              readOnly={!canAct}
              offersRefresh={refreshPerDatabase}
              failureShown={!!shownFailure}
            />
            <ValidationDetails databases={validated} />
          </SpaceBetween>
        </Container>
      )}

      {canAct && refreshed.length > 0 && (
        <Alert type="info">
          {t('executionTask.databases.refreshNote', {
            dbs: refreshed.join(', '),
          })}
          {/* UA3: the approved ones wait for these at the same task. */}
          {refreshPerDatabase &&
            ` ${t('executionTask.databases.refreshWaitNote')}`}
        </Alert>
      )}

      {canAct && emptiesWave && (
        <Alert
          type="warning"
          header={t('executionTask.databases.waveEmpty.warningHeader')}
        >
          {t('executionTask.databases.waveEmpty.warning')}
        </Alert>
      )}

      {canAct && decision?.kind === 'checkbox' && (
        <Container
          header={
            <Header variant="h3">{t('executionTask.user.inputHeader')}</Header>
          }
        >
          <Checkbox
            checked={optIn}
            onChange={({ detail }) => setOptIn(detail.checked)}
            description={t(
              `executionTask.tasks.${taskName}.decisionDescription`,
            )}
          >
            {t(`executionTask.tasks.${taskName}.decisionLabel`)}
          </Checkbox>
        </Container>
      )}
    </SpaceBetween>
  );
};

export function createExecutionUserTaskExtension(
  descriptor: ExecutionTaskDescriptor,
): React.FC<{ params: ExecutionTaskExtensionParams }> {
  const ExecutionUserTask: React.FC<{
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
          <ExecutionUserTaskContent descriptor={descriptor} token={token} />
        </EngineDatabaseApiContext.TRPCProvider>
      </QueryClientProvider>
    );
  };
  ExecutionUserTask.displayName = `ExecutionUserTask(${descriptor.name})`;
  return ExecutionUserTask;
}
