/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Badge,
  BadgeProps,
  Header,
  Table,
  TableProps,
} from '@cloudscape-design/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { RouterOutputs } from '../../types/api';

export type ResourceRow =
  RouterOutputs['resources']['list']['resources'][number];
export type ResourceStatus = ResourceRow['status'];

// Status values come from the engine verbatim, so they are not translated. Only
// the "all" sentinel gets a label.
export const STATUS_VALUES = [
  'discovered',
  'assessed',
  'planned',
  'in_progress',
  'completed',
  'failed',
  'skipped',
  'cancelled',
] as const;

const STATUS_COLOR: Record<string, BadgeProps['color']> = {
  discovered: 'grey',
  assessed: 'blue',
  planned: 'blue',
  in_progress: 'severity-medium',
  completed: 'green',
  failed: 'red',
  skipped: 'grey',
  cancelled: 'red',
};

// resource_id alone is not unique across migrations/engines.
export function resourceKey(resource: ResourceRow): string {
  return `${resource.execution_id}/${resource.engine_name}/${resource.resource_id}`;
}

export function tagSummary(tags: Record<string, unknown>): string {
  const keys = Object.keys(tags ?? {});
  if (keys.length === 0) return '—';
  return keys.map((key) => `${key}=${String(tags[key])}`).join(', ');
}

function statusCell(status: ResourceStatus) {
  return <Badge color={STATUS_COLOR[status] ?? 'grey'}>{status}</Badge>;
}

/**
 * One table per engine: a single engine's tags form a fixed column set, so they
 * expand into columns rather than being summarised.
 *
 * Read-only by default. Passing `onSelectionChange` turns on single-row selection
 * so a caller can act on a resource, and `actions` renders alongside the header.
 * `hideMigrationColumn` drops the migration link on surfaces already scoped to one.
 */
export function EngineResourceTable({
  engineName,
  rows,
  loading,
  selectedResource,
  onSelectionChange,
  actions,
  hideMigrationColumn,
}: {
  engineName: string;
  rows: ResourceRow[];
  loading: boolean;
  selectedResource?: ResourceRow;
  onSelectionChange?: (resource: ResourceRow | undefined) => void;
  actions?: ReactNode;
  hideMigrationColumn?: boolean;
}) {
  const { t } = useTranslation('resources');
  const tagKeys = useMemo(
    () =>
      Array.from(
        new Set(
          rows.flatMap((resource) => Object.keys(resource.engine_tags ?? {})),
        ),
      ).sort(),
    [rows],
  );

  const columnDefinitions = useMemo<TableProps.ColumnDefinition<ResourceRow>[]>(
    () => [
      {
        id: 'resource_id',
        header: t('columns.resourceId'),
        cell: (resource) => resource.resource_id,
      },
      {
        id: 'name',
        header: t('columns.name'),
        cell: (resource) => resource.name,
      },
      {
        id: 'resource_type',
        header: t('columns.type'),
        cell: (resource) => resource.resource_type,
      },
      {
        id: 'status',
        header: t('columns.status'),
        cell: (resource) => statusCell(resource.status),
      },
      {
        id: 'wave_id',
        header: t('columns.wave'),
        cell: (resource) => resource.wave_id ?? '—',
      },
      ...tagKeys.map(
        (key): TableProps.ColumnDefinition<ResourceRow> => ({
          id: `tag:${key}`,
          header: key,
          cell: (resource) => {
            const value = resource.engine_tags?.[key];
            return value === undefined || value === null ? '—' : String(value);
          },
        }),
      ),
      {
        id: 'user_tags',
        header: t('columns.userTags'),
        cell: (resource) => tagSummary(resource.user_tags),
      },
      ...(hideMigrationColumn
        ? []
        : [
            {
              id: 'execution_id',
              header: t('columns.migration'),
              cell: (resource: ResourceRow) => (
                <Link
                  to="/migrations/$executionId"
                  params={{ executionId: resource.execution_id }}
                >
                  {resource.execution_id}
                </Link>
              ),
            },
          ]),
      {
        id: 'updated_at',
        header: t('columns.updated'),
        cell: (resource) => resource.updated_at,
      },
    ],
    [tagKeys, t, hideMigrationColumn],
  );

  return (
    <Table<ResourceRow>
      items={rows}
      loading={loading}
      loadingText={t('loading')}
      columnDefinitions={columnDefinitions}
      trackBy={resourceKey}
      selectionType={onSelectionChange ? 'single' : undefined}
      selectedItems={selectedResource ? [selectedResource] : []}
      onSelectionChange={
        onSelectionChange
          ? ({ detail }) => onSelectionChange(detail.selectedItems[0])
          : undefined
      }
      header={
        <Header counter={`(${rows.length})`} actions={actions}>
          {engineName}
        </Header>
      }
    />
  );
}
