/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useMemo, useState } from 'react';
import {
  Box,
  Button,
  ButtonDropdown,
  Container,
  Header,
  Modal,
  Multiselect,
  MultiselectProps,
  SpaceBetween,
  Tabs,
} from '@cloudscape-design/components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useReadGate } from '../../hooks/useCanCall';
import { useReadyEnginesQuery } from '../../hooks/useEnginesQuery';
import { DashboardView } from '../DashboardView';
import {
  applyToMigration,
  resolveMigrationScope,
} from '../../routes/dashboards.helpers';

const APPLIED_PREFIX = 'applied:';

/**
 * A migration's dashboards: one tab per engine shipping a `migrationDashboard`,
 * then any saved dashboard applied to this migration.
 *
 * Applied dashboards are held by id on the migration, not copied, so editing the
 * saved dashboard updates every migration it is applied to. Authoring happens on
 * the dashboards page; here they are only applied and removed.
 */
export function MigrationDashboardTabs({
  migrationId,
  engineNames,
}: {
  migrationId: string;
  engineNames: string[];
}) {
  const { t } = useTranslation('migrations');
  const api = useBackend();
  const gate = useReadGate(migrationId);
  const queryClient = useQueryClient();
  const { data: enginesData } = useReadyEnginesQuery();

  const [activeTabId, setActiveTabId] = useState<string>();
  const [applyOpen, setApplyOpen] = useState(false);
  const [toApply, setToApply] = useState<readonly MultiselectProps.Option[]>(
    [],
  );

  const { data: migrationData } = useQuery(
    api.migrations.getMigration.queryOptions({ migrationId }),
  );
  const appliedIds = useMemo(
    () => migrationData?.migration?.appliedDashboardIds ?? [],
    [migrationData?.migration?.appliedDashboardIds],
  );

  // `resources.listDashboards` needs a *global* permission, and this panel renders
  // inside a migration — where no migration role could ever supply one. Asking
  // first means a member who may not read saved dashboards simply has none to
  // apply, instead of this tab firing a read that cannot succeed.
  //
  // Through `useReadGate` so that a policy-table failure does not silently remove the
  // saved-dashboard list for an entitled member — `canCall` alone would report `false`
  // for good, since that read never retries.
  const { data: savedData } = useQuery({
    ...api.resources.listDashboards.queryOptions({ source: 'user' }),
    enabled: gate.shouldRead('resources.listDashboards'),
  });
  const saved = useMemo(
    () => (savedData?.dashboards ?? []).map((entry) => entry.dashboard),
    [savedData?.dashboards],
  );

  const setApplied = useMutation({
    ...api.migrations.update.mutationOptions(),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: api.migrations.getMigration.queryKey({ migrationId }),
      }),
  });

  const engineDashboards = useMemo(() => {
    const involvedInMigration = new Set(engineNames);
    return (
      (enginesData?.engines ?? [])
        // `name` on this read is the engine's metadata name (the administrative read
        // calls it engineMetadataName), which is what a task's engineName matches.
        .flatMap(({ name: engineMetadataName, migrationDashboard }) =>
          engineMetadataName &&
          involvedInMigration.has(engineMetadataName) &&
          migrationDashboard
            ? [
                {
                  name: engineMetadataName,
                  dashboard: resolveMigrationScope(
                    migrationDashboard,
                    migrationId,
                  ),
                },
              ]
            : [],
        )
        .sort((a, b) => a.name.localeCompare(b.name))
    );
  }, [enginesData?.engines, engineNames, migrationId]);

  // An id whose dashboard has since been deleted is skipped rather than shown as
  // a broken tab; the stale id stays on the migration until something rewrites it.
  const appliedDashboards = useMemo(() => {
    const byId = new Map(saved.map((dashboard) => [dashboard.id, dashboard]));
    return appliedIds.flatMap((id) => {
      const dashboard = byId.get(id);
      return dashboard ? [{ id, dashboard }] : [];
    });
  }, [appliedIds, saved]);

  const applyIds = (ids: string[]) =>
    setApplied.mutate({ migrationId, appliedDashboardIds: ids });

  const unapplied = useMemo(
    () =>
      saved.filter(
        (dashboard) => dashboard.id && !appliedIds.includes(dashboard.id),
      ),
    [saved, appliedIds],
  );

  const activeAppliedId = activeTabId?.startsWith(APPLIED_PREFIX)
    ? activeTabId.slice(APPLIED_PREFIX.length)
    : undefined;

  const actions = (
    <ButtonDropdown
      ariaLabel={t('dashboard.actionsLabel')}
      items={[
        {
          id: 'apply',
          text: t('dashboard.applyExisting'),
          disabled: unapplied.length === 0,
        },
        {
          id: 'remove',
          text: t('dashboard.removeApplied'),
          disabled: !activeAppliedId,
        },
      ]}
      onItemClick={({ detail }) => {
        if (detail.id === 'apply') {
          setToApply([]);
          setApplyOpen(true);
        } else if (detail.id === 'remove' && activeAppliedId) {
          applyIds(appliedIds.filter((id) => id !== activeAppliedId));
          setActiveTabId(undefined);
        }
      }}
    >
      {t('dashboard.actionsLabel')}
    </ButtonDropdown>
  );

  const tabs = [
    ...engineDashboards.map(({ name, dashboard }) => ({
      id: `engine:${name}`,
      label: name,
      content: <DashboardView dashboard={dashboard} />,
    })),
    ...appliedDashboards.map(({ id, dashboard }) => ({
      id: `${APPLIED_PREFIX}${id}`,
      label: dashboard.name,
      content: (
        <DashboardView dashboard={applyToMigration(dashboard, migrationId)} />
      ),
    })),
  ];

  const applyModal = applyOpen && (
    <Modal
      visible
      onDismiss={() => setApplyOpen(false)}
      header={t('dashboard.applyModalTitle')}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={() => setApplyOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={toApply.length === 0}
              loading={setApplied.isPending}
              onClick={() => {
                applyIds([
                  ...appliedIds,
                  ...toApply.flatMap((option) =>
                    option.value ? [option.value] : [],
                  ),
                ]);
                setApplyOpen(false);
              }}
            >
              {t('dashboard.applyConfirm')}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      <SpaceBetween size="m">
        <Box variant="p" color="text-body-secondary">
          {t('dashboard.applyModalDescription')}
        </Box>
        <Multiselect
          selectedOptions={toApply}
          onChange={({ detail }) => setToApply(detail.selectedOptions)}
          options={unapplied.map((dashboard) => ({
            value: dashboard.id,
            label: dashboard.name,
            description: dashboard.description,
          }))}
          placeholder={t('dashboard.applyPlaceholder')}
        />
      </SpaceBetween>
    </Modal>
  );

  if (tabs.length === 0) {
    return (
      <>
        <Container header={<Header variant="h2" actions={actions} />}>
          <Box textAlign="center" color="text-status-inactive" padding="l">
            {t('dashboard.noDashboards')}
          </Box>
        </Container>
        {applyModal}
      </>
    );
  }

  return (
    <>
      <Tabs
        variant="container"
        actions={actions}
        activeTabId={activeTabId}
        onChange={({ detail }) => setActiveTabId(detail.activeTabId)}
        tabs={tabs}
      />
      {applyModal}
    </>
  );
}
