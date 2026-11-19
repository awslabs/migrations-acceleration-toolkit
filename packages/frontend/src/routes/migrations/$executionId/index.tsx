/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Migration Overview Route
 *
 * The primary migration view showing:
 * - Migration name heading with status and duration underneath, plus the
 *   edit/cancel/delete actions
 * - Tabs: the task board, the migration's phases (details, workflow diagram and
 *   task timeline per phase), its resources and its dashboards
 * - A side panel carrying the migration's notes and the selected task
 */

import {
  Alert,
  Box,
  Button,
  ContentLayout,
  Flashbar,
  type FlashbarProps,
  Header,
  Modal,
  SpaceBetween,
  SplitPanel,
  Spinner,
  StatusIndicator,
  Tabs,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { CancelMigrationModal } from '../../../components/CancelMigrationModal';
import { DurationPopover } from '../../../components/DurationPopover';
import { ExecutionStatusIndicator } from '../../../components/ExecutionStatusIndicator';
import { ExtensionSlot } from 'piral-core';
import { MigrationDashboardTabs } from '../../../components/MigrationDashboard/MigrationDashboardTabs';
import MigrationAccess from '../../../components/MigrationAccess';
import { useCanCall } from '../../../hooks/useCanCall';
import { useMigrationPermissions } from '../../../hooks/useMigrationPermissions';
import { MigrationKanbanBoard } from '../../../components/MigrationKanbanBoard';
import MigrationNotes from '../../../components/MigrationNotes';
import { MigrationResources } from '../../../components/MigrationResources';
import {
  MigrationWorkflow,
  type MigrationWorkflowExecution,
} from '../../../components/MigrationWorkflow';
import { TabLabelWithInfo } from '../../../components/TabLabelWithInfo';
import { formatDefaultMigrationName } from '../../../utils/migration-name';
import { parseCalledElement } from '../../../utils/bpmn-xml-utils';
import {
  resolveEngineUrl,
  taskScopedEngineUrl,
} from '../../../utils/resolve-engine-url';
import { useAppLayout } from '../../../hooks/useAppLayout';
import { useBackend, useBackendClient } from '../../../hooks/useBackend';
import { useReadyEnginesQuery } from '../../../hooks/useEnginesQuery';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useTaskLabel } from '../../../utils/useTaskLabel';
import { useTranslation } from 'react-i18next';

export interface MigrationSearchParams {
  /**
   * Note to highlight. Notes live in the details side panel rather than on a
   * page of their own, so a link to a note is a link to this page that opens
   * the panel on the notes tab.
   */
  noteId?: string;
}

const REFETCH_INTERVAL_MS = 10_000;

export const Route = createFileRoute('/migrations/$executionId/')({
  component: RouteComponent,
  validateSearch: (search: Record<string, unknown>): MigrationSearchParams => ({
    noteId: typeof search.noteId === 'string' ? search.noteId : undefined,
  }),
});

