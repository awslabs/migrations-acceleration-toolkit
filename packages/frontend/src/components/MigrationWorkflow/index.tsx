/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Badge,
  Box,
  ColumnLayout,
  Container,
  Header,
  KeyValuePairs,
  Link,
  Select,
  SpaceBetween,
  Table,
  type TableProps,
} from '@cloudscape-design/components';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { ExecutionStatusIndicator } from '../ExecutionStatusIndicator';
import { TaskStatusBadge } from '../TaskStatus';
import { XyBpmnViewer } from '../XyBpmnViewer/index.js';
import {
  useResizableHeight,
  resizeHandleStyle,
  resizeHandleIconStyle,
} from '../../hooks/useResizableHeight';
import type { TaskItem } from '../../types/api';
import { formatDuration } from '../../utils/format-duration';

/** The execution instance fields this view reads. */
interface WorkflowExecution {
  instanceId: string;
  workflowId: string;
  workflowVersion: string;
  status: string;
  tags?: string[];
  items?: Array<{ status: string }>;
  startedAt: string;
  endedAt?: string;
}

/** The workflow version fields this view reads. */
interface WorkflowVersion {
  name: string;
  version: string;
  xml: string;
}

/** One workflow instance a migration ran: the assessment, or one wave. */
export interface MigrationWorkflowExecution {
  id: string;
  label: string;
  execution: WorkflowExecution;
  workflowVersion: WorkflowVersion;
  /**
   * The tasks this phase ran, for its timeline. Includes the tasks of the
   * phase's nested (CallActivity) instances, the same way the task board counts
   * them towards the phase's swimlane.
   */
  tasks?: TaskItem[];
}

export interface MigrationWorkflowProps {
  /**
   * The migration's workflow instances, assessment first. A migration runs its
   * waves as separate instances of a separate (wave execution) workflow, so
   * there is more than one whenever waves have started.
   */
  executions: MigrationWorkflowExecution[];
  /** Resolves a called workflow's XML, so CallActivities can be expanded. */
  onFetchSubWorkflow?: (
    workflowName: string,
    versionId: string,
  ) => Promise<string | null>;
}

/**
 * The migration's phases: one phase's details on top, its BPMN diagram in the
 * middle and its task timeline below, for one workflow instance at a time — with
 * a selector when the migration has more than one (assessment plus a wave
 * execution each), which switches all three sections together.
 *
 * Presentational — the migration overview route already subscribes to the
 * assessment execution, polls the wave executions, lists the migration's tasks
 * and fetches both workflow versions for its task board, so everything arrives
 * as props rather than being fetched again here.
 */
export function MigrationWorkflow({
  executions,
  onFetchSubWorkflow,
}: MigrationWorkflowProps) {
  const { t } = useTranslation('migrations');
  const [chosenId, setChosenId] = useState<string>();

  // Default to whichever instance is still in flight: once waves start, the
  // assessment has finished and is the least interesting one to land on. An
  // explicit choice wins from then on.
  const inFlight = executions.find(
    (candidate) =>
      candidate.execution.status === 'running' ||
      candidate.execution.status === 'wait',
  );
  const selected =
    executions.find((candidate) => candidate.id === chosenId) ??
    inFlight ??
    executions[0];

  if (!selected) return null;

  return (
    <WorkflowExecutionView
      // Remount per instance: each has its own XML, so the diagram has to be
      // laid out and fitted again rather than reusing the previous view's state.
      key={selected.id}
      execution={selected.execution}
      workflowVersion={selected.workflowVersion}
      phaseName={selected.label}
      tasks={selected.tasks}
      onFetchSubWorkflow={onFetchSubWorkflow}
      selector={
        // A dropdown rather than a segmented control: a migration can plan ten
        // or more waves, and that many segments would not fit the header.
        executions.length > 1 ? (
          <Select
            selectedOption={{ value: selected.id, label: selected.label }}
            onChange={({ detail }) =>
              setChosenId(detail.selectedOption.value ?? undefined)
            }
            options={executions.map((candidate) => ({
              value: candidate.id,
              label: candidate.label,
            }))}
            // Scanning a long wave list is easier with a filter; below that a
            // search box is just clutter.
            filteringType={executions.length > 8 ? 'auto' : 'none'}
            ariaLabel={t('execution.phaseSelectorLabel')}
          />
        ) : undefined
      }
    />
  );
}

