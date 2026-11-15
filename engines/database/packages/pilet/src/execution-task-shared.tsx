/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Pieces shared by the execution workflows' user task and async task pages.
 *
 * Every execution task is a thin instance of one of two engine-side
 * factories, so their tRPC surface is identical apart from the subrouter key:
 * `execution.<taskName>.getState`, `.getGuidance`, and, for user tasks,
 * `.proceed`. `useExecutionTaskProcedures` resolves that key at runtime so one
 * component serves every task.
 */
import React, { useEffect } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Spinner from '@cloudscape-design/components/spinner';
import { useTranslation } from 'react-i18next';

import type { useEngineDatabaseApi } from './api-client';
import { GuidanceMarkdown } from './guidance-markdown';
import {
  executionTaskPosition,
  type ExecutionTaskDescriptor,
} from './execution-task-descriptors';

/** Params the shell passes into a task's extension slot (see the frontend's
 * `tasks/$token` route and the migration details split panel). */
export interface ExecutionTaskExtensionParams {
  token: string;
  engineUrl: string;
  migrationId: string;
  waveId?: string;
  waveName?: string;
  navigate: (path: string) => void;
}

type EngineApi = ReturnType<typeof useEngineDatabaseApi>;

/**
 * The procedure group for one execution task.
 *
 * Borrowed from a concrete task rather than described by hand: every entry
 * under the engine's `execution` router is an instantiation of the same two
 * factories, so `ua1DbaQuiesce`'s type is `getState`/`getGuidance`/`proceed`
 * with the right `queryOptions` overloads already attached. Indexing 20
 * distinct generated types by a runtime string still needs a cast, but this way
 * the cast lands on a real tRPC type and `useQuery`/`useMutation` keep their
 * inference — a hand-written `Record<string, unknown>` shape silently erased
 * both.
 *
 * Async tasks have no `proceed`; only `ExecutionUserTask` reaches for it, and
 * `execution-task-descriptors.test.ts` asserts the user/async split matches the
 * engine's own metadata.
 */
export type ExecutionTaskProcedures = EngineApi['execution']['ua1DbaQuiesce'];

export function useExecutionTaskProcedures(
  api: EngineApi,
  taskName: string,
): ExecutionTaskProcedures {
  const group = (api.execution as unknown as Record<string, unknown>)[taskName];
  if (!group) {
    throw new Error(
      `The database engine exposes no execution.${taskName} procedures — ` +
        'the pilet and the engine are out of step (check router.ts registers this task).',
    );
  }
  return group as ExecutionTaskProcedures;
}

const GUIDANCE_REFRESH_MS = 10_000;

/**
 * The task's guidance, which shows the progress MAT makes: fetched again
 * until the task is done, and once more when it is, unless it fails to load.
 * Not gated on the task's state: the guidance is most wanted where the state
 * is missing, such as a task that failed before writing it.
 */
export function useGuidance(
  procedures: ExecutionTaskProcedures,
  token: string,
  done: boolean,
) {
  const query = useQuery({
    ...procedures.getGuidance.queryOptions({ token }),
    refetchInterval: (guidance) =>
      done || guidance.state.error ? false : GUIDANCE_REFRESH_MS,
  });
  const { refetch } = query;
  useEffect(() => {
    if (done) void refetch();
  }, [done, refetch]);
  return query;
}

/**
 * The caption under a task's heading: who runs it, where it sits, and its
 * short id. The heading is the action. Short ids restart per stage and skip
 * values, so they don't read as a sequence: this line gives the position
 * ("step 5 of 5 in DataPump only") instead, and keeps the id last and dimmed, for
 * finding the task in the workflow diagram.
 */
export const ExecutionTaskCaption: React.FC<{
  descriptor: ExecutionTaskDescriptor;
}> = ({ descriptor }) => {
  const { t } = useTranslation('engine-database');
  const stepOfStage = executionTaskPosition(descriptor);
  const stage = t(`executionTask.stage.${descriptor.stage}`);

  const runner = t(
    descriptor.type === 'async'
      ? 'executionTask.async.matRunsThis'
      : 'executionTask.user.dbaRunsThis',
  );
  const position = stepOfStage
    ? t('executionTask.position.stageStep', { ...stepOfStage, stage })
    : stage;

  return (
    <Box variant="span" color="text-body-secondary" fontSize="body-s">
      {runner}
      {' · '}
      {position}
      {descriptor.conditional && (
        <>
          {' · '}
          {t('executionTask.position.conditional')}
        </>
      )}
      {descriptor.shortId && (
        <>
          {' · '}
          {t('executionTask.position.internalId', { id: descriptor.shortId })}
        </>
      )}
    </Box>
  );
};

/**
 * The guidance markdown, or the reason it is not there.
 *
 * Falling back to a visible "no guidance" message rather than rendering nothing
 * is the whole point: a blank task body is indistinguishable from a page that
 * failed to load, which is what sent operators to the procedure document in the
 * first place.
 */
export const GuidanceBody: React.FC<{
  query: Pick<
    UseQueryResult<{ markdown: string }, { message: string }>,
    'isLoading' | 'error' | 'data'
  >;
}> = ({ query }) => {
  const { t } = useTranslation('engine-database');

  if (query.isLoading) {
    return (
      <Box textAlign="center" padding="l">
        <Spinner size="large" />
      </Box>
    );
  }
  if (query.error) {
    return (
      <Alert type="error" header={t('common.errorLoadingGuidance')}>
        {query.error.message}
      </Alert>
    );
  }
  if (query.data?.markdown) {
    return (
      <Box padding="s">
        <GuidanceMarkdown markdown={query.data.markdown} />
      </Box>
    );
  }
  return (
    <Box padding="l" textAlign="center" color="text-body-secondary">
      {t('common.noGuidanceAvailable')}
    </Box>
  );
};