function RouteComponent() {
  const { executionId } = Route.useParams();
  const { noteId } = Route.useSearch();
  const navigate = useNavigate();
  const backend = useBackend();
  const { t } = useTranslation('migrations');
  const taskLabel = useTaskLabel();
  const { setSplitPanel, setSplitPanelOpen } = useAppLayout();

  // The URL param is the migration UUID (not an execution instance ID)
  const migrationId = executionId;
  // Migration-scoped, so it cannot come from the shell's global set: a user may
  // administer one migration and not be able to open another.
  const { can: canInMigration } = useMigrationPermissions(migrationId);
  const canAdministerAccess =
    canInMigration('migration:role.manage') ||
    canInMigration('migration:role.assign');
  // Controls are gated by the **call** they make, resolved against the backend's own
  // policy table (see useCanCall) rather than by a permission string copied into this
  // file. Edit and Cancel both go through `migrations.update`; Delete and Start-wave
  // have their own entries.
  const canCall = useCanCall(migrationId);
  const canEditMigration = canCall('migrations.update');
  const canCancelMigration = canCall('migrations.update');
  const canDeleteMigration = canCall('migrations.delete');
  const canStartWave = canCall('migrations.startWave');

  // Fetch the migration entity to get the assessment execution ID.
  //
  // Polling **stops on failure**. A refused or missing migration is not a transient
  // condition: a tab left open on a migration that was deleted, or that the viewer may no
  // longer see, otherwise re-asks once a second forever — 702 refusals in 26 minutes on
  // the dev instance — while showing the user nothing but "Loading…".
  const { data: migrationData, isPending: isMigrationPending } = useQuery({
    ...backend.migrations.getMigration.queryOptions({ migrationId }),
    refetchInterval: (query) =>
      query.state.error ? false : REFETCH_INTERVAL_MS,
    retry: false,
  });

  const migration = migrationData?.migration;
  const assessmentExecutionId = migration?.assessmentExecutionId;
  // What each wave card's `mat:entityFilter` is matched against.
  const entityMetadata = useMemo(
    () =>
      migration?.entities
        ? Object.fromEntries(
            migration.entities.map((e) => [e.id, e.metadata ?? {}]),
          )
        : undefined,
    [migration?.entities],
  );

  // Subscribe to the assessment execution state via WebSocket push
  const { data: execution, error } = useSubscription(
    backend.migrations.subscribeState.subscriptionOptions(
      { instanceId: assessmentExecutionId || '' },
      { enabled: !!assessmentExecutionId },
    ),
  );

  // The workflow this migration runs, read through the migration itself: whoever
  // opens this page is a member, and the authoring read (`workflows.get`) is gated on
  // a global permission they do not hold.
  const { data: workflowQueryData, error: workflowError } = useQuery({
    ...backend.migrations.getWorkflow.queryOptions({
      migrationId,
      target: 'migration',
    }),
    retry: false,
  });

  const workflowName = workflowQueryData?.version?.name;
  const wavePlan = migration?.wavePlan;

  // The paired execution workflow (wave swimlanes), which the same read returns for
  // this migration — the `:execution` twin is resolved server-side from the record.
  const { data: executionWorkflowData } = useQuery({
    ...backend.migrations.getWorkflow.queryOptions({
      migrationId,
      target: 'execution',
    }),
    retry: false,
  });

  // Start wave mutation
  const startWaveMutation = useMutation({
    ...backend.migrations.startWave.mutationOptions(),
  });

  const [activePageTabId, setActivePageTabId] = useState('board');

  // Cancel/delete migration state
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const deleteMigrationMutation = useMutation({
    ...backend.migrations.delete.mutationOptions(),
    onSuccess: () => {
      navigate({ to: '/migrations' });
    },
  });

  // Fetch tasks for the migration (across all executions: assessment + waves)
  const { data: tasksData, isPending: isTasksPending } = useQuery({
    ...backend.tasks.list.queryOptions({ migrationId }),
    refetchInterval: REFETCH_INTERVAL_MS,
  });

  // Refetch tasks whenever the execution items set changes (e.g., a re-entered
  // user task). Without this, the polled list lags by up to 5s and cards rely
  // on the stale-prone $metadata.taskToken fallback.
  const queryClient = useQueryClient();
  const execItemsSignal = useMemo(
    () => execution?.items?.map((i) => i.id).join('|') ?? '',
    [execution?.items],
  );
  useEffect(() => {
    if (!execItemsSignal) return;
    queryClient.invalidateQueries({
      queryKey: backend.tasks.list.queryKey({ migrationId }),
    });
  }, [execItemsSignal, migrationId, queryClient, backend.tasks.list]);

  // Collect unique engine names from tasks
  const engineNames = useMemo(() => {
    if (!tasksData?.tasks) return [];
    return [...new Set(tasksData.tasks.map((t) => t.engineName))];
  }, [tasksData?.tasks]);

  // Engines, to resolve their URLs — from the public read, since a member of this
  // migration holds no global engine permission (design §9.1).
  const { data: enginesData, isPending: isEnginesPending } =
    useReadyEnginesQuery({
      enabled: engineNames.length > 0,
    });

  // ─── Flashbar notifications ───────────────────────────────────────────────
  const [flashItems, setFlashItems] = useState<
    FlashbarProps.MessageDefinition[]
  >([]);
  const nextFlashId = useRef(0);

  const addFlashItem = useCallback(
    (
      item: Omit<
        FlashbarProps.MessageDefinition,
        'id' | 'dismissible' | 'onDismiss'
      >,
    ) => {
      const id = `flash-${nextFlashId.current++}`;
      setFlashItems((prev) => [
        {
          ...item,
          id,
          dismissible: true,
          onDismiss: () => setFlashItems((p) => p.filter((i) => i.id !== id)),
        },
        ...prev,
      ]);
    },
    [],
  );

  const handleTaskChange = useCallback(
    (
      changes: Array<{
        name: string;
        from: string;
        to: string;
      }>,
    ) => {
      const columnLabel = (status: string) => {
        const key = status === 'in-progress' ? 'inProgress' : status;
        return t(`taskBoard.column.${key}`);
      };
      for (const change of changes) {
        const type =
          change.to === 'completed'
            ? 'success'
            : change.to === 'failed'
              ? 'error'
              : 'info';
        addFlashItem({
          type,
          content: t('taskBoard.notification.taskMoved', {
            name: change.name,
            from: columnLabel(change.from),
            to: columnLabel(change.to),
          }),
        });
      }
    },
    [addFlashItem, t],
  );

  // Resolver for sub-workflow XML (CallActivity nested workflows)
  const backendClient = useBackendClient();
  const backendClientRef = useRef(backendClient);
  backendClientRef.current = backendClient;
  const subWorkflowResolver = useCallback(
    async (calledElement: string): Promise<string | null> => {
      const { workflowName, versionId } = parseCalledElement(calledElement);
      if (!workflowName || !versionId) return null;
      try {
        const result = await backendClientRef.current.workflows.get.query({
          workflowId: workflowName,
          version: versionId,
        });
        return result?.version?.xml || null;
      } catch {
        return null;
      }
    },
    [],
  );

  // Same lookup for the workflow diagram, which resolves a called workflow from
  // its already-parsed name and version rather than from the raw attribute.
  const diagramSubWorkflowResolver = useCallback(
    async (workflowName: string, versionId: string): Promise<string | null> => {
      try {
        const result = await backendClientRef.current.workflows.get.query({
          workflowId: workflowName,
          version: versionId,
        });
        return result?.version?.xml || null;
      } catch {
        return null;
      }
    },
    [],
  );

  const migrationLoading = isMigrationPending;
  const executionLoading = !!assessmentExecutionId && !execution && !error;
  const tasksLoading = isTasksPending;
  const workflowLoading =
    !!execution?.workflowId && !workflowQueryData?.version?.xml;
  const isLoading =
    migrationLoading || executionLoading || tasksLoading || workflowLoading;

  // ─── Selected task for split panel ────────────────────────────────────────
  const [selectedTaskToken, setSelectedTaskToken] = useState<string | null>(
    null,
  );
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [splitPanelActiveTab, setSplitPanelActiveTab] = useState('notes');
  // When off (default), task clicks navigate to the full task screen; when on,
  // they open the task in the side panel.
  const [openInSidePanel, setOpenInSidePanel] = useState(false);

  // Arriving with ?noteId (e.g. from a link the agent sent) reveals the note:
  // notes only exist in the side panel, so open it on the notes tab.
  useEffect(() => {
    if (!noteId) return;
    setSplitPanelActiveTab('notes');
    setSplitPanelOpen(true);
  }, [noteId, setSplitPanelOpen]);

  // Resolve the selected task's pilet extension slot and engine URL
  const selectedTaskWithUrl = useMemo(() => {
    if (!selectedTaskToken || !tasksData?.tasks) return null;
    const task = tasksData.tasks.find((t) => t.token === selectedTaskToken);
    if (!task?.extensionSlot) return null;
    const engineUrl = resolveEngineUrl(task.engineName, enginesData?.engines);
    return { ...task, engineUrl };
  }, [selectedTaskToken, tasksData?.tasks, enginesData?.engines]);

  // ─── Wave execution items (polled per wave with executionId) ──────────────
  const wavesWithExecution = useMemo(
    () =>
      (wavePlan?.waves ?? []).filter(
        (w): w is typeof w & { executionId: string } => !!w.executionId,
      ),
    [wavePlan?.waves],
  );

  const waveExecutionQueries = useQueries({
    queries: wavesWithExecution.map((w) => ({
      ...backend.migrations.get.queryOptions({ instanceId: w.executionId }),
      refetchInterval: REFETCH_INTERVAL_MS,
    })),
  });

  // ─── Descendant execution items (from nested workflows / CallActivities) ──
  // Discovers all descendant execution IDs by traversing execution data recursively.
  // Builds a prefix map (childInstanceId → compound CallActivity path) for scoping.
  // Builds a swimlane map (childInstanceId → swimlane ID) for column placement.

  // Collect child instance IDs from execution data objects
  const collectChildren = useCallback(
    (
      data: Record<string, unknown>,
      swimlaneId: string,
      ids: string[],
      prefixMap: Map<string, string>,
      swimlaneMap: Map<string, string>,
    ) => {
      for (const [key, value] of Object.entries(data)) {
        const metadata = (value as any)?.$metadata;
        if (metadata?.childInstanceId) {
          ids.push(metadata.childInstanceId);
          prefixMap.set(metadata.childInstanceId, key);
          swimlaneMap.set(metadata.childInstanceId, swimlaneId);
        }
      }
    },
    [],
  );

  // Seed from assessment + wave execution data (computed, not effect-driven)
  const { descendantIds, execIdToPrefix, execIdToSwimlane } = useMemo(() => {
    const ids: string[] = [];
    const prefixMap = new Map<string, string>();
    const swimlaneMap = new Map<string, string>();

    if (execution?.data) {
      collectChildren(
        execution.data as Record<string, unknown>,
        'assessment',
        ids,
        prefixMap,
        swimlaneMap,
      );
    }

    for (const [idx, wave] of wavesWithExecution.entries()) {
      const data = waveExecutionQueries[idx]?.data?.data as
        | Record<string, unknown>
        | undefined;
      if (data) collectChildren(data, wave.id, ids, prefixMap, swimlaneMap);
    }

    return {
      descendantIds: ids,
      execIdToPrefix: prefixMap,
      execIdToSwimlane: swimlaneMap,
    };
  }, [
    execution?.data,
    wavesWithExecution,
    waveExecutionQueries,
    collectChildren,
  ]);

  // Query all known descendant executions. As deeper levels are discovered
  // (via the expansion memo below), new IDs are added and queried on the next render.
  const [deepDescendantIds, setDeepDescendantIds] = useState<string[]>([]);
  const allQueryIds = useMemo(
    () => [...descendantIds, ...deepDescendantIds],
    [descendantIds, deepDescendantIds],
  );

  const descendantExecutionQueries = useQueries({
    queries: allQueryIds.map((instanceId) => ({
      ...backend.migrations.get.queryOptions({ instanceId }),
      refetchInterval: REFETCH_INTERVAL_MS,
    })),
  });

  // Expand deeper levels — discover grandchildren, great-grandchildren, etc.
  const { allDescendantIds, allExecIdToPrefix, allExecIdToSwimlane } =
    useMemo(() => {
      const allIds = [...descendantIds];
      const allPrefixes = new Map(execIdToPrefix);
      const allSwimlanes = new Map(execIdToSwimlane);
      const seen = new Set(descendantIds);

      for (const [idx, childId] of allQueryIds.entries()) {
        const data = descendantExecutionQueries[idx]?.data?.data as
          | Record<string, unknown>
          | undefined;
        if (!data) continue;
        const parentPrefix = allPrefixes.get(childId) || '';
        const parentSwimlane = allSwimlanes.get(childId);

        for (const [key, value] of Object.entries(data)) {
          const metadata = (value as any)?.$metadata;
          if (
            metadata?.childInstanceId &&
            !seen.has(metadata.childInstanceId)
          ) {
            seen.add(metadata.childInstanceId);
            allIds.push(metadata.childInstanceId);
            allPrefixes.set(
              metadata.childInstanceId,
              parentPrefix ? `${parentPrefix}/${key}` : key,
            );
            if (parentSwimlane) {
              allSwimlanes.set(metadata.childInstanceId, parentSwimlane);
            }
          }
        }
      }

      return {
        allDescendantIds: allIds,
        allExecIdToPrefix: allPrefixes,
        allExecIdToSwimlane: allSwimlanes,
      };
    }, [
      descendantIds,
      execIdToPrefix,
      execIdToSwimlane,
      allQueryIds,
      descendantExecutionQueries,
    ]);

  // When deeper descendants are discovered, add them to query list for next render
  useEffect(() => {
    const newDeep = allDescendantIds.slice(descendantIds.length);
    if (
      newDeep.length !== deepDescendantIds.length ||
      newDeep.some((id, i) => id !== deepDescendantIds[i])
    ) {
      setDeepDescendantIds(newDeep);
    }
  }, [allDescendantIds, descendantIds, deepDescendantIds]);

  // Build execution item groups: assessment + all descendants + wave executions
  const executionItemGroups = useMemo(() => {
    const groups: Array<{ executionId: string; items: any[] }> = [];
    if (assessmentExecutionId && execution?.items) {
      groups.push({
        executionId: assessmentExecutionId,
        items: execution.items,
      });
    }
    for (const [idx, childId] of allDescendantIds.entries()) {
      const items = descendantExecutionQueries[idx]?.data?.items;
      if (items?.length) {
        groups.push({ executionId: childId, items });
      }
    }
    for (const [idx, wave] of wavesWithExecution.entries()) {
      const items = waveExecutionQueries[idx]?.data?.items;
      if (items?.length) {
        groups.push({ executionId: wave.executionId, items });
      }
    }
    return groups;
  }, [
    assessmentExecutionId,
    execution?.items,
    allDescendantIds,
    descendantExecutionQueries,
    wavesWithExecution,
    waveExecutionQueries,
  ]);

  // ─── Workflow instances shown on the phases tab ───────────────────────────
  // The assessment runs the migration workflow; every wave runs a separate
  // instance of the paired wave-execution workflow, so a migration with waves
  // under way has several live instances rather than one.
  const workflowExecutions = useMemo(() => {
    // A phase's tasks for its timeline: the ones its own instance ran, plus the
    // ones its nested (CallActivity) instances ran — the same grouping the task
    // board uses to place a descendant's tasks in the phase's swimlane.
    const tasksOfPhase = (phaseId: string, instanceId: string) =>
      (tasksData?.tasks ?? []).filter(
        (task) =>
          task.instanceId === instanceId ||
          allExecIdToSwimlane.get(task.instanceId) === phaseId,
      );

    const instances: MigrationWorkflowExecution[] = [];
    const migrationVersion = workflowQueryData?.version;
    if (execution && migrationVersion?.xml) {
      instances.push({
        id: 'assessment',
        label: t('taskBoard.assessment'),
        execution,
        workflowVersion: migrationVersion,
        tasks: tasksOfPhase('assessment', execution.instanceId),
      });
    }
    const waveVersion = executionWorkflowData?.version;
    if (waveVersion?.xml) {
      for (const [idx, wave] of wavesWithExecution.entries()) {
        const waveExecution = waveExecutionQueries[idx]?.data;
        if (waveExecution) {
          instances.push({
            id: wave.id,
            label: wave.name,
            execution: waveExecution,
            workflowVersion: waveVersion,
            tasks: tasksOfPhase(wave.id, wave.executionId),
          });
        }
      }
    }
    return instances;
  }, [
    execution,
    workflowQueryData?.version,
    executionWorkflowData?.version,
    wavesWithExecution,
    waveExecutionQueries,
    tasksData?.tasks,
    allExecIdToSwimlane,
    t,
  ]);

  // Build and update the tabbed split panel content.
  // Note: splitPanelActiveTab is NOT in deps — tab switching is handled
  // by the Tabs component internally and shouldn't rebuild the panel.
  useEffect(() => {
    const tabs = [
      {
        id: 'notes',
        label: t('execution.migrationNotes'),
        content: (
          <MigrationNotes migrationId={migrationId} highlightNoteId={noteId} />
        ),
      },
    ];

    if (selectedTaskToken && !selectedTaskWithUrl) {
      tabs.push({
        id: 'task-details',
        label: t('execution.task'),
        content: (
          <Box textAlign="center" padding="xxl">
            <Spinner size="large" />
          </Box>
        ),
      });
    } else if (selectedTaskWithUrl) {
      const taskErrorAlert = selectedTaskWithUrl.error ? (
        <Alert type="error" header={t('execution.taskError')}>
          <SpaceBetween size="s">
            <Box>{selectedTaskWithUrl.error}</Box>
            <Box>{t('execution.taskFailedGuidance')}</Box>
          </SpaceBetween>
        </Alert>
      ) : null;

      tabs.push({
        id: 'task-details',
        // The engine's localised label where it supplies one, else the BPMN name.
        label: taskLabel(selectedTaskWithUrl),
        content:
          selectedTaskWithUrl.status === 'cancelled' ? (
            <Alert type="info">{t('execution.taskCancelled')}</Alert>
          ) : !selectedTaskWithUrl.token ? (
            // No token means the platform withheld the capability: this caller may not run
            // the task. The pilet cannot be pointed at a task-scoped engine URL without
            // one, so the panel says why rather than failing to load an extension.
            <Alert type="error">{t('execution.taskNotPermitted')}</Alert>
          ) : selectedTaskWithUrl.engineUrl ? (
            <SpaceBetween size="s">
              {taskErrorAlert}
              <Button
                variant="inline-link"
                iconAlign="right"
                iconName="arrow-right"
                // No token means the caller may not run this task, so there is no task
                // page for them to open.
                disabled={!selectedTaskWithUrl.token}
                onClick={() =>
                  selectedTaskWithUrl.token &&
                  navigate({
                    to: '/tasks/$token',
                    params: { token: selectedTaskWithUrl.token },
                  })
                }
              >
                {t('execution.openTask')}
              </Button>
              <ExtensionSlot
                key={selectedTaskWithUrl.token}
                name={selectedTaskWithUrl.extensionSlot!}
                params={{
                  token: selectedTaskWithUrl.token,
                  migrationId,
                  engineUrl: taskScopedEngineUrl(
                    selectedTaskWithUrl.engineUrl,
                    selectedTaskWithUrl.token,
                  ),
                  navigate: (path: string) => navigate({ to: path }),
                  // The waves a task can move a database to (Data Migration
                  // Settings); other pilets ignore it.
                  waves: wavePlan?.waves,
                }}
              />
            </SpaceBetween>
          ) : isEnginesPending ? (
            <Box textAlign="center" padding="xxl">
              <Spinner size="large" />
            </Box>
          ) : (
            <SpaceBetween size="s">
              {taskErrorAlert}
              <Alert type="warning">
                {t('execution.engineNotRunning')} (
                {selectedTaskWithUrl.engineName})
              </Alert>
            </SpaceBetween>
          ),
      });
    }
    setSplitPanel(
      <SplitPanel header="Migration Details">
        <Tabs
          activeTabId={splitPanelActiveTab}
          onChange={({ detail }) => setSplitPanelActiveTab(detail.activeTabId)}
          tabs={tabs}
        />
      </SplitPanel>,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    executionId,
    noteId,
    setSplitPanel,
    selectedTaskWithUrl,
    selectedTaskToken,
    isEnginesPending,
    splitPanelActiveTab,
  ]);

  // Cleanup only on unmount (route change) — don't close on every re-render
  useEffect(() => {
    return () => {
      setSplitPanel(undefined);
      setSplitPanelOpen(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executionId]);

  if (isLoading) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.loading')}</Header>}
      >
        <Box textAlign="center" padding="xxl">
          {t('execution.loadingDetails')}
        </Box>
      </ContentLayout>
    );
  }

  if (error || !execution) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.notFound')}</Header>}
      >
        <Alert type="error">
          {error?.message || t('execution.notFoundMessage')}
        </Alert>
      </ContentLayout>
    );
  }

  // Get status indicator — use migration status if available, otherwise execution status
  const getStatusIndicator = () => {
    if (migration) {
      switch (migration.status) {
        case 'running':
          return (
            <StatusIndicator
              type="in-progress"
              iconAriaLabel={t('execution.status')}
            >
              {t('execution.statusRunning')}
            </StatusIndicator>
          );
        case 'completed':
          return (
            <StatusIndicator
              type="success"
              iconAriaLabel={t('execution.status')}
            >
              {t('execution.statusCompleted')}
            </StatusIndicator>
          );
        case 'failed':
          return (
            <StatusIndicator type="error" iconAriaLabel={t('execution.status')}>
              {t('execution.statusTerminated')}
            </StatusIndicator>
          );
        case 'cancelled':
          return (
            <StatusIndicator
              type="stopped"
              iconAriaLabel={t('execution.status')}
            >
              {t('execution.statusCancelled')}
            </StatusIndicator>
          );
      }
    }

    // Fallback to execution status
    return <ExecutionStatusIndicator status={execution.status} />;
  };

  const isTerminal =
    migration &&
    ['completed', 'failed', 'cancelled'].includes(migration.status);

  // The orchestrator reports both a failed and a cancelled run as 'terminated',
  // which the board badges as "cancelled". Only the migration knows which it was.
  const assessmentSwimlaneStatus =
    execution.status === 'terminated' && migration?.status !== 'cancelled'
      ? 'failed'
      : execution.status;

  // Calculate overall migration duration timestamps for DurationPopover
  // Use createdAt from migration entity (spans all waves), fall back to assessment execution
  const migrationStartedAt = migration?.createdAt ?? execution.startedAt;
  // For end time: only set when migration is terminal; otherwise null → DurationPopover uses Date.now()
  const migrationEndedAt = isTerminal ? migration.updatedAt : null;

  // The migration entity owns the name — it is what the edit page writes to.
  // The execution's own name is only a fallback for migrations created before
  // the entity carried one.
  const migrationName =
    migration?.name ||
    execution.name ||
    formatDefaultMigrationName(
      workflowName || execution.workflowId,
      execution.startedAt,
    );

  return (
    <ContentLayout
      header={
        <Header
          variant="h1"
          // Not every migration carries a description, and the heading reads as
          // unfinished without a subtitle, so fall back to a generic one.
          description={
            migration?.description || t('execution.descriptionPlaceholder')
          }
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              {/* Disabled rather than hidden, as everywhere else: a member who may
                  only view this migration should see that editing exists and is not
                  theirs, not wonder where the button went. Each of these is refused by
                  its own endpoint regardless. */}
              {migration && (
                <Button
                  disabled={!canEditMigration}
                  onClick={() =>
                    navigate({
                      to: '/migrations/$executionId/edit',
                      params: { executionId },
                    })
                  }
                >
                  {t('execution.editButton')}
                </Button>
              )}
              {migration?.status === 'running' && (
                <Button
                  disabled={!canCancelMigration}
                  onClick={() => setShowCancelModal(true)}
                >
                  {t('execution.cancelButton')}
                </Button>
              )}
              {isTerminal && (
                <Button
                  disabled={!canDeleteMigration}
                  onClick={() => setShowDeleteModal(true)}
                >
                  {t('execution.deleteButton')}
                </Button>
              )}
            </SpaceBetween>
          }
        >
          {migrationName}
        </Header>
      }
    >
      <SpaceBetween size="l">
        {flashItems.length > 0 && <Flashbar items={flashItems} stackItems />}

        {/* Cancellation alert (non-dismissable) */}
        {migration?.status === 'cancelled' && migration.statusReason && (
          <Alert type="warning">
            {t('execution.cancelledAlert', {
              reason: migration.statusReason,
            })}
          </Alert>
        )}

        <SpaceBetween direction="horizontal" size="xs">
          {getStatusIndicator()}
          {migrationStartedAt && (
            <>
              <span>|</span>
              <DurationPopover
                startedAt={migrationStartedAt}
                endedAt={migrationEndedAt}
              />
            </>
          )}
          {/* Only when there is a creator to name — migrations from before the
              platform recorded one would otherwise show a dangling separator. */}
          {migration?.createdBy && (
            <>
              <span>|</span>
              <Box variant="span">
                {t('execution.createdBy', { name: migration.createdBy })}
              </Box>
            </>
          )}
        </SpaceBetween>

        {/* Cancel migration modal */}
        <CancelMigrationModal
          migrationId={migrationId}
          visible={showCancelModal}
          onDismiss={() => setShowCancelModal(false)}
        />

        {/* Delete migration modal */}
        <Modal
          visible={showDeleteModal}
          onDismiss={() => setShowDeleteModal(false)}
          header={t('execution.deleteModal.title')}
          footer={
            <Box float="right">
              <SpaceBetween direction="horizontal" size="xs">
                <Button
                  variant="link"
                  onClick={() => setShowDeleteModal(false)}
                >
                  {t('planWaves.cancel')}
                </Button>
                <Button
                  variant="primary"
                  loading={deleteMigrationMutation.isPending}
                  onClick={() => {
                    deleteMigrationMutation.mutate({ migrationId });
                  }}
                >
                  {t('execution.deleteModal.confirm')}
                </Button>
              </SpaceBetween>
            </Box>
          }
        >
          {t('execution.deleteModal.description')}
        </Modal>

        {/* Workflow load error */}
        {workflowError && <Alert type="error">{workflowError.message}</Alert>}

        <Tabs
          activeTabId={activePageTabId}
          onChange={({ detail }) => setActivePageTabId(detail.activeTabId)}
          tabs={[
            {
              id: 'board',
              label: (
                <TabLabelWithInfo
                  text={t('taskBoard.title')}
                  topic="migration.taskBoard"
                />
              ),
              // Stays mounted once viewed, so board-local state (collapsed and
              // hidden swimlanes, view prefs) survives switching tabs.
              contentRenderStrategy: 'lazy' as const,
              content: workflowQueryData?.version?.xml ? (
                <MigrationKanbanBoard
                  entityMetadata={entityMetadata}
                  workflowXml={workflowQueryData.version.xml}
                  executionWorkflowXml={executionWorkflowData?.version?.xml}
                  executionItemGroups={executionItemGroups}
                  tasks={tasksData?.tasks ?? []}
                  selectedCardId={selectedCardId}
                  waves={[
                    {
                      id: 'assessment',
                      name: t('taskBoard.assessment'),
                      order: 0,
                      entityIds: [],
                      status: assessmentSwimlaneStatus,
                      executionId: assessmentExecutionId,
                      startedAt: execution.startedAt,
                      completedAt: execution.endedAt,
                      isAssessment: true,
                    },
                    ...(wavePlan?.waves ?? []),
                  ]}
                  openInSidePanel={openInSidePanel}
                  onOpenInSidePanelChange={setOpenInSidePanel}
                  migrationStatus={migration?.status}
                  onTaskClick={(token, cardId) => {
                    if (openInSidePanel) {
                      setSelectedTaskToken(token);
                      setSelectedCardId(cardId);
                      setSplitPanelActiveTab('task-details');
                      setSplitPanelOpen(true);
                    } else {
                      navigate({
                        to: '/tasks/$token',
                        params: { token },
                      });
                    }
                  }}
                  onPlanWaves={
                    wavePlan && canCall('migrations.planWaves')
                      ? () =>
                          navigate({
                            to: '/migrations/$executionId/plan-waves',
                            params: { executionId },
                          })
                      : undefined
                  }
                  // Omitted entirely when the caller may not start a wave: the board
                  // treats the absence of the handler as "no Start control", which is
                  // its existing contract (see `onStartWave &&` there).
                  onStartWave={
                    canStartWave
                      ? (waveId) => {
                          startWaveMutation.mutate({ migrationId, waveId });
                        }
                      : undefined
                  }
                  onTaskChange={handleTaskChange}
                  subWorkflowResolver={subWorkflowResolver}
                  childExecIdToPrefix={allExecIdToPrefix}
                  childExecIdToSwimlane={allExecIdToSwimlane}
                />
              ) : null,
            },
            {
              id: 'phases',
              label: (
                <TabLabelWithInfo
                  text={t('execution.phasesTab')}
                  topic="migration.workflow"
                />
              ),
              // Lazy so the diagram is only parsed once the tab is first opened,
              // then keeps its layout, zoom and height across tab switches.
              contentRenderStrategy: 'lazy' as const,
              content: workflowExecutions.length ? (
                <MigrationWorkflow
                  executions={workflowExecutions}
                  onFetchSubWorkflow={diagramSubWorkflowResolver}
                />
              ) : null,
            },
            {
              id: 'resources',
              label: (
                <TabLabelWithInfo
                  text={t('resources:title')}
                  topic="migration.resources"
                />
              ),
              contentRenderStrategy: 'lazy' as const,
              content: <MigrationResources migrationId={migrationId} />,
            },
            // R4: who may work in this migration, and what each role grants. Shown
            // only to a caller who administers *this* migration — a permission that
            // is per-migration, so it is read here rather than taken from the shell.
            ...(canAdministerAccess
              ? [
                  {
                    id: 'access',
                    label: (
                      <TabLabelWithInfo
                        text={t('access.tab')}
                        topic="migration.access"
                      />
                    ),
                    contentRenderStrategy: 'lazy' as const,
                    content: <MigrationAccess migrationId={migrationId} />,
                  },
                ]
              : []),
            {
              id: 'dashboards',
              label: (
                <TabLabelWithInfo
                  text={t('execution.dashboardsTab')}
                  topic="migration.dashboards"
                />
              ),
              contentRenderStrategy: 'lazy' as const,
              content: (
                <MigrationDashboardTabs
                  migrationId={migrationId}
                  engineNames={engineNames}
                />
              ),
            },
          ]}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}