/** The details, diagram and task timeline of a single workflow instance. */
function WorkflowExecutionView({
  execution,
  workflowVersion,
  phaseName,
  tasks,
  onFetchSubWorkflow,
  selector,
}: {
  execution: WorkflowExecution;
  workflowVersion: WorkflowVersion;
  /** The selected phase's name, so the heading says which phase this is. */
  phaseName: string;
  tasks?: TaskItem[];
  onFetchSubWorkflow?: (
    workflowName: string,
    versionId: string,
  ) => Promise<string | null>;
  selector?: ReactNode;
}) {
  const navigate = useNavigate();
  const { t } = useTranslation('migrations');
  const [selectedElementId, setSelectedElementId] = useState<string | null>(
    null,
  );
  const { height: diagramHeight, onResizeMouseDown } = useResizableHeight(400);

  const handleElementSelect = useCallback((elementId: string | null) => {
    setSelectedElementId(elementId);
  }, []);

  // Most recent first: a running phase's newest task is the one being worked on.
  const sortedTasks = useMemo(
    () =>
      [...(tasks ?? [])].sort(
        (a, b) =>
          new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      ),
    [tasks],
  );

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

  return (
    <SpaceBetween size="l">
      {/* Phase details */}
      <Container
        header={
          <Header variant="h2" actions={selector}>
            {t('execution.phaseDetailsNamed', { phase: phaseName })}
          </Header>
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
                label: t('execution.executionId'),
                value: (
                  <Box variant="code" fontSize="body-s">
                    {execution.instanceId}
                  </Box>
                ),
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
                value: execution.startedAt
                  ? new Date(execution.startedAt).toLocaleString()
                  : '-',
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
                value: execution.startedAt
                  ? formatDuration(execution.startedAt, execution.endedAt)
                  : '-',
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

      {/* Workflow diagram.
          Drawn with the plain viewer rather than XyBpmnViewerWithProperties:
          that one publishes the chosen element's details into the app-wide split
          panel, which on this page already belongs to the migration's notes and
          task details. The per-element view stays available on the execution
          page the task board links to. */}
      <Container
        header={
          <Header
            variant="h2"
            description={t('execution.workflowDiagramTabDescription')}
          >
            {t('execution.workflowDiagram')}
          </Header>
        }
      >
        <div style={{ height: `${diagramHeight}px` }}>
          <XyBpmnViewer
            xml={workflowVersion.xml}
            executionState={execution as any}
            selectedElementId={selectedElementId}
            onElementSelect={handleElementSelect}
            onFetchSubWorkflow={onFetchSubWorkflow}
          />
        </div>
        {/* Resize handle */}
        <div
          onMouseDown={onResizeMouseDown}
          style={resizeHandleStyle}
          title={t('execution.dragToResize')}
        >
          <span style={resizeHandleIconStyle}>⋯</span>
        </div>
      </Container>

      {/* Task timeline — the tasks of this phase, so it changes with the
          selected instance just as the details and the diagram do. */}
      <Table
        header={
          <Header
            variant="h2"
            counter={`(${sortedTasks.length})`}
            description={t('execution.phaseTaskTimelineDescription')}
          >
            {t('execution.taskTimeline')}
          </Header>
        }
        columnDefinitions={taskColumnDefinitions}
        items={sortedTasks}
        empty={
          <Box textAlign="center" color="inherit">
            <b>{t('execution.noTasks')}</b>
            <Box padding={{ bottom: 's' }} variant="p" color="inherit">
              {t('execution.noPhaseTasksDescription')}
            </Box>
          </Box>
        }
        variant="container"
      />
    </SpaceBetween>
  );
}
