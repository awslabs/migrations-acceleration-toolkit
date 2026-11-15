/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  Container,
  DateRangePicker,
  DateRangePickerProps,
  Flashbar,
  FlashbarProps,
  FormField,
  Header,
  Modal,
  Select,
  SelectProps,
  SpaceBetween,
  Textarea,
} from '@cloudscape-design/components';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../hooks/useBackend';
import { useCanCall, useReadGate } from '../hooks/useCanCall';
import { RegistryStatusAlert } from '../components/RegistryStatusAlert';
import { DashboardView } from '../components/DashboardView';
import { DashboardBuilder } from '../components/DashboardBuilder';
import {
  RELATIVE_UNITS,
  dashboardPickerStatus,
  dateRangeToTimeRange,
  requireRange,
  type Dashboard,
  type DateRangePickerValue,
} from './dashboards.helpers';

export const Route = createFileRoute('/dashboards')({
  component: RouteComponent,
});

// Sentinel option value for the "build your own via JSON" choice.
const CUSTOM = '__custom__';
// Sentinel option value for the visual "create a new dashboard" builder.
const CREATE = '__create__';

const CUSTOM_PLACEHOLDER = `{
  "name": "My dashboard",
  "scope": "global",
  "widgets": [
    {
      "title": "Resources by status",
      "view": "bar",
      "metrics": [["Resources/Platform", "Resource", "Count", { "GroupBy": "status" }]]
    }
  ]
}`;

// Presets and custom units limited to those the backend duration grammar
// supports (day + hour/minute/second) — see dateRangeToTimeRange.
const RELATIVE_RANGE_OPTIONS: DateRangePickerProps.RelativeOption[] = [
  { key: 'last-1h', amount: 1, unit: 'hour', type: 'relative' },
  { key: 'last-6h', amount: 6, unit: 'hour', type: 'relative' },
  { key: 'last-1d', amount: 1, unit: 'day', type: 'relative' },
  { key: 'last-7d', amount: 7, unit: 'day', type: 'relative' },
  { key: 'last-30d', amount: 30, unit: 'day', type: 'relative' },
];

