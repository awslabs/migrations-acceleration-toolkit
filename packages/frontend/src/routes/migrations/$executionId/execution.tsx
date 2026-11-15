/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Migration Execution Route
 *
 * Shows the workflow execution view (BPMN diagram, task timeline, etc.)
 * Previously the content of /migrations/$executionId
 */

import { useState, useMemo, useCallback } from 'react';
import {
  ContentLayout,
  Header,
  SpaceBetween,
  Alert,
  Box,
  Container,
  ColumnLayout,
  KeyValuePairs,
  Link,
  ExpandableSection,
  Table,
  TableProps,
  Badge,
  Button,
} from '@cloudscape-design/components';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useTranslation } from 'react-i18next';
import { useBackend } from '../../../hooks/useBackend';
import {
  useResizableHeight,
  resizeHandleStyle,
  resizeHandleIconStyle,
} from '../../../hooks/useResizableHeight';
import { ExecutionStatusIndicator } from '../../../components/ExecutionStatusIndicator';
import { TaskStatusBadge } from '../../../components/TaskStatus';
import { XyBpmnViewerWithProperties } from '../../../components/XyBpmnViewerWithProperties/index.js';
import type { TaskItem } from '../../../types/api';
import { formatDuration } from '../../../utils/format-duration';
import { formatDefaultMigrationName } from '../../../utils/migration-name';

export const Route = createFileRoute('/migrations/$executionId/execution')({
  component: RouteComponent,
});

