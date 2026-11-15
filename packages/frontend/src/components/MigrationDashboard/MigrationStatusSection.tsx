/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import {
  Box,
  Button,
  ColumnLayout,
  Container,
  PropertyFilterProps,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import type { Migration } from './types';

const STATUS_FILTERS: Record<
  'completed' | 'running' | 'failed' | 'cancelled',
  PropertyFilterProps.Query
> = {
  completed: {
    operation: 'or',
    tokens: [{ propertyKey: 'status', operator: '=', value: 'completed' }],
  },
  running: {
    operation: 'or',
    tokens: [{ propertyKey: 'status', operator: '=', value: 'running' }],
  },
  failed: {
    operation: 'or',
    tokens: [{ propertyKey: 'status', operator: '=', value: 'failed' }],
  },
  cancelled: {
    operation: 'or',
    tokens: [{ propertyKey: 'status', operator: '=', value: 'cancelled' }],
  },
};

interface MigrationStatusSectionProps {
  readonly totalMigrations: number;
  readonly migrations: readonly Migration[];
  readonly loading: boolean;
  readonly children?: ReactNode;
  readonly onFilterByStatus?: (query: PropertyFilterProps.Query) => void;
}

export function MigrationStatusSection({
  totalMigrations,
  migrations,
  loading,
  children,
  onFilterByStatus,
}: MigrationStatusSectionProps) {
  const { t } = useTranslation('migrations');

  const counts = useMemo(() => {
    const completed = migrations.filter((m) => m.status === 'completed').length;
    const running = migrations.filter((m) => m.status === 'running').length;
    const failed = migrations.filter((m) => m.status === 'failed').length;
    const cancelled = migrations.filter((m) => m.status === 'cancelled').length;
    return { total: totalMigrations, completed, running, failed, cancelled };
  }, [migrations, totalMigrations]);

  // No container header: the "Overview" tab already names this section.
  return (
    <Container>
      <SpaceBetween size="l">
        <ColumnLayout columns={5} minColumnWidth={150} variant="text-grid">
          <StatBox
            label={t('status.totalMigrations')}
            value={counts.total}
            loading={loading}
          />
          <StatBox
            label={t('status.completed')}
            value={counts.completed}
            loading={loading}
            color="text-status-success"
            onFilter={
              onFilterByStatus &&
              (() => onFilterByStatus(STATUS_FILTERS.completed))
            }
          />
          <StatBox
            label={t('status.running')}
            value={counts.running}
            loading={loading}
            color="text-status-info"
            onFilter={
              onFilterByStatus &&
              (() => onFilterByStatus(STATUS_FILTERS.running))
            }
          />
          <StatBox
            label={t('status.failed')}
            value={counts.failed}
            loading={loading}
            color="text-status-error"
            onFilter={
              onFilterByStatus &&
              (() => onFilterByStatus(STATUS_FILTERS.failed))
            }
          />
          <StatBox
            label={t('status.cancelled')}
            value={counts.cancelled}
            loading={loading}
            color="text-status-inactive"
            onFilter={
              onFilterByStatus &&
              (() => onFilterByStatus(STATUS_FILTERS.cancelled))
            }
          />
        </ColumnLayout>

        {children}
      </SpaceBetween>
    </Container>
  );
}

function StatBox({
  label,
  value,
  loading,
  color,
  onFilter,
}: {
  readonly label: string;
  readonly value: number;
  readonly loading: boolean;
  readonly color?: string;
  readonly onFilter?: () => void;
}) {
  const { t } = useTranslation('migrations');
  return (
    <div>
      <Box variant="awsui-key-label">
        {label}
        {onFilter && (
          <Button
            variant="inline-icon"
            iconName="filter"
            ariaLabel={t('status.filterByStatus', { status: label })}
            onClick={onFilter}
          />
        )}
      </Box>
      <Box variant="awsui-value-large" color={color as never}>
        {loading ? '-' : value}
      </Box>
    </div>
  );
}
