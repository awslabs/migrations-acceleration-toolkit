/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Badge,
  Box,
  Button,
  ButtonDropdown,
  ColumnLayout,
  Container,
  ContentLayout,
  Header,
  KeyValuePairs,
  Link,
  Modal,
  ProgressBar,
  SpaceBetween,
  Spinner,
  StatusIndicator,
  Table,
  TableProps,
  Tabs,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import RequirePermission from '../components/RequirePermission';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inferProcedureOutput } from '@trpc/server';
import { useTranslation } from 'react-i18next';

import { AppRouter } from ':mat/backend';
import { DefaultDashboardSection } from '../components/DashboardView/DefaultDashboardSection';
import { EngineStatusIndicator } from '../components/Engines/EngineStatusIndicator';
import { EngineSettingsTab } from '../components/Engines/EngineSettingsTab';
import { TaskTypeIcon } from '../components/Tasks/TaskTypeIcon';
import { useBackend, useBackendClient } from '../hooks/useBackend';

type EngineTabId =
  | 'workflows'
  | 'tasks'
  | 'mcpTools'
  | 'dashboard'
  | 'settings';

export interface EngineSearchParams {
  tab?: EngineTabId;
}

export const Route = createFileRoute('/engines/$engineId')({
  component: GuardedRouteComponent,
  validateSearch: (search: Record<string, unknown>): EngineSearchParams => ({
    tab:
      search.tab === 'workflows' ||
      search.tab === 'tasks' ||
      search.tab === 'mcpTools' ||
      search.tab === 'dashboard' ||
      search.tab === 'settings'
        ? search.tab
        : undefined,
  }),
});

/** R12: administrative page — gated on the permission its content needs. */
function GuardedRouteComponent() {
  return (
    <RequirePermission permission="platform:engine.view">
      <RouteComponent />
    </RequirePermission>
  );
}

// Progress event types matching backend schema
type EngineProgressEventType =
  | 'pulling'
  | 'pulled'
  | 'deploying'
  | 'running'
  | 'pull_failed'
  | 'deploy_failed'
  | 'stopping'
  | 'stopped'
  | 'waiting_for_engine'
  | 'engine_ready'
  | 'discovering_tasks'
  | 'tasks_registered'
  | 'discovery_failed'
  | 'deleting'
  | 'deleted'
  | 'ready'
  | 'error';

type ListTasksOutput = inferProcedureOutput<
  AppRouter['taskDefinitions']['list']
>;
type Task = ListTasksOutput['tasks'][number];

type ListMcpToolsOutput = inferProcedureOutput<
  AppRouter['engines']['listMcpTools']
>;
type McpTool = ListMcpToolsOutput['tools'][number];