function RouteComponent() {
  const { executionId } = Route.useParams();
  const navigate = useNavigate();
  const backend = useBackend();
  const { t } = useTranslation('migrations');

  const [selectedElementId, setSelectedElementId] = useState<string | null>(
    null,
  );
  const { height: diagramHeight, onResizeMouseDown } = useResizableHeight(250);

  // Subscribe to execution state via WebSocket push
  const { data: execution, error } = useSubscription(
    backend.migrations.subscribeState.subscriptionOptions(
      { instanceId: executionId },
      {
        enabled: true,
      },
    ),
  );
  // Show loading until we have execution data.
  // Treat subscription errors as loading if we haven't received any data yet,
  // to avoid a jarring error flash during initial mount or redirect transitions.
  const isLoading = !execution;

  // The workflow XML, read through the migration (members hold no global workflow
  // permission).
  const { data: workflowQueryData } = useQuery({
    ...backend.migrations.getWorkflow.queryOptions({
      migrationId: executionId,
      target: 'migration',
    }),
  });

  // Fetch tasks for this execution via the tasks API
  const { data: tasksData, isLoading: tasksLoading } = useQuery({
    ...backend.tasks.list.queryOptions({ instanceId: executionId }),
    refetchInterval: 5000,
  });

  // Sort tasks by startedAt descending (latest first)
  const sortedTasks = useMemo(() => {
    if (!tasksData?.tasks) return [];
    return [...tasksData.tasks].sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );
  }, [tasksData?.tasks]);

  // Task Timeline table column definitions
  const taskColumnDefinitions = useMemo<
    TableProps.ColumnDefinition<TaskItem>[]
  >(
    () => [
      {
        id: 'status',
        header: t('execution.statusHeader'),
        cell: (item) => <TaskStatusBadge status={item.status} />,
        width: 120,
      },
      {
        id: 'taskName',
        header: t('execution.taskName'),
        cell: (item) =>
          // Only a link when the task can be opened: a task the caller may not run has
          // no token, and its page would have nothing to show.
          item.token ? (
            <Link
              onFollow={(e) => {
                e.preventDefault();
                navigate({
                  to: '/tasks/$token',
                  params: { token: item.token as string },
                });
              }}
            >
              {item.name}
            </Link>
          ) : (
            <>{item.name}</>
          ),
      },
      {
        id: 'type',
        header: t('execution.type'),
        cell: (item) => item.type,
        width: 100,
      },
      {
        id: 'startedAt',
        header: t('execution.started'),
        cell: (item) => new Date(item.startedAt).toLocaleString(),
      },
      {
        id: 'finishedAt',
        header: t('execution.finished'),
        cell: (item) =>
          item.finishedAt ? new Date(item.finishedAt).toLocaleString() : '-',
      },
      {
        id: 'duration',
        header: t('execution.duration'),
        cell: (item) => formatDuration(item.startedAt, item.finishedAt),
        width: 110,
      },
    ],
    [navigate, t],
  );

  // Stable callback for element selection
  const handleElementSelected = useCallback((elementId: string | null) => {
    setSelectedElementId(elementId);
  }, []);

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

  if (!workflowQueryData) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.loadingWorkflow')}</Header>}
      >
        <Box textAlign="center" padding="xxl">
          {t('execution.loadingWorkflowDefinition')}
        </Box>
      </ContentLayout>
    );
  }

  // Get the version details (which includes XML)
  const workflowVersion = workflowQueryData.version;

  if (!workflowVersion || !workflowVersion.xml) {
    return (
      <ContentLayout
        header={<Header variant="h1">{t('execution.workflowNotFound')}</Header>}
      >
        <Alert type="error">{t('execution.workflowNotFoundMessage')}</Alert>
      </ContentLayout>
    );
  }

  // Calculate execution duration using shared utility
  const executionDuration = execution.startedAt
    ? formatDuration(execution.startedAt, execution.endedAt)
    : null;

  // Get workflow input and output data (provided by the backend)
  const workflowInput = execution.input;
  const workflowOutput = execution.output || {};

  const migrationName =
    execution.name ||
    formatDefaultMigrationName(workflowVersion.name, execution.startedAt);

  return (
    <ContentLayout
      header={
        <Header
          variant="h1"
          description={t('execution.workflowDescription', {
            name: workflowVersion.name,
            version: workflowVersion.version,
          })}
          actions={
            <Button
              onClick={() =>
                navigate({
                  to: '/migrations/$executionId',
                  params: { executionId },
                })
              }
            >
              {t('execution.migrationOverview')}
            </Button>
          }
        >
          {migrationName}
        </Header>
      }
    >
      <SpaceBetween size="l">
        {/* Migration Status Summary */}
        <Container
          header={
            <Header variant="h2">{t('execution.migrationSummary')}</Header>
          }
        >
          <ColumnLayout columns={4} variant="text-grid">
            <KeyValuePairs
              items={[
                {
                  label: t('execution.status'),
                  value: <ExecutionStatusIndicator status={execution.status} />,
                },
                {
                  label: t('execution.migrationId'),
                  value: executionId,
                },
              ]}
            />
            <KeyValuePairs
              items={[
                {
                  label: t('execution.workflow'),
                  value: workflowVersion.name,
                },
                {
                  label: t('execution.version'),
                  value: (
                    <Link
                      onFollow={(e) => {
                        e.preventDefault();
                        navigate({
                          to: '/workflows/$workflowId/versions/$version',
                          params: {
                            workflowId: execution.workflowId,
                            version: execution.workflowVersion,
                          },
                        });
                      }}
                    >
                      {execution.workflowVersion}
                    </Link>
                  ),
                },
              ]}
            />
            <KeyValuePairs
              items={[
                {
                  label: t('execution.started'),
                  value: new Date(execution.startedAt).toLocaleString(),
                },
                {
                  label: t('execution.ended'),
                  value: execution.endedAt
                    ? new Date(execution.endedAt).toLocaleString()
                    : '-',
                },
              ]}
            />
            <KeyValuePairs
              items={[
                {
                  label: t('execution.duration'),
                  value: executionDuration || '-',
                },
                {
                  label: t('execution.tasksExecuted'),
                  value:
                    execution.items
                      ?.filter((i) => i.status === 'end')
                      .length.toString() || '0',
                },
              ]}
            />
          </ColumnLayout>
          {execution.tags && execution.tags.length > 0 && (
            <Box margin={{ top: 'm' }}>
              <Box variant="awsui-key-label">{t('execution.tags')}</Box>
              <SpaceBetween direction="horizontal" size="xs">
                {execution.tags.map((tag, idx) => (
                  <Badge key={idx}>{tag}</Badge>
                ))}
              </SpaceBetween>
            </Box>
          )}
        </Container>

        {/* Workflow Diagram */}
        <Container
          header={
            <Header
              variant="h2"
              description={t('execution.workflowDiagramDescription')}
            >
              {t('execution.workflowDiagram')}
            </Header>
          }
        >
          <div style={{ height: `${diagramHeight}px` }}>
            <XyBpmnViewerWithProperties
              xml={workflowVersion.xml}
              executionState={execution as any}
              selectedElementId={selectedElementId}
              onElementSelected={handleElementSelected}
            />
          </div>
          {/* Resize handle */}
          <div
            onMouseDown={onResizeMouseDown}
            style={resizeHandleStyle}
            title="Drag to resize"
          >
            <span style={resizeHandleIconStyle}>⋯</span>
          </div>
        </Container>

        {/* Input/Output Data and Legend (expandable, defaults to closed) */}
        <ExpandableSection
          headerText={t('execution.moreDetails')}
          defaultExpanded={false}
          variant="container"
        >
          <SpaceBetween size="l">
            <ColumnLayout columns={2}>
              <Container
                header={
                  <Header variant="h3">{t('execution.workflowInput')}</Header>
                }
              >
                {workflowInput && Object.keys(workflowInput).length > 0 ? (
                  <pre
                    style={{
                      background: 'var(--color-background-container-content)',
                      padding: '12px',
                      borderRadius: '4px',
                      overflow: 'auto',
                      fontSize: '12px',
                      margin: 0,
                      maxHeight: '200px',
                    }}
                  >
                    {JSON.stringify(workflowInput, null, 2)}
                  </pre>
                ) : (
                  <Box color="text-body-secondary">
                    {t('execution.noInputData')}
                  </Box>
                )}
              </Container>

              <Container
                header={
                  <Header variant="h3">{t('execution.workflowOutput')}</Header>
                }
              >
                {workflowOutput && Object.keys(workflowOutput).length > 0 ? (
                  <pre
                    style={{
                      background: 'var(--color-background-container-content)',
                      padding: '12px',
                      borderRadius: '4px',
                      overflow: 'auto',
                      fontSize: '12px',
                      margin: 0,
                      maxHeight: '200px',
                    }}
                  >
                    {JSON.stringify(workflowOutput, null, 2)}
                  </pre>
                ) : (
                  <Box color="text-body-secondary">
                    {execution.status === 'end'
                      ? t('execution.noOutputData')
                      : t('execution.migrationInProgress')}
                  </Box>
                )}
              </Container>
            </ColumnLayout>

            {/* Legend */}
            <SpaceBetween direction="horizontal" size="xl">
              <SpaceBetween direction="horizontal" size="xs">
                <div
                  style={{
                    width: '20px',
                    height: '20px',
                    backgroundColor: '#d4f4e7',
                    border: '3px solid #16b378',
                    borderRadius: '4px',
                  }}
                />
                <Box>{t('execution.legendCompleted')}</Box>
              </SpaceBetween>
              <SpaceBetween direction="horizontal" size="xs">
                <div
                  style={{
                    width: '20px',
                    height: '20px',
                    backgroundColor: '#d1e7ff',
                    border: '3px solid #0972d3',
                    borderRadius: '4px',
                  }}
                />
                <Box>{t('execution.legendActive')}</Box>
              </SpaceBetween>
              <SpaceBetween direction="horizontal" size="xs">
                <div
                  style={{
                    width: '20px',
                    height: '20px',
                    backgroundColor: '#fff3e0',
                    border: '3px solid #f89256',
                    borderRadius: '4px',
                  }}
                />
                <Box>{t('execution.legendWaiting')}</Box>
              </SpaceBetween>
              <SpaceBetween direction="horizontal" size="xs">
                <div
                  style={{
                    width: '20px',
                    height: '20px',
                    backgroundColor: '#ffd4d4',
                    border: '3px solid #d91515',
                    borderRadius: '4px',
                  }}
                />
                <Box>{t('execution.legendFailed')}</Box>
              </SpaceBetween>
              <SpaceBetween direction="horizontal" size="xs">
                <div
                  style={{
                    width: '40px',
                    height: '3px',
                    backgroundColor: '#16b378',
                    marginTop: '8px',
                  }}
                />
                <Box>{t('execution.legendFlowTaken')}</Box>
              </SpaceBetween>
            </SpaceBetween>
          </SpaceBetween>
        </ExpandableSection>

        {/* Task Timeline */}
        <Table
          header={
            <Header
              variant="h2"
              counter={`(${sortedTasks.length})`}
              description={t('execution.taskTimelineDescription')}
            >
              {t('execution.taskTimeline')}
            </Header>
          }
          columnDefinitions={taskColumnDefinitions}
          items={sortedTasks}
          loading={tasksLoading}
          loadingText={t('execution.loadingTasks')}
          empty={
            <Box textAlign="center" color="inherit">
              <b>{t('execution.noTasks')}</b>
              <Box padding={{ bottom: 's' }} variant="p" color="inherit">
                {t('execution.noTasksDescription')}
              </Box>
            </Box>
          }
          variant="embedded"
        />
      </SpaceBetween>
    </ContentLayout>
  );
}
