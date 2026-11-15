/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Header,
  Select,
  SelectProps,
  SpaceBetween,
} from '@cloudscape-design/components';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { RegistryStatusAlert } from '../components/RegistryStatusAlert';
import {
  EngineResourceTable,
  STATUS_VALUES,
  type ResourceRow,
  type ResourceStatus,
} from '../components/ResourceTable';
import { useBackend } from '../hooks/useBackend';

export const Route = createFileRoute('/resources')({
  component: RouteComponent,
});

function RouteComponent() {
  const api = useBackend();
  const { t } = useTranslation('resources');

  const statusOptions = useMemo<SelectProps.Option[]>(
    () => [
      { label: t('allStatuses'), value: '' },
      ...STATUS_VALUES.map((value) => ({ label: value, value })),
    ],
    [t],
  );
  const [status, setStatus] = useState<SelectProps.Option>({ value: '' });
  const selectedStatus =
    statusOptions.find((option) => option.value === status.value) ??
    statusOptions[0];

  const { data, isLoading } = useQuery({
    ...api.resources.list.queryOptions({
      status: (status.value || undefined) as ResourceStatus | undefined,
    }),
    refetchInterval: 5000,
  });

  const items = (data?.resources ?? []) as ResourceRow[];

  const byEngine = useMemo(() => {
    const groups = new Map<string, ResourceRow[]>();
    for (const resource of items) {
      const list = groups.get(resource.engine_name) ?? [];
      list.push(resource);
      groups.set(resource.engine_name, list);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [items]);

  return (
    <SpaceBetween size="l">
      <Header
        variant="awsui-h1-sticky"
        counter={`(${items.length})`}
        description={t('description')}
        actions={
          <Select
            selectedOption={selectedStatus}
            onChange={({ detail }) => setStatus(detail.selectedOption)}
            options={statusOptions}
            placeholder={t('filterByStatus')}
          />
        }
      >
        {t('title')}
      </Header>

      <RegistryStatusAlert />

      {byEngine.length === 0 ? (
        <Box textAlign="center" padding={{ vertical: 'xxl' }}>
          <SpaceBetween size="m">
            <Box variant="h3">{t('noResources')}</Box>
            <Box variant="p" color="text-body-secondary">
              {t('noResourcesDescription')}
            </Box>
          </SpaceBetween>
        </Box>
      ) : (
        byEngine.map(([engineName, rows]) => (
          <EngineResourceTable
            key={engineName}
            engineName={engineName}
            rows={rows}
            loading={isLoading}
          />
        ))
      )}
    </SpaceBetween>
  );
}
