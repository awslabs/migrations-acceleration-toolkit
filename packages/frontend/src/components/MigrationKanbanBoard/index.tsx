/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * MigrationKanbanBoard — 2D Kanban board with wave swimlanes.
 *
 * Standalone component with no app-specific dependencies.
 * Accepts pure data props and renders a CSS Grid board:
 *   - Rows = swimlanes (Assessment + Waves)
 *   - Columns = task states (Backlog, In Progress, Waiting, Completed, Failed)
 *
 * Features:
 *   - Task cards with status, type badge, duration, engine
 *   - Hover-based dependency highlighting (predecessors/successors)
 *   - Filtering by text search, task type, and engine name
 *   - Auto-updates when props change (real-time via parent)
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Badge,
  Box,
  Button,
  Container,
  Header,
  Icon,
  Multiselect,
  Popover,
  PropertyFilter,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

import { DurationPopover } from '../DurationPopover';
import { BoardPreferences } from './BoardPreferences';
import { KanbanCard } from './KanbanCard';
import { useBoardData } from './useBoardData';
import { useBoardFilter } from './useBoardFilter';
import { useTaskChangeDetection } from './useTaskChangeDetection';
import { useTaskDependencies } from './useTaskDependencies';
import type {
  MigrationKanbanBoardProps,
  BoardTask,
  BoardColumnId,
  BoardViewPreferences,
} from './types';
import {
  BOARD_COLUMNS,
  FOREGROUND_COLUMNS,
  TERMINAL_WAVE_STATUSES,
  cardSortRank,
  getDisplayColumn,
} from './types';
import './styles.css';

/** Map raw swimlane status to i18n key + badge color */
function swimlaneStatusBadge(status: string): {
  key: string;
  color: 'blue' | 'green' | 'red' | 'grey';
} {
  switch (status) {
    case 'running':
    case 'executing':
      return { key: 'taskBoard.swimlane.running', color: 'blue' };
    case 'wait':
      return { key: 'taskBoard.swimlane.waiting', color: 'grey' };
    case 'end':
    case 'completed':
      return { key: 'taskBoard.swimlane.completed', color: 'green' };
    case 'failed':
      return { key: 'taskBoard.swimlane.failed', color: 'red' };
    case 'terminated':
      return { key: 'taskBoard.swimlane.cancelled', color: 'grey' };
    case 'planned':
      return { key: 'taskBoard.swimlane.planned', color: 'grey' };
    case 'cancelled':
      return { key: 'taskBoard.swimlane.cancelled', color: 'grey' };
    case 'skipped':
      return { key: 'taskBoard.swimlane.skipped', color: 'grey' };
    default:
      return { key: status, color: 'grey' };
  }
}

