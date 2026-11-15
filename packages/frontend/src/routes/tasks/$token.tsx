/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Task Detail Page
 *
 * Shows the pilet extension for a task as the main content.
 * Task metadata and migration notes are shown in a SplitPanel drawer
 * with tabs (Notes as default, Metadata as secondary).
 *
 * Auto-navigation: Subscribes to the task list for the same migration.
 * When the current task completes and a new started task appears,
 * automatically navigates to it. Toggle in the header to enable/disable.
 */

import {
  Alert,
  Badge,
  Box,
  Button,
  ColumnLayout,
  ContentLayout,
  Header,
  KeyValuePairs,
  Link,
  SpaceBetween,
  SplitPanel,
  Tabs,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useBackend, useBackendClient } from '../../hooks/useBackend';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ExtensionSlot } from 'piral-core';
import MigrationNotes from '../../components/MigrationNotes';
import { TaskStatusIndicator } from '../../components/TaskStatus';
import { useAppLayout } from '../../hooks/useAppLayout';
import {
  resolveEngineUrl,
  taskScopedEngineUrl,
} from '../../utils/resolve-engine-url';
import { type FollowTarget, nextTaskTarget } from '../../utils/next-task';
import { useReadyEnginesQuery } from '../../hooks/useEnginesQuery';
import { useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useTaskLabel } from '../../utils/useTaskLabel';
import { useTranslation } from 'react-i18next';

