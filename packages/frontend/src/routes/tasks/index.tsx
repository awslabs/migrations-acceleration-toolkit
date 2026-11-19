/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Tasks Index Page
 *
 * Lists all tasks across all workflows with status filtering. Tasks are grouped
 * under the migration they belong to: the migration is the first column and the
 * top level of a two-level expandable table, its tasks are the second level.
 */

import {
  Box,
  Button,
  Header,
  Link,
  Pagination,
  PropertyFilter,
  PropertyFilterProps,
  SpaceBetween,
  StatusIndicator,
  Table,
  TableProps,
} from '@cloudscape-design/components';
import type { MigrationSummary, TaskItem } from '../../types/api';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import {
  matchesFilterOperator,
  normalizeFilterValue,
} from '../../utils/filter-match';
import { useCallback, useMemo, useState } from 'react';

import { TaskStatusIndicator } from '../../components/TaskStatus';
import { TaskTypeIcon } from '../../components/Tasks/TaskTypeIcon';
import { formatDuration } from '../../utils/format-duration';
import { useBackend } from '../../hooks/useBackend';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

export interface TasksSearchParams {
  migrationName?: string;
}

/** Migration groups per page — tasks themselves are not paginated. */
const PAGE_SIZE = 10;

/**
 * Migration statuses a migration cannot leave — nothing is going to happen in
 * one of these, so its group opens collapsed.
 */
const TERMINAL_MIGRATION_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/**
 * One row of the tasks table. Both levels share a single type so the table's
 * item generic holds: `migration` rows are the top level and own `children`,
 * `task` rows are the tasks nested underneath.
 */
interface TaskTableRow {
  /** Stable row identity for `trackBy` / expansion state. */
  key: string;
  kind: 'migration' | 'task';
  /** Name shown in the migration column (falls back to a shortened id). */
  migrationName: string;
  /** Migration id, when the task belongs to one. */
  migrationId?: string;
  /** The migration entity, when the platform still has it. */
  migration?: MigrationSummary;
  /** The task — only on `task` rows. */
  task?: TaskItem;
  /** Tasks of this migration — only on `migration` rows. */
  children: TaskTableRow[];
}

export const Route = createFileRoute('/tasks/')({
  component: RouteComponent,
  validateSearch: (search: Record<string, unknown>): TasksSearchParams => ({
    migrationName:
      typeof search.migrationName === 'string'
        ? search.migrationName
        : undefined,
  }),
});

