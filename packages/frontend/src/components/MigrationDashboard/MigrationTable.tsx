/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Badge,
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
import type { Migration, MigrationStatus } from './types';
import { matchesFilterOperator } from '../../utils/filter-match';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useNavigate } from '@tanstack/react-router';

interface MigrationTableProps {
  readonly migrations: readonly Migration[];
  readonly loading: boolean;
  readonly embedded?: boolean;
  readonly query?: PropertyFilterProps.Query;
  readonly onQueryChange?: (query: PropertyFilterProps.Query) => void;
}

const PAGE_SIZE = 10;

function getStatusIndicatorType(
  status: MigrationStatus,
): 'success' | 'in-progress' | 'error' | 'stopped' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'error';
    case 'cancelled':
      return 'stopped';
    case 'running':
      return 'in-progress';
  }
}

/**
 * The creator as shown in the table. Migrations created before the platform
 * recorded one — and any created by an unidentified caller — have none.
 */
function renderedCreatedBy(migration: Migration): string {
  return migration.createdBy ?? '-';
}

function matchesToken(
  migration: Migration,
  token: PropertyFilterProps.Token,
): boolean {
  const { propertyKey, operator, value } = token;
  const lowerValue = value.toLowerCase();

  if (!propertyKey) {
    const name = migration.name ?? '';
    const type =
      migration.workflowName ?? migration.engineName ?? migration.workflowId;
    const tags = migration.tags ?? [];
    return (
      name.toLowerCase().includes(lowerValue) ||
      type.toLowerCase().includes(lowerValue) ||
      migration.status.toLowerCase().includes(lowerValue) ||
      (migration.createdBy ?? '').toLowerCase().includes(lowerValue) ||
      tags.some((t: string) => t.toLowerCase().includes(lowerValue))
    );
  }

  let itemValue: string;
  switch (propertyKey) {
    case 'name':
      itemValue = migration.name ?? '';
      break;
    case 'workflowName':
      itemValue =
        migration.workflowName ?? migration.engineName ?? migration.workflowId;
      break;
    case 'status':
      itemValue = migration.status;
      break;
    case 'tags':
      itemValue = (migration.tags ?? []).join(' ');
      break;
    case 'createdBy':
      itemValue = migration.createdBy ?? '';
      break;
    default:
      return true;
  }

  return matchesFilterOperator(itemValue, operator, value);
}