export const Route = createFileRoute('/tasks/$token')({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation('tasks');
  const taskLabel = useTaskLabel();
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const backend = useBackend();
  const backendClient = useBackendClient();
  const { setSplitPanel, setSplitPanelOpen, openHelpContent } = useAppLayout();

  // Track the active tab in the split panel
  const [activeTabId, setActiveTabId] = useState('notes');

  // Token of the task we are "following". While the task shown in the URL is the
  // followed one, finishing it automatically navigates to the next started task
  // in the same wave. A task becomes followed in one of two ways:
  //
  //   1. We navigated to it automatically. Each navigate() call below records its
  //      destination here. We only ever navigate to a task that was started at
  //      the time we picked it, so recording it up front means a chain keeps
  //      advancing even when a task finishes so fast that the first status we
  //      fetch for it already reads "completed".
  //   2. The user opened it while it was still running (the check below sets this
  //      on seeing status "started"). Opening a task that has already finished
  //      does not start following it, so reading a past task stays put.
  //
  // Following ends by itself at the end of a wave or workflow: no other task is
  // started, so there is nothing to navigate to and the page stays where it is.
  const followedTaskTokenRef = useRef<string | null>(null);

  const leftTokensRef = useRef(new Set<string>());
  const hasLeft = () => leftTokensRef.current.has(token);

  // Fetch task metadata
  const {
    data: taskData,
    isLoading,
    error,
  } = useQuery({
    ...backend.tasks.get.queryOptions({ token }),
    refetchInterval: 2000,
  });

  const task = taskData?.task;

  // Start following a task the user opened directly (from a link or the task
  // list) while it is still running, so it advances when it finishes. Tasks that
  // had already finished when opened are not followed.
  if (
    task &&
    task.token === token &&
    task.status === 'started' &&
    followedTaskTokenRef.current !== token
  ) {
    followedTaskTokenRef.current = token;
  }
  const autoNavEnabled = followedTaskTokenRef.current === token;

  // Resolve engine URL for the pilet extension slot. The public read, because whoever
  // works a task is a member of its migration and holds no global engine permission.
  const { data: enginesData } = useReadyEnginesQuery({
    enabled: !!task?.engineName,
  });

  const engineUrl = useMemo(
    () => resolveEngineUrl(task?.engineName, enginesData?.engines) ?? null,
    [task?.engineName, enginesData?.engines],
  );

  // Fetch the migration entity the task belongs to, for the heading's
  // description and the current task's wave name.
  const { data: migrationData } = useQuery({
    ...backend.migrations.getMigration.queryOptions({
      migrationId: task?.migrationId || '',
    }),
    enabled: !!task?.migrationId,
  });
  const migration = migrationData?.migration;

  const currentWaveName = useMemo(() => {
    if (!task?.waveId || !migration?.wavePlan?.waves) return undefined;
    const wave = migration.wavePlan.waves.find((w) => w.id === task.waveId);
    return wave?.name;
  }, [task?.waveId, migration?.wavePlan?.waves]);

  // Subscribe to task list for the same migration (for auto-navigation).
  const migrationIdForNav = task?.migrationId;
  const waveIdForNav = task?.waveId;
  const { data: migrationTasksData } = useSubscription(
    backend.tasks.subscribe.subscriptionOptions(
      {
        migrationId: migrationIdForNav || '',
      },
      {
        enabled: autoNavEnabled && !!migrationIdForNav,
      },
    ),
  );

  // Auto-navigate: when the task we're viewing reaches a terminal state
  // (completed or failed) and a new started task appears in the same migration,
  // navigate to it. We check both the task query AND the subscription data
  // for terminal status to react as quickly as possible.
  const currentTaskInSubscription = migrationTasksData?.tasks?.find(
    (t: any) => t.token === token,
  );
  const isTaskTerminal =
    task?.status === 'completed' ||
    task?.status === 'failed' ||
    currentTaskInSubscription?.status === 'completed' ||
    currentTaskInSubscription?.status === 'failed';

  // Where the workflow leads next, and whether this person may follow it there. The rule
  // lives in `nextTaskTarget`; a task with no token is one they may not work (the platform
  // withholds it), and following one used to navigate to `/tasks/undefined`.
  const followTarget = useCallback(
    (tasks: any[] | undefined) =>
      nextTaskTarget(tasks, {
        token,
        waveId: waveIdForNav,
        left: leftTokensRef.current,
      }),
    [token, waveIdForNav],
  );

  /**
   * Act on that decision. Returns true when it navigated, so the callers can stop looking.
   *
   * `myTasks` is a navigation too: the workflow moved on to something that is not this
   * person's to work, so their own list is the honest place to leave them.
   */
  const follow = useCallback(
    (target: FollowTarget) => {
      if (target.kind === 'stay') return false;

      leftTokensRef.current.add(token);
      if (target.kind === 'task') {
        followedTaskTokenRef.current = target.token;
        navigate({ to: '/tasks/$token', params: { token: target.token } });
        return true;
      }

      console.log(
        `[TaskPage] Next task${target.blockedBy ? ` (${target.blockedBy})` : ''} is not ` +
          `permitted for this user — going to My Tasks instead`,
      );
      navigate({ to: '/tasks' });
      return true;
    },
    [navigate, token],
  );

  // Try to auto-navigate from subscription data whenever it updates.
  // Also re-check when the task query refetches (isTaskTerminal may change).
  useEffect(() => {
    if (!autoNavEnabled || !isTaskTerminal || hasLeft()) {
      return;
    }

    // Try subscription data first
    if (migrationTasksData?.tasks) {
      if (follow(followTarget(migrationTasksData.tasks))) return;
    }

    // If subscription data doesn't have a next task yet, do an immediate
    // one-shot query to check (handles the case where subscription hasn't
    // polled since the task completed).
    if (migrationIdForNav && !hasLeft()) {
      backendClient.tasks.list
        .query({
          migrationId: migrationIdForNav,
        })
        .then((result) => {
          if (hasLeft()) return;
          follow(followTarget(result.tasks));
        })
        .catch(() => {});
    }
  }, [
    autoNavEnabled,
    isTaskTerminal,
    migrationTasksData?.tasks,
    task?.status,
    token,
    navigate,
    migrationIdForNav,
    backendClient,
    follow,
    followTarget,
  ]);

  // Fallback polling: when the current task is terminal but no new started task
  // has appeared in the subscription data yet, poll the task list directly.
  // This handles the race condition where the subscription poll saw the current
  // task complete before the next task was created in the task store.
  useEffect(() => {
    if (!autoNavEnabled || !isTaskTerminal || hasLeft() || !migrationIdForNav) {
      return;
    }

    // Only start fallback polling if subscription data doesn't already have somewhere to go
    if (
      migrationTasksData?.tasks &&
      followTarget(migrationTasksData.tasks).kind !== 'stay'
    ) {
      return; // subscription already has it, the other effect will handle it
    }

    let cancelled = false;
    const poll = async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt++) {
        // Wait 500ms between attempts (total: up to 5 seconds)
        await new Promise((r) => setTimeout(r, 500));
        if (cancelled || hasLeft()) return;

        try {
          const result = await backendClient.tasks.list.query({
            migrationId: migrationIdForNav,
          });
          if (cancelled || hasLeft()) return;
          if (follow(followTarget(result.tasks))) return;
        } catch {
          // Ignore query errors during polling
        }
      }

      // No next task found after polling — stay on the completed task so the
      // user can read its outcome and choose the next action from the alert.
    };

    poll();
    return () => {
      cancelled = true;
    };
  }, [
    autoNavEnabled,
    isTaskTerminal,
    migrationIdForNav,
    migrationTasksData?.tasks,
    token,
    navigate,
    backendClient,
    follow,
    followTarget,
  ]);

  // Build the metadata panel content
  const metadataPanelContent = useMemo(() => {
    if (!task) return null;

    return (
      <SpaceBetween size="l">
        <ColumnLayout columns={2} variant="text-grid">
          <KeyValuePairs
            items={[
              {
                label: t('metadata.token'),
                value: (
                  <Box variant="code" fontSize="body-s">
                    {task.token}
                  </Box>
                ),
              },
              {
                label: t('metadata.type'),
                value: <Badge>{task.type}</Badge>,
              },
              {
                label: t('metadata.status'),
                value: <TaskStatusIndicator status={task.status} />,
              },
              {
                label: t('metadata.name'),
                value: task.name,
              },
              {
                label: t('metadata.taskDefinition'),
                value: task.taskDefinitionName,
              },
            ]}
          />
          <KeyValuePairs
            items={[
              {
                label: t('metadata.migration'),
                value: (
                  <Link
                    onFollow={(e) => {
                      e.preventDefault();
                      navigate({
                        to: '/migrations/$executionId',
                        params: {
                          executionId: task.migrationId!,
                        },
                      });
                    }}
                  >
                    {task.migrationName || task.instanceId.slice(0, 8) + '...'}
                  </Link>
                ),
              },
              {
                label: t('metadata.engine'),
                value: task.engineName,
              },
              {
                label: t('metadata.started'),
                value: new Date(task.startedAt).toLocaleString(),
              },
              {
                label: t('metadata.finished'),
                value: task.finishedAt
                  ? new Date(task.finishedAt).toLocaleString()
                  : '-',
              },
            ]}
          />
        </ColumnLayout>
        {task.extensionSlot && (
          <KeyValuePairs
            items={[
              {
                label: t('metadata.extensionSlot'),
                value: (
                  <Box variant="code" fontSize="body-s">
                    {task.extensionSlot}
                  </Box>
                ),
              },
            ]}
          />
        )}
      </SpaceBetween>
    );
  }, [task, navigate, t]);

  // Build the split panel with tabs (Notes + Metadata)
  const splitPanelContent = useMemo(() => {
    if (!task) return null;

    return (
      <Tabs
        activeTabId={activeTabId}
        onChange={({ detail }) => setActiveTabId(detail.activeTabId)}
        tabs={[
          {
            id: 'notes',
            label: t('metadata.notes'),
            content: (
              <MigrationNotes
                migrationId={task.migrationId || task.instanceId}
                taskToken={task.token}
              />
            ),
          },
          {
            id: 'metadata',
            label: t('metadata.metadata'),
            content: metadataPanelContent,
          },
        ]}
      />
    );
  }, [task, activeTabId, metadataPanelContent, t]);

  // Open the split panel on mount only
  useEffect(() => {
    return () => {
      setSplitPanel(undefined);
      setSplitPanelOpen(false);
    };
  }, [setSplitPanel, setSplitPanelOpen]);

  // Update the split panel content when task data changes (without re-opening)
  useEffect(() => {
    if (!splitPanelContent) return;
    setSplitPanel(
      <SplitPanel header={t('detail.taskDetails')}>
        {splitPanelContent}
      </SplitPanel>,
    );
  }, [splitPanelContent, setSplitPanel, t]);

  // The task heading names the migration, so the migration's own description
  // reads as its subtitle. Not every migration carries one, and the heading
  // reads as unfinished without a subtitle, so fall back to the same generic
  // line the migration detail page uses (hence the migrations namespace).
  const migrationDescription =
    migration?.description || t('migrations:execution.descriptionPlaceholder');

  const taskErrorAlert = task?.error ? (
    <Alert type="error" header={t('detail.taskError')}>
      <SpaceBetween size="s">
        <Box>{task.error}</Box>
        <Box>{t('detail.taskFailedGuidance')}</Box>
      </SpaceBetween>
    </Alert>
  ) : null;

  if (isLoading) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('detail.loadingTitle')}</Header>}
      >
        <Box textAlign="center" padding="xxl">
          {t('detail.loadingDescription')}
        </Box>
      </ContentLayout>
    );
  }

  if (error || !task) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('detail.notFoundTitle')}</Header>}
      >
        <Alert type="error">
          {error?.message || t('detail.notFoundMessage')}
        </Alert>
      </ContentLayout>
    );
  }

  // The engine's localised label where it supplies one, else the BPMN name.
  const label = taskLabel(task);

  // Render pilet extension as full page content with migration name header
  if (task.extensionSlot) {
    if (task.status === 'cancelled') {
      return (
        <ContentLayout
          header={
            <Header variant="h1" description={migrationDescription}>
              {(task.migrationName || task.instanceId.slice(0, 8) + '...') +
                ' - ' +
                label}
            </Header>
          }
        >
          <Alert type="info">{t('detail.taskCancelled')}</Alert>
        </ContentLayout>
      );
    }

    // The platform withholds a task's token from a caller who may not run it — the token
    // is the capability the engine accepts — so its absence here *is* the refusal. Saying
    // so plainly beats rendering the pilet against an engine URL that cannot be scoped,
    // which is how this arrived as a bare "Error: extension".
    if (!task.token) {
      return (
        <ContentLayout
          header={
            <Header variant="h1" description={migrationDescription}>
              {(task.migrationName || task.instanceId.slice(0, 8) + '...') +
                ' - ' +
                label}
            </Header>
          }
        >
          <Alert type="error" header={t('detail.notPermittedTitle')}>
            {t('detail.notPermittedMessage')}
          </Alert>
        </ContentLayout>
      );
    }

    if (engineUrl) {
      return (
        <SpaceBetween size="s">
          <Header
            variant="h1"
            description={migrationDescription}
            actions={
              <Button
                onClick={() =>
                  navigate({
                    to: '/migrations/$executionId',
                    params: {
                      executionId: task.migrationId!,
                    },
                  })
                }
              >
                {t('detail.migrationOverview')}
              </Button>
            }
          >
            {(task.migrationName || task.instanceId.slice(0, 8) + '...') +
              ' - ' +
              label}
          </Header>
          {taskErrorAlert}
          <ExtensionSlot
            name={task.extensionSlot}
            params={{
              token: task.token,
              migrationId: task.migrationId!,
              waveId: task.waveId,
              waveName: currentWaveName,
              // Scoped to this task: the gateway authorizes every engine call against the
              // token in the path (see taskScopedEngineUrl).
              engineUrl: taskScopedEngineUrl(engineUrl, task.token),
              navigate: (path: string) => navigate({ to: path }),
              // The waves a task can move a database to (Data Migration
              // Settings); other pilets ignore it.
              waves: migration?.wavePlan?.waves,
              // Contextual help for an engine's own vocabulary is the engine's
              // to write, so a pilet hands the shell a rendered panel to show in
              // the info drawer rather than naming a topic the shell would have
              // to carry.
              openHelpPanel: openHelpContent,
            }}
          />
        </SpaceBetween>
      );
    }

    return (
      <Alert
        type="warning"
        header={t('detail.engineNotAvailable', { engineName: task.engineName })}
      >
        {t('detail.engineNotRunning')}
      </Alert>
    );
  }

  // No extension slot — show a summary of the task with its metadata visible in the split panel
  return (
    <ContentLayout
      header={
        <Header
          variant="h1"
          description={`${task.type} task · ${task.engineName}`}
        >
          {label}
        </Header>
      }
    >
      <Alert type="info">{t('detail.noExtension')}</Alert>
    </ContentLayout>
  );
}