function RouteComponent() {
  const { engineId } = Route.useParams();
  const { tab } = Route.useSearch();
  const nav = useNavigate();
  const api = useBackend(); // For tanstack query
  const client = useBackendClient(); // For subscriptions
  const queryClient = useQueryClient();
  const { t } = useTranslation('engines');

  // Engine data query
  const {
    data: engineData,
    isLoading: engineLoading,
    refetch: refetchEngine,
  } = useQuery({
    ...api.engines.getEngine.queryOptions({ engineId }),
    refetchInterval: 5000, // Refresh every 5 seconds
  });

  // Tasks query - filter by engine name
  const { data: tasksData, isLoading: tasksLoading } = useQuery({
    ...api.taskDefinitions.list.queryOptions({
      engineName: engineData?.engine?.name,
    }),
    enabled: !!engineData?.engine?.name,
  });

  // Workflows query - filter by engine name
  const { data: workflowsData, isLoading: workflowsLoading } = useQuery({
    ...api.workflows.list.queryOptions({
      engineName: engineData?.engine?.name,
    }),
    enabled: !!engineData?.engine?.name,
  });

  // MCP Tools query - only when engine is ready
  const { data: mcpToolsData, isLoading: mcpToolsLoading } = useQuery({
    ...api.engines.listMcpTools.queryOptions({ engineId }),
    enabled: engineData?.engine?.status === 'ready',
  });

  // Progress tracking state - updated from subscription
  const [progressEventType, setProgressEventType] =
    useState<EngineProgressEventType | null>(null);
  const [progressMessage, setProgressMessage] = useState<string | null>(null);
  const [totalTasks, setTotalTasks] = useState(0);
  const [hasError, setHasError] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Schema modal state
  const [schemaModalVisible, setSchemaModalVisible] = useState(false);
  const [schemaModalTitle, setSchemaModalTitle] = useState('');
  const [schemaModalContent, setSchemaModalContent] = useState<object | null>(
    null,
  );

  // Delete confirmation modal state
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);

  // Helper to reset progress state and set initial event type
  const initializeProgress = (initialEventType: EngineProgressEventType) => {
    setProgressEventType(initialEventType);
    setProgressMessage(null);
    setTotalTasks(0);
    setHasError(false);
    setErrorMessage(null);
  };

  // Mutations - don't reset progress on success, let subscription events drive the state
  const stopMutation = useMutation({
    ...api.engines.stopEngine.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
    },
  });

  const startMutation = useMutation({
    ...api.engines.startEngine.mutationOptions(),
    onSuccess: () => {
      // Don't reset progress - let subscription events drive the state
    },
  });

  const reloadMutation = useMutation({
    ...api.engines.reloadEngine.mutationOptions(),
    onSuccess: () => {
      // Don't reset progress - let subscription events drive the state
    },
  });

  const deleteMutation = useMutation({
    ...api.engines.deleteEngine.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: api.engines.listEngines.queryKey(),
      });
      nav({ to: '/engines' });
    },
  });

  // Progress calculation based on event type
  const getProgressPercentage = () => {
    switch (progressEventType) {
      // Container lifecycle
      case 'pulling':
        return 20;
      case 'pulled':
        return 40;
      case 'deploying':
        return 50;
      case 'running':
        return 60;
      // Task discovery
      case 'waiting_for_engine':
        return 65;
      case 'engine_ready':
        return 70;
      case 'discovering_tasks':
        return 80;
      case 'tasks_registered':
        return 95;
      case 'ready':
        return 100;
      // Stop/delete operations
      case 'stopping':
        return 50;
      case 'stopped':
        return 100;
      case 'deleting':
        return 50;
      case 'deleted':
        return 100;
      // Error states
      case 'pull_failed':
      case 'deploy_failed':
      case 'discovery_failed':
      case 'error':
        return 0;
      default:
        return 0;
    }
  };

  const getProgressMessage = () => {
    if (progressMessage) {
      return progressMessage;
    }
    switch (progressEventType) {
      case 'pulling':
        return t('progress.pulling');
      case 'pulled':
        return t('progress.pulled');
      case 'deploying':
        return t('progress.deploying');
      case 'running':
        return t('progress.running');
      case 'waiting_for_engine':
        return t('progress.waitingForEngine');
      case 'engine_ready':
        return t('progress.engineReady');
      case 'discovering_tasks':
        return t('progress.discoveringTasks');
      case 'tasks_registered':
        return t('progress.tasksRegistered', { count: totalTasks });
      case 'ready':
        return t('progress.ready');
      case 'stopping':
        return t('progress.stopping');
      case 'stopped':
        return t('progress.stopped');
      case 'deleting':
        return t('progress.deleting');
      case 'deleted':
        return t('progress.deleted');
      case 'pull_failed':
        return t('progress.pullFailed');
      case 'deploy_failed':
        return t('progress.deployFailed');
      case 'discovery_failed':
        return t('progress.discoveryFailed');
      case 'error':
        return t('progress.error');
      default:
        return t('progress.initializing');
    }
  };

  // Determine progress status
  const isProgressComplete =
    progressEventType === 'ready' ||
    progressEventType === 'stopped' ||
    progressEventType === 'deleted';
  const isProgressFailed =
    progressEventType === 'pull_failed' ||
    progressEventType === 'deploy_failed' ||
    progressEventType === 'discovery_failed' ||
    progressEventType === 'error';

  // Subscribe to unified engine progress events
  useEffect(() => {
    const subscription = client.engines.onEngineProgress.subscribe(
      { engineId },
      {
        onStarted: () => {
          console.log('Engine progress subscription started');
        },
        onData: (event) => {
          setProgressEventType(event.eventType as EngineProgressEventType);
          if (event.message) {
            setProgressMessage(event.message);
          }

          if (event.totalTasks !== undefined) {
            setTotalTasks(event.totalTasks);
          }

          if (event.error) {
            setHasError(true);
            setErrorMessage(event.error);
          }

          // When engine becomes ready (after add or reload), refresh the
          // page so that Piral re-fetches all pilets via requestPilets.
          if (event.eventType === 'ready') {
            window.location.reload();
            return;
          }

          // Refresh data on other completion events
          if (
            event.eventType === 'tasks_registered' ||
            event.eventType === 'stopped'
          ) {
            queryClient.invalidateQueries({
              queryKey: api.engines.getEngine.queryKey({ engineId }),
            });
            queryClient.invalidateQueries({
              queryKey: api.taskDefinitions.list.queryKey(),
            });
            queryClient.invalidateQueries({
              queryKey: api.workflows.list.queryKey(),
            });
            queryClient.invalidateQueries({
              queryKey: api.engines.listMcpTools.queryKey({ engineId }),
            });
            refetchEngine();
          }
        },
        onError: (err) => {
          console.error('Engine progress subscription error:', err);
        },
      },
    );

    return () => {
      subscription.unsubscribe();
    };
  }, [
    client.engines.onEngineProgress,
    api.engines.getEngine,
    api.taskDefinitions.list,
    engineId,
    queryClient,
    refetchEngine,
  ]);

  // Schema modal handlers
  const showInputSchema = useCallback(
    (task: Task) => {
      setSchemaModalTitle(`${t('detail.tasks.inputSchema')}: ${task.name}`);
      setSchemaModalContent(task.inputSchema || {});
      setSchemaModalVisible(true);
    },
    [t],
  );

  const showOutputSchema = useCallback(
    (task: Task) => {
      setSchemaModalTitle(`${t('detail.tasks.outputSchema')}: ${task.name}`);
      setSchemaModalContent(task.outputSchema || {});
      setSchemaModalVisible(true);
    },
    [t],
  );

  // Task table column definitions
  const taskColumnDefinitions = useMemo<TableProps.ColumnDefinition<Task>[]>(
    () => [
      {
        id: 'name',
        header: t('detail.tasks.name'),
        cell: (item) => item.name,
      },
      {
        id: 'type',
        header: t('detail.tasks.type'),
        cell: (item) => <TaskTypeIcon type={item.type} />,
      },
      {
        id: 'description',
        header: t('detail.tasks.description'),
        cell: (item) => item.description || '-',
      },
      {
        id: 'inputSchema',
        header: t('detail.tasks.inputSchema'),
        cell: (item) =>
          item.inputSchema ? (
            <Button variant="link" onClick={() => showInputSchema(item)}>
              {t('common:actions.view')}
            </Button>
          ) : (
            '-'
          ),
      },
      {
        id: 'outputSchema',
        header: t('detail.tasks.outputSchema'),
        cell: (item) =>
          item.outputSchema ? (
            <Button variant="link" onClick={() => showOutputSchema(item)}>
              {t('common:actions.view')}
            </Button>
          ) : (
            '-'
          ),
      },
    ],
    [showInputSchema, showOutputSchema, t],
  );

  // MCP Tool schema modal handlers
  const showMcpToolInputSchema = useCallback(
    (tool: McpTool) => {
      setSchemaModalTitle(`${t('detail.mcpTools.inputSchema')}: ${tool.name}`);
      setSchemaModalContent(tool.inputSchema || {});
      setSchemaModalVisible(true);
    },
    [t],
  );

  const showMcpToolOutputSchema = useCallback(
    (tool: McpTool) => {
      setSchemaModalTitle(`${t('detail.mcpTools.outputSchema')}: ${tool.name}`);
      setSchemaModalContent(tool.outputSchema || {});
      setSchemaModalVisible(true);
    },
    [t],
  );

  // MCP Tool table column definitions
  const mcpToolColumnDefinitions = useMemo<
    TableProps.ColumnDefinition<McpTool>[]
  >(
    () => [
      {
        id: 'name',
        header: t('detail.mcpTools.name'),
        cell: (item) => item.title || item.name,
      },
      {
        id: 'access',
        header: t('detail.mcpTools.access'),
        // readOnlyHint === true → read-only; anything else (false or unknown)
        // is treated conservatively as a write.
        cell: (item) =>
          item.annotations?.readOnlyHint === true ? (
            <Badge color="green">{t('detail.mcpTools.readOnly')}</Badge>
          ) : (
            <Badge color="blue">{t('detail.mcpTools.write')}</Badge>
          ),
      },
      {
        id: 'description',
        header: t('detail.mcpTools.description'),
        cell: (item) => item.description || '-',
      },
      {
        id: 'inputSchema',
        header: t('detail.mcpTools.inputSchema'),
        cell: (item) =>
          item.inputSchema ? (
            <Button variant="link" onClick={() => showMcpToolInputSchema(item)}>
              {t('common:actions.view')}
            </Button>
          ) : (
            '-'
          ),
      },
      {
        id: 'outputSchema',
        header: t('detail.mcpTools.outputSchema'),
        cell: (item) =>
          item.outputSchema ? (
            <Button
              variant="link"
              onClick={() => showMcpToolOutputSchema(item)}
            >
              {t('common:actions.view')}
            </Button>
          ) : (
            '-'
          ),
      },
    ],
    [showMcpToolInputSchema, showMcpToolOutputSchema, t],
  );

  // Action handlers - set initial progress state immediately for instant feedback
  const handleAction = useCallback(
    (actionId: string) => {
      switch (actionId) {
        case 'start':
          initializeProgress('deploying');
          startMutation.mutate({ engineId });
          break;
        case 'stop':
          initializeProgress('stopping');
          stopMutation.mutate({ engineId });
          break;
        case 'reload':
          initializeProgress('pulling');
          reloadMutation.mutate({ engineId });
          break;
        case 'delete':
          setDeleteModalVisible(true);
          break;
      }
    },
    [engineId, startMutation, stopMutation, reloadMutation],
  );

  // Handle delete confirmation
  const handleDeleteConfirm = useCallback(() => {
    setDeleteModalVisible(false);
    initializeProgress('deleting');
    deleteMutation.mutate({ engineId });
  }, [engineId, deleteMutation]);

  // Active detail tab is persisted in the URL search param for deep-linking.
  const activeTabId: EngineTabId = tab ?? 'workflows';
  const handleTabChange = useCallback(
    (tabId: string) => {
      nav({
        to: '/engines/$engineId',
        params: { engineId },
        search: { tab: tabId as EngineTabId },
        replace: true,
      });
    },
    [engineId, nav],
  );

  if (engineLoading) {
    return (
      <ContentLayout header={<Header>{t('detail.loadingTitle')}</Header>}>
        <Container>
          <Box textAlign="center" padding="xl">
            <Spinner size="large" />
          </Box>
        </Container>
      </ContentLayout>
    );
  }

  if (!engineData?.engine) {
    return (
      <ContentLayout header={<Header>{t('detail.notFoundTitle')}</Header>}>
        <Container>
          <Box textAlign="center" padding="xl">
            <StatusIndicator type="error">
              {t('detail.notFoundMessage', { engineId })}
            </StatusIndicator>
          </Box>
        </Container>
      </ContentLayout>
    );
  }

  const engine = engineData.engine;
  const isEngineUpdating = engine.status === 'updating';
  const isReady = engine.status === 'ready';
  const isError = engine.status === 'error';

  // Show progress bar when engine is updating OR when we have a progress event in flight
  // (progressEventType is set immediately when action is clicked for instant feedback)
  const showProgressBar =
    isEngineUpdating || (progressEventType !== null && !isProgressComplete);

  return (
    <ContentLayout
      header={
        <Header
          actions={
            <ButtonDropdown
              // Same rule as the engine card: only the actions that apply to the
              // engine's current state are offered. A running engine can be
              // reloaded or stopped; one that isn't running can be started or
              // deleted.
              items={
                isReady
                  ? [
                      {
                        id: 'reload',
                        text: t('common:actions.reload'),
                        disabled: showProgressBar,
                      },
                      {
                        id: 'stop',
                        text: t('common:actions.stop'),
                        disabled: showProgressBar,
                      },
                    ]
                  : [
                      {
                        id: 'start',
                        text: t('common:actions.start'),
                        disabled: showProgressBar,
                      },
                      {
                        id: 'delete',
                        text: t('common:actions.delete'),
                        // Allow deletion even when in error state; only block
                        // during an active in-progress operation (not when
                        // status is error)
                        disabled: showProgressBar && !isError,
                      },
                    ]
              }
              onItemClick={({ detail }) => handleAction(detail.id)}
            >
              {t('common:actions.actions')}
            </ButtonDropdown>
          }
        >
          {engine.name}
        </Header>
      }
    >
      <SpaceBetween size="l">
        {/* Engine Details Container */}
        <Container header={<Header>{t('detail.engineDetails')}</Header>}>
          <ColumnLayout columns={2} variant="text-grid">
            <KeyValuePairs
              items={[
                { label: t('detail.name'), value: engine.name },
                {
                  label: t('detail.description'),
                  value: engine.description || '-',
                },
                { label: t('detail.version'), value: engine.version },
              ]}
            />
            <KeyValuePairs
              items={[
                {
                  label: t('detail.status'),
                  value: <EngineStatusIndicator status={engine.status} />,
                },
                {
                  label: t('detail.dockerImage'),
                  value: engine.dockerImageName,
                },
              ]}
            />
          </ColumnLayout>
        </Container>

        {/* Progress Container - shown when engine is updating or action is in progress */}
        {showProgressBar && (
          <Container header={<Header>{t('detail.updateProgress')}</Header>}>
            <SpaceBetween size="m">
              <StatusIndicator
                type={
                  isProgressFailed
                    ? 'error'
                    : isProgressComplete
                      ? 'success'
                      : 'in-progress'
                }
              >
                {getProgressMessage()}
              </StatusIndicator>
              {!isProgressFailed && (
                <ProgressBar
                  value={getProgressPercentage()}
                  status={isProgressComplete ? 'success' : 'in-progress'}
                  additionalInfo={
                    totalTasks > 0
                      ? t('detail.tasksDiscovered', { count: totalTasks })
                      : undefined
                  }
                />
              )}
              {/* Error message */}
              {hasError && errorMessage && (
                <Box color="text-status-error">{errorMessage}</Box>
              )}
            </SpaceBetween>
          </Container>
        )}

        {/* Error Container - shown when engine status is 'error' */}
        {isError && (
          <Container header={<Header>{t('detail.errorTitle')}</Header>}>
            <StatusIndicator type="error">
              {engine.errorMessage || t('detail.errorDefault')}
            </StatusIndicator>
          </Container>
        )}

        {/* Workflows / Tasks / MCP Tools / Dashboard / Settings tabs */}
        <Tabs
          activeTabId={activeTabId}
          onChange={({ detail }) => handleTabChange(detail.activeTabId)}
          tabs={[
            {
              id: 'workflows',
              label: `${t('detail.workflows.title')} (${
                workflowsData?.workflows.length ?? 0
              })`,
              content: (
                <Table
                  variant="container"
                  header={<Header>{t('detail.workflows.title')}</Header>}
                  columnDefinitions={[
                    {
                      id: 'workflowId',
                      header: t('detail.workflows.workflowId'),
                      cell: (item) => (
                        <Link
                          onFollow={(e) => {
                            e.preventDefault();
                            nav({
                              to: '/workflows/$workflowId/versions/$version',
                              params: {
                                workflowId: item.workflowId,
                                version: item.version,
                              },
                            });
                          }}
                          href={`/workflows/${item.workflowId}/versions/${item.version}`}
                        >
                          {item.workflowId}
                        </Link>
                      ),
                    },
                    {
                      id: 'name',
                      header: t('detail.workflows.name'),
                      cell: (item) => item.name,
                    },
                    {
                      id: 'version',
                      header: t('detail.workflows.version'),
                      cell: (item) => item.version,
                    },
                    {
                      id: 'description',
                      header: t('detail.workflows.description'),
                      cell: (item) => item.description || '-',
                    },
                  ]}
                  items={workflowsData?.workflows || []}
                  loading={workflowsLoading}
                  wrapLines
                  trackBy="workflowId"
                  empty={
                    <Box textAlign="center" color="inherit">
                      <b>{t('detail.workflows.noWorkflows')}</b>
                      <Box
                        padding={{ bottom: 's' }}
                        variant="p"
                        color="inherit"
                      >
                        {showProgressBar
                          ? t('detail.workflows.noWorkflowsUpdating')
                          : t('detail.workflows.noWorkflowsEmpty')}
                      </Box>
                    </Box>
                  }
                />
              ),
            },
            {
              id: 'tasks',
              label: `${t('detail.tasks.title')} (${
                tasksData?.tasks.length ?? 0
              })`,
              content: (
                <Table
                  variant="container"
                  header={<Header>{t('detail.tasks.title')}</Header>}
                  columnDefinitions={taskColumnDefinitions}
                  items={tasksData?.tasks || []}
                  loading={tasksLoading}
                  wrapLines
                  trackBy="name"
                  empty={
                    <Box textAlign="center" color="inherit">
                      <b>{t('detail.tasks.noTasks')}</b>
                      <Box
                        padding={{ bottom: 's' }}
                        variant="p"
                        color="inherit"
                      >
                        {showProgressBar
                          ? t('detail.tasks.noTasksUpdating')
                          : t('detail.tasks.noTasksEmpty')}
                      </Box>
                    </Box>
                  }
                />
              ),
            },
            {
              id: 'mcpTools',
              label: `${t('detail.mcpTools.title')} (${
                mcpToolsData?.tools.length ?? 0
              })`,
              content: (
                <Table
                  variant="container"
                  header={<Header>{t('detail.mcpTools.title')}</Header>}
                  columnDefinitions={mcpToolColumnDefinitions}
                  items={mcpToolsData?.tools || []}
                  loading={mcpToolsLoading}
                  wrapLines
                  trackBy="name"
                  empty={
                    <Box textAlign="center" color="inherit">
                      <b>{t('detail.mcpTools.noTools')}</b>
                      <Box
                        padding={{ bottom: 's' }}
                        variant="p"
                        color="inherit"
                      >
                        {!isReady
                          ? t('detail.mcpTools.noToolsUpdating')
                          : t('detail.mcpTools.noToolsEmpty')}
                      </Box>
                    </Box>
                  }
                />
              ),
            },
            // Engine's default dashboard, across all migrations using this engine
            ...(engine.engineMetadataName
              ? [
                  {
                    id: 'dashboard',
                    label: t('detail.dashboard.title'),
                    content: (
                      <DefaultDashboardSection
                        source="engine"
                        sourceName={engine.engineMetadataName}
                      />
                    ),
                  },
                ]
              : []),
            // Schema-driven engine configuration. Only a ready engine can serve
            // its /.mat/config, so the tab is hidden otherwise; engines that
            // don't expose configuration degrade to an info message inside it.
            ...(isReady
              ? [
                  {
                    id: 'settings',
                    label: t('detail.settings.title'),
                    content: <EngineSettingsTab engineId={engineId} />,
                  },
                ]
              : []),
          ]}
        />
      </SpaceBetween>

      {/* Schema Modal */}
      <Modal
        visible={schemaModalVisible}
        onDismiss={() => setSchemaModalVisible(false)}
        header={schemaModalTitle}
        size="large"
      >
        <Box>
          <pre
            style={{
              backgroundColor: '#f4f4f4',
              padding: '16px',
              borderRadius: '4px',
              overflow: 'auto',
              maxHeight: '500px',
            }}
          >
            {JSON.stringify(schemaModalContent, null, 2)}
          </pre>
        </Box>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        visible={deleteModalVisible}
        onDismiss={() => setDeleteModalVisible(false)}
        header={t('detail.deleteEngine')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button
                variant="link"
                onClick={() => setDeleteModalVisible(false)}
              >
                {t('common:actions.cancel')}
              </Button>
              <Button variant="primary" onClick={handleDeleteConfirm}>
                {t('common:actions.delete')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <Box>
          <SpaceBetween size="m">
            <Box>{t('detail.deleteConfirm', { name: engine.name })}</Box>
            <Box color="text-status-error">{t('detail.deleteWarning')}</Box>
          </SpaceBetween>
        </Box>
      </Modal>
    </ContentLayout>
  );
}