function RouteComponent() {
  const { t } = useTranslation('metrics');
  const api = useBackend();
  const canCall = useCanCall();
  // Reading dashboards is in the Users floor role, so this is normally allowed — but
  // that role is editable, so an operator can take it away. Asking first means the page
  // offers no dashboards rather than firing a read that is refused and logged.
  //
  // Through `useReadGate` because this is a whole page region: gating it on `canCall`
  // alone would leave the picker permanently empty — for everyone, entitled or not —
  // whenever the policy table failed to load, since that read never retries.
  const gate = useReadGate();
  const {
    data,
    refetch,
    isFetching: fetchingDashboards,
  } = useQuery({
    ...api.resources.listDashboards.queryOptions({}),
    enabled: gate.shouldRead('resources.listDashboards'),
  });

  const entries = useMemo(() => data?.dashboards ?? [], [data]);
  const options = useMemo<SelectProps.Option[]>(
    () => [
      ...entries.map((entry, index) => ({
        value: String(index),
        label:
          entry.source === 'engine'
            ? t('dashboards.engineSuffix', {
                name: entry.dashboard.name,
                source: entry.sourceName,
              })
            : entry.source === 'user'
              ? t('dashboards.savedSuffix', { name: entry.dashboard.name })
              : entry.dashboard.name,
      })),
      { value: CREATE, label: t('dashboards.createOption') },
      { value: CUSTOM, label: t('dashboards.customOption') },
    ],
    [entries, t],
  );

  const [selected, setSelected] = useState<SelectProps.Option | null>(null);
  const [text, setText] = useState(CUSTOM_PLACEHOLDER);
  const [parseError, setParseError] = useState<string | null>(null);
  // The dashboard currently rendered on the board.
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  // The saved dashboard being edited in the builder, if any.
  const [editing, setEditing] = useState<Dashboard | null>(null);
  const [timeValue, setTimeValue] = useState<DateRangePickerProps.Value | null>(
    null,
  );
  const [flash, setFlash] = useState<FlashbarProps.MessageDefinition[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isCustom = selected?.value === CUSTOM;
  const isCreate = selected?.value === CREATE;
  // The selected default/engine/user entry, when one is picked (not a sentinel).
  const selectedEntry =
    selected && selected.value !== CUSTOM && selected.value !== CREATE
      ? entries[Number(selected.value)]
      : undefined;
  const isSaved = selectedEntry?.source === 'user';

  const notify = (content: string) =>
    setFlash([
      {
        type: 'success',
        content,
        dismissible: true,
        onDismiss: () => setFlash([]),
      },
    ]);

  const deleteDashboard = useMutation({
    ...api.resources.deleteDashboard.mutationOptions(),
    onSuccess: async () => {
      await refetch();
      setConfirmDelete(false);
      setSelected(null);
      setDashboard(null);
      notify(t('dashboards.deletedFlash'));
    },
  });

  const onSelect = (option: SelectProps.Option) => {
    setSelected(option);
    setParseError(null);
    setEditing(null);
    if (option.value === CUSTOM || option.value === CREATE) {
      setDashboard(null);
      return;
    }
    const picked = entries[Number(option.value)];
    if (picked) setDashboard(picked.dashboard);
  };

  // Reselect the just-saved dashboard from the refreshed list (matched by id)
  // and render it, leaving the builder.
  const onSaved = async (saved: Dashboard) => {
    const result = await refetch();
    const list = result.data?.dashboards ?? [];
    const index = list.findIndex((entry) => entry.dashboard.id === saved.id);
    if (index >= 0) {
      setSelected({
        value: String(index),
        label: t('dashboards.savedSuffix', { name: saved.name }),
      });
    }
    setEditing(null);
    setDashboard(saved);
    notify(t('dashboards.savedFlash', { name: saved.name }));
  };

  // Leave the builder: an edit returns to viewing the saved dashboard; a fresh
  // create clears the selection.
  const onCancelBuilder = () => {
    if (editing) setDashboard(editing);
    else setSelected(null);
    setEditing(null);
  };

  const runCustom = () => {
    setParseError(null);
    try {
      const parsed = JSON.parse(text) as Dashboard;
      if (!Array.isArray(parsed.widgets) || parsed.widgets.length === 0) {
        throw new Error(t('dashboards.widgetsRequired'));
      }
      setDashboard(parsed);
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : t('dashboards.invalidJson'),
      );
      setDashboard(null);
    }
  };

  const override = useMemo(
    () =>
      dateRangeToTimeRange(timeValue as DateRangePickerValue | null) ??
      undefined,
    [timeValue],
  );

  const showBuilder = isCreate || editing !== null;

  return (
    <SpaceBetween size="l">
      {flash.length > 0 && <Flashbar items={flash} />}

      <Header variant="awsui-h1-sticky" description={t('dashboards.subtitle')}>
        {t('dashboards.title')}
      </Header>

      <RegistryStatusAlert />

      <Container
        header={<Header variant="h2">{t('dashboards.sectionTitle')}</Header>}
      >
        <SpaceBetween size="s">
          <FormField label={t('dashboards.selectLabel')}>
            <Select
              selectedOption={selected}
              onChange={({ detail }) => onSelect(detail.selectedOption)}
              options={options}
              placeholder={t('dashboards.selectPlaceholder')}
              // Loading rather than "these are your options": until both the
              // permission answer *and* the read itself have landed, a short list means
              // nothing has been fetched yet, not that the user has no dashboards.
              statusType={dashboardPickerStatus({
                waitingForPermission: gate.waiting,
                fetching: fetchingDashboards,
                hasData: data !== undefined,
              })}
              loadingText={t('dashboards.selectLoading')}
            />
          </FormField>

          {isCustom && (
            <>
              <Textarea
                value={text}
                onChange={({ detail }) => setText(detail.value)}
                rows={16}
                spellcheck={false}
                placeholder={t('dashboards.customPlaceholder')}
              />
              <Button variant="primary" onClick={runCustom}>
                {t('dashboards.run')}
              </Button>
              {parseError && (
                <Alert type="error" header={t('dashboards.invalidHeader')}>
                  {parseError}
                </Alert>
              )}
            </>
          )}
        </SpaceBetween>
      </Container>

      {showBuilder && (
        <DashboardBuilder
          key={editing?.id ?? 'new'}
          initialDashboard={editing ?? undefined}
          onSaved={onSaved}
          onCancel={onCancelBuilder}
        />
      )}

      {!showBuilder && dashboard && (
        <Container
          header={
            <Header
              variant="h2"
              description={dashboard.description}
              actions={
                isSaved && (
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button
                      iconName="edit"
                      // Editing a saved dashboard saves it again, so it is the save
                      // permission that decides — not the read that got us here.
                      disabled={!canCall('resources.saveDashboard')}
                      onClick={() => setEditing(selectedEntry.dashboard)}
                    >
                      {t('dashboards.edit')}
                    </Button>
                    <Button
                      iconName="remove"
                      disabled={!canCall('resources.deleteDashboard')}
                      onClick={() => setConfirmDelete(true)}
                    >
                      {t('dashboards.delete')}
                    </Button>
                  </SpaceBetween>
                )
              }
            >
              {dashboard.name}
            </Header>
          }
        >
          <SpaceBetween size="m">
            <FormField label={t('dashboards.timescaleLabel')}>
              <DateRangePicker
                value={timeValue}
                onChange={({ detail }) => setTimeValue(detail.value)}
                relativeOptions={RELATIVE_RANGE_OPTIONS}
                customRelativeRangeUnits={RELATIVE_UNITS}
                isValidRange={requireRange}
                placeholder={t('dashboards.timescalePlaceholder')}
                rangeSelectorMode="default"
              />
            </FormField>
            <DashboardView dashboard={dashboard} override={override} />
          </SpaceBetween>
        </Container>
      )}

      <Modal
        visible={confirmDelete}
        onDismiss={() => setConfirmDelete(false)}
        header={t('dashboards.deleteHeader')}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setConfirmDelete(false)}>
                {t('dashboards.cancel')}
              </Button>
              <Button
                variant="primary"
                loading={deleteDashboard.isPending}
                onClick={() =>
                  selectedEntry?.dashboard.id &&
                  deleteDashboard.mutate({ id: selectedEntry.dashboard.id })
                }
              >
                {t('dashboards.delete')}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t('dashboards.deleteConfirm', {
          name: selectedEntry?.dashboard.name,
        })}
      </Modal>
    </SpaceBetween>
  );
}