function RouteComponent() {
  const { t } = useTranslation('tasks');
  const nav = useNavigate();
  const backend = useBackend();
  const { migrationName } = Route.useSearch();

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);

  // Expansion state is layered so a migration that appears later (the list
  // refetches every 5s) still gets a sensible default:
  //   per-group choice  >  Expand/Collapse all  >  per-migration default
  const [expandOverrides, setExpandOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(new Map());
  const [expandAllGroups, setExpandAllGroups] = useState<boolean>();

  // Undefined until the user picks a column, so the table opens in the default
  // order (most recent task first) with no column marked as sorted.
  const [sortingColumn, setSortingColumn] =
    useState<TableProps.SortingColumn<TaskTableRow>>();
  const [sortingDescending, setSortingDescending] = useState(false);

  // PropertyFilter query state - default to status == 'started',
  // optionally pre-filtered by migration name from URL search params
  const [query, setQuery] = useState<PropertyFilterProps.Query>(() => {
    const tokens: PropertyFilterProps.Token[] = [
      {
        propertyKey: 'status',
        operator: '=',
        value: 'started',
      },
    ];

    if (migrationName) {
      tokens.push({
        propertyKey: 'migrationName',
        operator: ':',
        value: migrationName,
      });
    }

    return { tokens, operation: 'and' };
  });

  // Fetch all tasks
  const { data, isLoading, refetch } = useQuery({
    ...backend.tasks.list.queryOptions({}),
    refetchInterval: 15000,
  });

  // Fetch the migrations so a group row can show details of the migration
  // itself (workflow, phase, entity count) beyond just its name.
  const { data: migrationsData } = useQuery({
    ...backend.migrations.listMigrations.queryOptions({}),
    refetchInterval: 30000,
  });

  const migrationsById = useMemo(() => {
    const byId = new Map<string, MigrationSummary>();
    for (const migration of migrationsData?.migrations ?? []) {
      byId.set(migration.id, migration);
    }
    return byId;
  }, [migrationsData?.migrations]);

  const filteringProperties: PropertyFilterProps.FilteringProperty[] = [
    {
      key: 'name',
      propertyLabel: t('filter.taskName'),
      groupValuesLabel: t('filter.taskNameValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'status',
      propertyLabel: t('filter.status'),
      groupValuesLabel: t('filter.statusValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'migrationName',
      propertyLabel: t('filter.migration'),
      groupValuesLabel: t('filter.migrationValues'),
      operators: [':', '!:', '=', '!='],
    },
    {
      key: 'type',
      propertyLabel: t('filter.type'),
      groupValuesLabel: t('filter.typeValues'),
      operators: [':', '!:', '=', '!='],
    },
    // Engine and task definition are engine-internal names rather than
    // something a user searches a task board by, so they are not offered as
    // filter properties. Free text below still matches them.
  ];

  // Apply the PropertyFilter to the flat task list, then sort by most recent
  // startedAt. Filtering stays task-level so a query narrows the tasks inside
  // each group and drops groups left with nothing.
  const filteredTasks = useMemo(() => {
    if (!data?.tasks) return [];

    let filtered = [...data.tasks];

    // Apply PropertyFilter
    if (query.tokens && query.tokens.length > 0) {
      filtered = filtered.filter((task) => {
        return query.tokens!.every((token) => {
          const { propertyKey, operator, value } = token;

          let itemValue: string | undefined;
          switch (propertyKey) {
            case 'name':
              itemValue = task.name;
              break;
            case 'status':
              itemValue = task.status;
              break;
            case 'migrationName':
              itemValue = task.migrationName || '';
              break;
            case 'type':
              itemValue = task.type;
              break;
            default:
              // Free text search across all fields
              const searchText = normalizeFilterValue(value);
              return (
                normalizeFilterValue(task.name).includes(searchText) ||
                normalizeFilterValue(task.status).includes(searchText) ||
                (task.migrationName &&
                  normalizeFilterValue(task.migrationName).includes(
                    searchText,
                  )) ||
                normalizeFilterValue(task.type).includes(searchText) ||
                normalizeFilterValue(task.engineName).includes(searchText) ||
                normalizeFilterValue(task.taskDefinitionName).includes(
                  searchText,
                )
              );
          }

          return matchesFilterOperator(itemValue, operator, value);
        });
      });
    }

    // Sort by most recent
    return filtered.sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );
  }, [data?.tasks, query]);

  /**
   * Group the matching tasks under their migration, preserving the
   * most-recent-first order of `filteredTasks` for both the groups and the
   * tasks inside them.
   */
  const groupedRows = useMemo<TaskTableRow[]>(() => {
    const groups = new Map<string, TaskTableRow>();

    for (const task of filteredTasks) {
      // Tasks that predate migrations (or belong to a bare execution) group by
      // their instance id, which is what the flat table used to show.
      const groupKey = task.migrationId ?? task.instanceId;
      let group = groups.get(groupKey);

      if (!group) {
        const migration = task.migrationId
          ? migrationsById.get(task.migrationId)
          : undefined;
        group = {
          key: `migration:${groupKey}`,
          kind: 'migration',
          migrationName:
            task.migrationName ??
            migration?.name ??
            `${task.instanceId.slice(0, 8)}...`,
          migrationId: task.migrationId,
          migration,
          children: [],
        };
        groups.set(groupKey, group);
      }

      group.children.push({
        key: `task:${task.token}`,
        kind: 'task',
        migrationName: group.migrationName,
        migrationId: task.migrationId,
        migration: group.migration,
        task,
        children: [],
      });
    }

    return [...groups.values()];
  }, [filteredTasks, migrationsById]);

  /**
   * Roll a group's task statuses into one indicator: anything failed is what
   * the user needs to see first, then anything still running, otherwise the
   * whole migration's tasks are done.
   */
  const getGroupStatusIndicator = useCallback(
    (row: TaskTableRow) => {
      const failed = row.children.filter(
        (child) => child.task?.status === 'failed',
      ).length;
      if (failed > 0) {
        return (
          <StatusIndicator type="error">
            {t('list.groupStatusFailed', { count: failed })}
          </StatusIndicator>
        );
      }

      const started = row.children.filter(
        (child) => child.task?.status === 'started',
      ).length;
      if (started > 0) {
        return (
          <StatusIndicator type="in-progress">
            {t('list.groupStatusInProgress', { count: started })}
          </StatusIndicator>
        );
      }

      return (
        <StatusIndicator type="success">
          {t('list.groupStatusCompleted')}
        </StatusIndicator>
      );
    },
    [t],
  );

  /**
   * Whether a group opens expanded before the user touches it: only migrations
   * with work still in progress do. A migration that has reached a terminal
   * status has nothing left to act on, so it stays collapsed even if one of its
   * tasks was left mid-flight (e.g. a cancelled migration).
   */
  const isExpandedByDefault = useCallback((row: TaskTableRow) => {
    if (
      row.migration &&
      TERMINAL_MIGRATION_STATUSES.has(row.migration.status)
    ) {
      return false;
    }
    return row.children.some((child) => child.task?.status === 'started');
  }, []);

  const isExpanded = useCallback(
    (row: TaskTableRow) =>
      expandOverrides.get(row.key) ??
      expandAllGroups ??
      isExpandedByDefault(row),
    [expandAllGroups, expandOverrides, isExpandedByDefault],
  );

  /** The migration's own details, shown under its name on a group row. */
  const getMigrationDetails = useCallback(
    (migration: MigrationSummary | undefined) => {
      if (!migration) return undefined;

      const parts = [
        migration.workflowName ?? migration.engineName ?? migration.workflowId,
        t(`list.phase.${migration.phase}`, { defaultValue: migration.phase }),
        t('list.entityCount', { count: migration.entities.length }),
      ].filter(Boolean);

      return parts.join(' · ');
    },
    [t],
  );

  /** The point in time a group row reports as its start. */
  const getGroupStartedAt = useCallback((row: TaskTableRow) => {
    if (row.migration) return row.migration.createdAt;
    // No migration entity (or it has been deleted): fall back to the earliest
    // task in the group, which is when work on it actually began.
    return row.children.reduce<string | undefined>((earliest, child) => {
      const startedAt = child.task?.startedAt;
      if (!startedAt) return earliest;
      return !earliest || startedAt < earliest ? startedAt : earliest;
    }, undefined);
  }, []);

  // Column definitions. The migration is the first column and carries the
  // expand toggle; the remaining columns are blank on a group row unless there
  // is a meaningful aggregate to show.
  const columnDefinitions = useMemo<
    TableProps.ColumnDefinition<TaskTableRow>[]
  >(
    () => [
      {
        id: 'migration',
        header: t('columns.migration'),
        // A group row is the heading for the tasks nested under it, so the
        // migration name is one step larger than a task name and its details
        // line sits at the task-name size — big enough to read, still clearly
        // secondary to the name above it.
        cell: (row) => {
          if (row.kind === 'task') return '';
          const details = getMigrationDetails(row.migration);
          return (
            <SpaceBetween size="xxxs">
              {row.migrationId ? (
                <Link
                  fontSize="heading-s"
                  onFollow={(e) => {
                    e.preventDefault();
                    void nav({
                      to: '/migrations/$executionId',
                      params: { executionId: row.migrationId! },
                    });
                  }}
                >
                  {row.migrationName}
                </Link>
              ) : (
                <Box variant="span" fontSize="heading-s">
                  {row.migrationName}
                </Box>
              )}
              {details && (
                <Box fontSize="body-m" color="text-body-secondary">
                  {details}
                </Box>
              )}
            </SpaceBetween>
          );
        },
        sortingField: 'migrationName',
        sortingComparator: (a, b) =>
          a.migrationName.localeCompare(b.migrationName),
        width: 260,
      },
      {
        id: 'name',
        header: t('columns.taskName'),
        cell: (row) =>
          row.task?.token ? (
            <Link
              onFollow={(e) => {
                e.preventDefault();
                void nav({
                  to: '/tasks/$token',
                  params: { token: row.task!.token as string },
                });
              }}
            >
              {row.task.name}
            </Link>
          ) : row.task ? (
            // Visible, but not openable: the caller may see this task and may not run it.
            <>{row.task.name}</>
          ) : (
            <Box color="text-body-secondary">
              {t('list.taskCount', { count: row.children.length })}
            </Box>
          ),
        sortingField: 'name',
        // Group rows have no task name of their own — order them by the name of
        // their first (most recent) task so the column stays meaningful.
        sortingComparator: (a, b) =>
          (a.task?.name ?? a.children[0]?.task?.name ?? '').localeCompare(
            b.task?.name ?? b.children[0]?.task?.name ?? '',
          ),
      },
      {
        id: 'status',
        header: t('columns.status'),
        cell: (row) =>
          row.task ? (
            <TaskStatusIndicator status={row.task.status} />
          ) : (
            getGroupStatusIndicator(row)
          ),
        sortingField: 'status',
        sortingComparator: (a, b) =>
          (a.task?.status ?? '').localeCompare(b.task?.status ?? ''),
      },
      {
        id: 'duration',
        header: t('columns.duration'),
        cell: (row) =>
          row.task
            ? formatDuration(row.task.startedAt, row.task.finishedAt)
            : '',
        width: 100,
      },
      {
        id: 'startedAt',
        header: t('columns.started'),
        cell: (row) => {
          const startedAt = row.task?.startedAt ?? getGroupStartedAt(row);
          return startedAt ? new Date(startedAt).toLocaleString() : '';
        },
        sortingField: 'startedAt',
        sortingComparator: (a, b) => {
          const aStartedAt = a.task?.startedAt ?? getGroupStartedAt(a) ?? '';
          const bStartedAt = b.task?.startedAt ?? getGroupStartedAt(b) ?? '';
          return aStartedAt.localeCompare(bStartedAt);
        },
      },
      {
        id: 'type',
        header: t('columns.type'),
        cell: (row) => (row.task ? <TaskTypeIcon type={row.task.type} /> : ''),
        width: 100,
      },
    ],
    [getGroupStartedAt, getGroupStatusIndicator, getMigrationDetails, nav, t],
  );

  // Sort the migration groups — and, with the same comparator, the tasks inside
  // each of them. Resolved from the current column definitions rather than the
  // stored column so a locale change re-sorts with the new labels.
  const sortedRows = useMemo(() => {
    const comparator = sortingColumn?.sortingField
      ? columnDefinitions.find(
          (column) => column.sortingField === sortingColumn.sortingField,
        )?.sortingComparator
      : undefined;
    if (!comparator) return groupedRows;

    const direction = sortingDescending ? -1 : 1;
    const sort = (rows: TaskTableRow[]) =>
      [...rows].sort((a, b) => direction * comparator(a, b));

    return sort(groupedRows).map((group) => ({
      ...group,
      children: sort(group.children),
    }));
  }, [columnDefinitions, groupedRows, sortingColumn, sortingDescending]);

  // Paginate the migration groups; a group always shows all of its tasks.
  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return sortedRows.slice(start, start + PAGE_SIZE);
  }, [sortedRows, currentPage]);

  const expandedItems = useMemo(
    () => paginatedRows.filter(isExpanded),
    [paginatedRows, isExpanded],
  );

  /** Expand or collapse every group, dropping any per-group choices. */
  const setAllExpanded = (expanded: boolean) => {
    setExpandAllGroups(expanded);
    setExpandOverrides(new Map());
  };

  return (
    <Table
      variant="full-page"
      header={
        <Header
          variant="awsui-h1-sticky"
          actions={
            <SpaceBetween size="xs" direction="horizontal">
              <Button onClick={() => setAllExpanded(true)}>
                {t('list.expandAll')}
              </Button>
              <Button onClick={() => setAllExpanded(false)}>
                {t('list.collapseAll')}
              </Button>
              <Button iconName="refresh" onClick={() => refetch()}>
                {t('common:actions.refresh')}
              </Button>
            </SpaceBetween>
          }
          counter={`(${filteredTasks.length})`}
        >
          {t('list.title')}
        </Header>
      }
      columnDefinitions={columnDefinitions}
      items={paginatedRows}
      trackBy="key"
      ariaLabels={{
        expandButtonLabel: (row) =>
          t('list.expandMigration', { name: row.migrationName }),
        collapseButtonLabel: (row) =>
          t('list.collapseMigration', { name: row.migrationName }),
      }}
      expandableRows={{
        getItemChildren: (row) => row.children,
        isItemExpandable: (row) => row.kind === 'migration',
        expandedItems,
        onExpandableItemToggle: ({ detail }) =>
          setExpandOverrides((current) =>
            new Map(current).set(detail.item.key, detail.expanded),
          ),
      }}
      sortingColumn={sortingColumn}
      sortingDescending={sortingDescending}
      onSortingChange={({ detail }) => {
        setSortingColumn(detail.sortingColumn);
        setSortingDescending(detail.isDescending ?? false);
        setCurrentPage(1);
      }}
      loading={isLoading}
      loadingText={t('list.loadingText')}
      empty={
        <Box textAlign="center" color="inherit">
          <b>{t('list.noTasks')}</b>
          <Box padding={{ bottom: 's' }} variant="p" color="inherit">
            {t('list.noTasksDescription')}
          </Box>
        </Box>
      }
      pagination={
        <Pagination
          currentPageIndex={currentPage}
          pagesCount={Math.ceil(sortedRows.length / PAGE_SIZE) || 1}
          onChange={({ detail }) => setCurrentPage(detail.currentPageIndex)}
        />
      }
      filter={
        <PropertyFilter
          query={query}
          onChange={({ detail }) => {
            setQuery(detail);
            setCurrentPage(1);
          }}
          filteringProperties={filteringProperties}
          filteringPlaceholder={t('list.searchPlaceholder')}
          filteringAriaLabel={t('list.filterAriaLabel')}
          countText={t('common:filter.match', { count: filteredTasks.length })}
        />
      }
    />
  );
}
