/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Button,
  ContentLayout,
  Header,
  PropertyFilterProps,
  SpaceBetween,
  Tabs,
} from '@cloudscape-design/components';
import { useMemo, useState } from 'react';

import { DefaultDashboardSection } from '../DashboardView/DefaultDashboardSection';
import { MigrationStatusSection } from './MigrationStatusSection';
import { MigrationTable } from './MigrationTable';
import { TabLabelWithInfo } from '../TabLabelWithInfo';
import { useBackend } from '../../hooks/useBackend';
import { useCan } from '../UserProvider';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useReadyEnginesQuery } from '../../hooks/useEnginesQuery';
import { useTranslation } from 'react-i18next';

export function MigrationDashboard() {
  const api = useBackend();
  const nav = useNavigate();
  const { t } = useTranslation('migrations');
  const canCreate = useCan('platform:migration.create');

  // Whether any engine is ready, from the public read: this is everyone's landing
  // page, and the administrative engine list is refused to a user with no global
  // permission — which under enforcement meant a denial every 30 seconds for them.
  // The bootstrap read returns ready engines only, so a non-empty list is the answer.
  const { data: enginesData, isLoading: enginesLoading } = useReadyEnginesQuery(
    {
      refetchInterval: 30000,
    },
  );

  const hasActiveEngines = useMemo(() => {
    if (enginesLoading || !enginesData?.engines) return true; // assume true while loading
    return enginesData.engines.length > 0;
  }, [enginesData, enginesLoading]);

  const { data, isLoading } = useQuery({
    ...api.migrations.listMigrations.queryOptions({}),
    refetchInterval: 30000,
  });

  const [tableQuery, setTableQuery] = useState<PropertyFilterProps.Query>({
    tokens: [],
    operation: 'and',
  });

  return (
    <ContentLayout
      header={
        <Header
          variant="h1"
          description={t('dashboard.description')}
          actions={
            <Button
              variant="primary"
              // Disabled rather than hidden, as elsewhere: a greyed-out New says
              // "not yours to do", where a missing button reads as a broken page.
              disabled={!canCreate}
              onClick={() => void nav({ to: '/migrations/create' })}
            >
              {t('table.new')}
            </Button>
          }
        >
          {t('dashboard.title')}
        </Header>
      }
    >
      <SpaceBetween size="l">
        {!hasActiveEngines && (
          <Alert
            type="warning"
            header={t('noEngines.header')}
            action={
              <Button onClick={() => nav({ to: '/engines' })}>
                {t('noEngines.action')}
              </Button>
            }
          >
            {t('noEngines.message')}
          </Alert>
        )}
        <Tabs
          tabs={[
            {
              id: 'status',
              label: (
                <TabLabelWithInfo
                  text={t('status.tabTitle')}
                  topic="migrations.overview"
                />
              ),
              content: (
                <MigrationStatusSection
                  totalMigrations={data?.total ?? 0}
                  migrations={data?.migrations ?? []}
                  loading={isLoading}
                  onFilterByStatus={setTableQuery}
                >
                  <MigrationTable
                    migrations={data?.migrations ?? []}
                    loading={isLoading}
                    embedded
                    query={tableQuery}
                    onQueryChange={setTableQuery}
                  />
                </MigrationStatusSection>
              ),
            },
            {
              id: 'platform',
              label: (
                <TabLabelWithInfo
                  text={t('dashboard.platformOverview')}
                  topic="migrations.platformDashboard"
                />
              ),
              content: <DefaultDashboardSection source="platform" />,
            },
          ]}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}