export function MigrationTable({
  migrations,
  loading,
  embedded,
  query: controlledQuery,
  onQueryChange,
}: MigrationTableProps) {
  const navigate = useNavigate();
  const { t } = useTranslation('migrations');

  const [internalQuery, setInternalQuery] = useState<PropertyFilterProps.Query>(
    { tokens: [], operation: 'and' },
  );
  const query = controlledQuery ?? internalQuery;
  const setQuery = onQueryChange ?? setInternalQuery;
  const [currentPage, setCurrentPage] = useState(1);
  // Undefined until the user picks a column, so the table opens in the order
  // the backend returned (newest first) with no column marked as sorted.
  const [sortingColumn, setSortingColumn] =
    useState<TableProps.SortingColumn<Migration>>();
  const [sortingDescending, setSortingDescending] = useState(false);

  const filteredItems = useMemo(() => {
    const tokens = query.tokens ?? [];
    if (tokens.length === 0) return [...migrations];

    const matchesAll = (m: Migration) =>
      tokens.every((token) => matchesToken(m, token));
    const matchesAny = (m: Migration) =>
      tokens.some((token) => matchesToken(m, token));
    return migrations.filter(
      query.operation === 'or' ? matchesAny : matchesAll,
    );
  }, [migrations, query]);

  const getStatusLabel = useCallback(
    (status: MigrationStatus): string => {
      switch (status) {
        case 'completed':
          return t('status.completed');
        case 'running':
          return t('status.running');
        case 'failed':
          return t('status.failed');
        case 'cancelled':
          return t('status.cancelled');
      }
    },
    [t],
  );

  const filteringProperties: PropertyFilterProps.FilteringProperty[] = useMemo(
    () => [
      {
        key: 'name',
        propertyLabel: t('table.name'),
        groupValuesLabel: t('table.name'),
        operators: [':', '!:', '=', '!='] as const,
      },
      {
        key: 'workflowName',
        propertyLabel: t('table.type'),
        groupValuesLabel: t('table.type'),
        operators: [':', '!:', '=', '!='] as const,
      },
      {
        key: 'status',
        propertyLabel: t('table.status'),
        groupValuesLabel: t('table.status'),
        operators: [':', '!:', '=', '!='] as const,
      },
      {
        key: 'tags',
        propertyLabel: t('table.tags'),
        groupValuesLabel: t('table.tags'),
        operators: [':', '!:', '=', '!='] as const,
      },
      {
        key: 'createdBy',
        propertyLabel: t('table.createdBy'),
        groupValuesLabel: t('table.createdBy'),
        operators: [':', '!:', '=', '!='] as const,
      },
    ],
    [t],
  );

  const columnDefinitions = useMemo<TableProps.ColumnDefinition<Migration>[]>(
    () => [
      {
        id: 'name',
        header: t('table.name'),
        cell: (item) => (
          <Link
            onFollow={(e) => {
              e.preventDefault();
              void navigate({
                to: '/migrations/$executionId',
                params: { executionId: item.id },
              });
            }}
          >
            {item.name ?? item.id}
          </Link>
        ),
        sortingField: 'name',
        // Sort on what the cell renders: nameless migrations show their id.
        sortingComparator: (a, b) =>
          (a.name ?? a.id).localeCompare(b.name ?? b.id),
        width: 200,
      },
      {
        id: 'type',
        header: t('table.type'),
        cell: (item) => item.workflowName ?? item.engineName ?? item.workflowId,
        width: 150,
      },
      {
        id: 'tags',
        header: t('table.tags'),
        cell: (item) => {
          const tags = item.tags ?? [];
          return tags.length > 0 ? (
            <SpaceBetween size="xs" direction="horizontal">
              {tags.map((tag: string) => (
                <Badge key={tag} color="blue">
                  {tag}
                </Badge>
              ))}
            </SpaceBetween>
          ) : (
            '-'
          );
        },
        width: 150,
      },
      {
        id: 'status',
        header: t('table.status'),
        cell: (item) => (
          <StatusIndicator type={getStatusIndicatorType(item.status)}>
            {getStatusLabel(item.status)}
          </StatusIndicator>
        ),
        sortingField: 'status',
        // Sort by the label shown in the cell rather than the raw status, so the
        // order matches what the user reads (and follows the active locale).
        sortingComparator: (a, b) =>
          getStatusLabel(a.status).localeCompare(getStatusLabel(b.status)),
        width: 130,
      },
      {
        id: 'createdBy',
        header: t('table.createdBy'),
        cell: (item) => renderedCreatedBy(item),
        sortingField: 'createdBy',
        // Sort on what the cell renders, so migrations with no recorded creator
        // group together under the placeholder rather than scattering.
        sortingComparator: (a, b) =>
          renderedCreatedBy(a).localeCompare(renderedCreatedBy(b)),
        width: 150,
      },
    ],
    [getStatusLabel, navigate, t],
  );

  const sortedItems = useMemo(() => {
    // Resolve the comparator from the current column definitions rather than
    // from the stored column, so a locale change re-sorts with the new labels.
    const comparator = sortingColumn?.sortingField
      ? columnDefinitions.find(
          (column) => column.sortingField === sortingColumn.sortingField,
        )?.sortingComparator
      : undefined;
    if (!comparator) return filteredItems;
    const sorted = [...filteredItems].sort(comparator);
    return sortingDescending ? sorted.reverse() : sorted;
  }, [columnDefinitions, filteredItems, sortingColumn, sortingDescending]);

  const paginatedItems = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return sortedItems.slice(start, start + PAGE_SIZE);
  }, [sortedItems, currentPage]);

  return (
    <Table
      header={
        <Header variant="h2" counter={`(${filteredItems.length})`}>
          {t('table.title')}
        </Header>
      }
      variant={embedded ? 'embedded' : undefined}
      columnDefinitions={columnDefinitions}
      items={paginatedItems}
      loading={loading}
      loadingText={t('table.loadingText')}
      trackBy="id"
      sortingColumn={sortingColumn}
      sortingDescending={sortingDescending}
      onSortingChange={({ detail }) => {
        setSortingColumn(detail.sortingColumn);
        setSortingDescending(detail.isDescending ?? false);
        setCurrentPage(1);
      }}
      empty={
        <Box textAlign="center" color="inherit">
          <b>{t('table.noMigrations')}</b>
          <Box padding={{ bottom: 's' }} variant="p" color="inherit">
            {t('table.noMigrationsDescription')}
          </Box>
          <Button onClick={() => void navigate({ to: '/migrations/create' })}>
            {t('table.startMigration')}
          </Button>
        </Box>
      }
      pagination={
        <Pagination
          currentPageIndex={currentPage}
          pagesCount={Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))}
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
          filteringPlaceholder={t('table.searchPlaceholder')}
          filteringAriaLabel={t('table.filterAriaLabel')}
          countText={t('common:filter.match', { count: filteredItems.length })}
        />
      }
    />
  );
}