export function MigrationKanbanBoard({
  workflowXml,
  executionWorkflowXml,
  executionItemGroups,
  tasks,
  waves,
  migrationStatus,
  selectedCardId,
  onTaskClick,
  openInSidePanel = false,
  onOpenInSidePanelChange,
  onPlanWaves,
  onStartWave,
  onTaskChange,
  subWorkflowResolver,
  childExecIdToPrefix,
  childExecIdToSwimlane,
  entityMetadata,
}: MigrationKanbanBoardProps) {
  const { t } = useTranslation('migrations');
  const assessmentDeps = useTaskDependencies(workflowXml, subWorkflowResolver);
  const executionDeps = useTaskDependencies(
    executionWorkflowXml || '',
    subWorkflowResolver,
  );

  // ─── Translated column labels (derived from BOARD_COLUMNS) ──────────────
  const columnLabels = useMemo(
    () =>
      Object.fromEntries(
        BOARD_COLUMNS.map((col) => [col.id, t(`taskBoard.column.${col.id}`)]),
      ) as Record<BoardColumnId, string>,
    [t],
  );

  // ─── Build board data model ─────────────────────────────────────────────
  const boardData = useBoardData({
    workflowXml,
    executionWorkflowXml,
    executionItemGroups,
    tasks,
    waves,
    assessmentDeps,
    executionDeps: executionWorkflowXml ? executionDeps : assessmentDeps,
    columnLabels,
    subWorkflowResolver,
    childExecIdToPrefix,
    childExecIdToSwimlane,
    entityMetadata,
  });

  // ─── Collapsible swimlanes ──────────────────────────────────────────────
  const [collapsedSwimlanes, setCollapsedSwimlanes] = useState<Set<string>>(
    () =>
      new Set(
        waves
          .filter((w) => TERMINAL_WAVE_STATUSES.has(w.status))
          .map((w) => w.id),
      ),
  );
  const toggleSwimlane = useCallback((swimlaneId: string) => {
    setCollapsedSwimlanes((prev) => {
      const next = new Set(prev);
      if (next.has(swimlaneId)) next.delete(swimlaneId);
      else next.add(swimlaneId);
      return next;
    });
  }, []);

  // ─── Wave start loading state ───────────────────────────────────────────
  const [startingWaveIds, setStartingWaveIds] = useState<Set<string>>(
    new Set(),
  );

  // ─── Wave visibility filter ─────────────────────────────────────────────
  const [visibleSwimlaneIds, setVisibleSwimlaneIds] = useState<Set<string>>(
    () => new Set(waves.map((w) => w.id)),
  );

  const swimlaneOptions = useMemo(
    () =>
      boardData.swimlanes.map((s) => ({
        value: s.id,
        label: s.name,
      })),
    [boardData.swimlanes],
  );

  // Auto-show new waves (preserves existing filter selections)
  const knownWaveIds = useRef(new Set(waves.map((w) => w.id)));
  useEffect(() => {
    const currentIds = waves.map((w) => w.id);
    const hasNew = currentIds.some((id) => !knownWaveIds.current.has(id));
    if (hasNew) {
      setVisibleSwimlaneIds((prev) => new Set([...prev, ...currentIds]));
      knownWaveIds.current = new Set(currentIds);
    }
  }, [waves]);

  const visibleSwimlanes = useMemo(
    () => boardData.swimlanes.filter((s) => visibleSwimlaneIds.has(s.id)),
    [boardData.swimlanes, visibleSwimlaneIds],
  );

  const showDependencies = false;

  const [viewPrefs, setViewPrefs] = useState<
    Omit<BoardViewPreferences, 'openInSidePanel'>
  >({
    showConditional: false,
    visibleColumns: BOARD_COLUMNS.map((col) => col.id),
  });
  const { showConditional, visibleColumns } = viewPrefs;
  const visibleColumnSet = useMemo(
    () => new Set(visibleColumns),
    [visibleColumns],
  );

  const {
    query,
    setQuery,
    filteringProperties,
    filteringOptions,
    filteredTaskIds,
    hasActiveFilter,
  } = useBoardFilter(boardData.tasks, showConditional);

  // ─── Hover state for dependency highlighting ────────────────────────────
  const [hoveredElementId, setHoveredElementId] = useState<string | null>(null);
  const [hoveredSwimlaneId, setHoveredSwimlaneId] = useState<string | null>(
    null,
  );

  const handleMouseEnter = useCallback(
    (elementId: string, swimlaneId: string) => {
      if (showDependencies) {
        setHoveredElementId(elementId);
        setHoveredSwimlaneId(swimlaneId);
      }
    },
    [showDependencies],
  );

  const handleMouseLeave = useCallback(() => {
    setHoveredElementId(null);
    setHoveredSwimlaneId(null);
  }, []);

  // ─── Compute predecessor elements for hovered card ──────────────────────
  const hoveredPredecessors = useMemo(() => {
    if (!hoveredElementId) return new Set<string>();
    const a = assessmentDeps.getRelated(hoveredElementId);
    const e = executionDeps.getRelated(hoveredElementId);
    return new Set([...a.predecessors, ...e.predecessors]);
  }, [hoveredElementId, assessmentDeps, executionDeps]);

  const taskGrid = useMemo(() => {
    const grid = new Map<string, BoardTask[]>();
    for (const task of boardData.tasks) {
      const key = `${task.swimlaneId}:${getDisplayColumn(task.status)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(task);
    }
    for (const column of grid.values()) {
      column.sort((a, b) => cardSortRank(a.status) - cardSortRank(b.status));
    }
    return grid;
  }, [boardData.tasks]);

  // ─── Task count summary (respects filters + wave visibility) ────────────
  const taskCounts = useMemo(() => {
    const counts = Object.fromEntries(
      BOARD_COLUMNS.map((col) => [col.id, 0]),
    ) as Record<BoardColumnId, number>;
    for (const task of boardData.tasks) {
      if (!visibleSwimlaneIds.has(task.swimlaneId)) continue;
      if (hasActiveFilter && !filteredTaskIds.has(task.id)) continue;
      const column = getDisplayColumn(task.status);
      counts[column]++;
    }
    return counts;
  }, [boardData.tasks, visibleSwimlaneIds, hasActiveFilter, filteredTaskIds]);

  // ─── Task change detection for notifications ───────────────────────────
  useTaskChangeDetection(boardData.tasks, onTaskChange);

  const displayedColumns = useMemo(
    () => boardData.columns.filter((col) => visibleColumnSet.has(col.id)),
    [boardData.columns, visibleColumnSet],
  );

  const totalTasks = Object.values(taskCounts).reduce((a, b) => a + b, 0);

  // ─── Render ─────────────────────────────────────────────────────────────
  return (
    <Container
      header={
        <Header
          variant="h2"
          counter={`(${totalTasks})`}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              {onPlanWaves && (
                <Button onClick={onPlanWaves}>
                  {t('taskBoard.planWaves')}
                </Button>
              )}
              <BoardPreferences
                preferences={{ ...viewPrefs, openInSidePanel }}
                columnLabels={columnLabels}
                onConfirm={({ openInSidePanel: nextSidePanel, ...next }) => {
                  setViewPrefs(next);
                  onOpenInSidePanelChange?.(nextSidePanel);
                }}
              />
            </SpaceBetween>
          }
        >
          {t('taskBoard.containerTitle')}
        </Header>
      }
    >
      <SpaceBetween size="m">
        {/* Filter bar */}
        <div className="kanban-filter-bar">
          <div className="kanban-filter-bar__query">
            <PropertyFilter
              query={query}
              onChange={({ detail }) => setQuery(detail)}
              filteringProperties={filteringProperties}
              filteringOptions={filteringOptions}
              filteringPlaceholder={t('taskBoard.filter.placeholder')}
              filteringAriaLabel={t('taskBoard.filter.ariaLabel')}
              countText={t('common:filter.match', {
                count: filteredTaskIds.size,
              })}
              expandToViewport
            />
          </div>

          {boardData.swimlanes.length > 1 && (
            <Multiselect
              selectedOptions={swimlaneOptions.filter((o) =>
                visibleSwimlaneIds.has(o.value),
              )}
              onChange={({ detail }) =>
                setVisibleSwimlaneIds(
                  new Set(detail.selectedOptions.map((o) => o.value!)),
                )
              }
              options={swimlaneOptions}
              placeholder={t('taskBoard.filterByWave')}
              ariaLabel={t('taskBoard.filterByWave')}
              enableSelectAll
              tokenLimit={5}
            />
          )}
        </div>

        {/* Board grid */}
        <div className="kanban-board">
          <div
            className="kanban-grid"
            style={
              {
                '--kanban-columns': displayedColumns.length,
              } as React.CSSProperties
            }
          >
            {/* Top-left corner */}
            <div className="kanban-corner" />

            {/* Column headers */}
            {displayedColumns.map((col) => (
              <div
                key={col.id}
                className="kanban-column-header"
                style={{ color: col.color }}
              >
                {col.label} ({taskCounts[col.id]})
              </div>
            ))}

            {/* Swimlane rows */}
            {visibleSwimlanes.map((swimlane) => {
              const isCollapsed = collapsedSwimlanes.has(swimlane.id);
              const swimlaneTaskCount = boardData.tasks.filter(
                (t2) =>
                  t2.swimlaneId === swimlane.id &&
                  (!hasActiveFilter || filteredTaskIds.has(t2.id)),
              ).length;
              const statusBadge = swimlaneStatusBadge(swimlane.status);

              return (
                <React.Fragment key={swimlane.id}>
                  {/* Swimlane header — click to collapse/expand */}
                  <div className="kanban-swimlane-header">
                    <h3
                      style={{ cursor: 'pointer', margin: 0 }}
                      onClick={() => toggleSwimlane(swimlane.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSwimlane(swimlane.id);
                        }
                      }}
                    >
                      <Icon
                        name={
                          isCollapsed
                            ? 'caret-right-filled'
                            : 'caret-down-filled'
                        }
                      />
                      {swimlane.name}
                    </h3>
                    <div className="kanban-swimlane-content">
                      <SpaceBetween size="xxs" alignItems="center">
                        {swimlane.description && (
                          <small>{swimlane.description}</small>
                        )}
                        {/* Status and task count read as one fact about the
                            phase, so they share a line rather than stacking. */}
                        <SpaceBetween
                          direction="horizontal"
                          size="xxs"
                          alignItems="center"
                        >
                          <Badge color={statusBadge.color}>
                            {t(statusBadge.key)}
                          </Badge>
                          <Box color="text-body-secondary" fontSize="body-s">
                            {t('taskBoard.swimlane.task', {
                              count: swimlaneTaskCount,
                            })}
                          </Box>
                        </SpaceBetween>
                        {swimlane.entityIds.length > 0 && (
                          <Popover
                            renderWithPortal
                            header={t('taskBoard.swimlane.entity', {
                              count: swimlane.entityIds.length,
                            })}
                            content={
                              <ul style={{ margin: 0, paddingLeft: 16 }}>
                                {swimlane.entityIds.map((id) => (
                                  <li key={id}>
                                    {swimlane.movedTo?.[id]
                                      ? t('taskBoard.swimlane.movedEntity', {
                                          id,
                                          wave: swimlane.movedTo[id],
                                        })
                                      : id}
                                  </li>
                                ))}
                              </ul>
                            }
                            triggerType="text"
                          >
                            <Box color="text-body-secondary" fontSize="body-s">
                              {t('taskBoard.swimlane.entity', {
                                count: swimlane.entityIds.length,
                              })}
                            </Box>
                          </Popover>
                        )}
                        <DurationPopover
                          startedAt={swimlane.startedAt}
                          endedAt={swimlane.completedAt}
                          fontSize="body-s"
                        />
                      </SpaceBetween>
                      {/* A failed wave is offered as a re-run (I-37). It used to
                          show nothing at all, which made a wave that died
                          mid-execution a dead end in the UI even though its
                          cause was often a one-line external fix (an expired
                          credential, a missing IAM permission) — recovering
                          meant editing the migration JSON by hand. Labelled
                          distinctly from a first start because it is a
                          different act: the workflow restarts from the top,
                          it does not resume where it stopped. */}
                      {onStartWave &&
                        swimlane.id !== 'assessment' &&
                        (swimlane.status === 'planned' ||
                          (swimlane.status === 'failed' &&
                            migrationStatus !== 'cancelled')) && (
                          <Button
                            loading={startingWaveIds.has(swimlane.id)}
                            onClick={(e) => {
                              setStartingWaveIds((prev) =>
                                new Set(prev).add(swimlane.id),
                              );
                              onStartWave(swimlane.id);
                            }}
                          >
                            {t(
                              swimlane.status === 'failed'
                                ? 'taskBoard.rerunWave'
                                : 'taskBoard.startWave',
                            )}
                          </Button>
                        )}
                    </div>
                  </div>

                  {/* Cells — collapsed shows empty thin row */}
                  {isCollapsed
                    ? displayedColumns.map((col) => {
                        const count = (
                          taskGrid.get(`${swimlane.id}:${col.id}`) || []
                        ).filter(
                          (t2) =>
                            !hasActiveFilter || filteredTaskIds.has(t2.id),
                        ).length;
                        return (
                          <div
                            key={`${swimlane.id}:${col.id}`}
                            className="kanban-cell kanban-cell--collapsed"
                          >
                            {count > 0 && (
                              <Box
                                color="text-body-secondary"
                                fontSize="body-s"
                                textAlign="center"
                              >
                                {t('taskBoard.swimlane.task', { count })}
                              </Box>
                            )}
                          </div>
                        );
                      })
                    : displayedColumns.map((col) => {
                        const cellKey = `${swimlane.id}:${col.id}`;
                        const cellTasks = taskGrid.get(cellKey) || [];

                        return (
                          <div
                            key={cellKey}
                            className={`kanban-cell${
                              FOREGROUND_COLUMNS.has(col.id)
                                ? ''
                                : ' kanban-cell--muted'
                            }`}
                          >
                            {cellTasks.length > 0 ? (
                              cellTasks
                                .filter(
                                  (task) =>
                                    !hasActiveFilter ||
                                    filteredTaskIds.has(task.id),
                                )
                                .map((task) => {
                                  const inHoveredSwimlane =
                                    task.swimlaneId === hoveredSwimlaneId;
                                  const isPred =
                                    showDependencies &&
                                    hoveredElementId !== null &&
                                    inHoveredSwimlane &&
                                    hoveredPredecessors.has(task.elementId);
                                  const isDimmed =
                                    showDependencies &&
                                    hoveredElementId !== null &&
                                    inHoveredSwimlane &&
                                    task.elementId !== hoveredElementId &&
                                    !isPred;

                                  return (
                                    <KanbanCard
                                      key={task.id}
                                      task={task}
                                      isSelected={
                                        !!selectedCardId &&
                                        task.id === selectedCardId
                                      }
                                      isPredecessor={isPred}
                                      isDimmed={isDimmed}
                                      onMouseEnter={handleMouseEnter}
                                      onMouseLeave={handleMouseLeave}
                                      onClick={onTaskClick}
                                    />
                                  );
                                })
                            ) : (
                              <div className="kanban-cell-empty">
                                <Box
                                  color="text-body-secondary"
                                  fontSize="body-s"
                                >
                                  —
                                </Box>
                              </div>
                            )}
                          </div>
                        );
                      })}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </SpaceBetween>
    </Container>
  );
}

// Re-export types for consumers
export type {
  MigrationKanbanBoardProps,
  BoardTask,
  BoardTaskStatus,
  ExecutionItem,
  TaskItem,
  Wave,
} from './types';
