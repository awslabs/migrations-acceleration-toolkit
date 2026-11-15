/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  ButtonDropdown,
  Container,
  Header,
  Input,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useCanCall } from '../../hooks/useCanCall';
import { MetricBuilderModal } from '../MetricBuilder/MetricBuilderModal';
import { DashboardView } from '../DashboardView';
import type { Dashboard, DashboardWidget, Widget } from ':mat/backend';

const EMPTY_DASHBOARD: Dashboard = { name: '', scope: 'global', widgets: [] };

// A DashboardWidget is a Widget plus grid layout; drop those extras so the metric
// builder edits only the metric/view/scope/timeRange. The reverse needs no
// helper — a built Widget already satisfies DashboardWidget (grid fields default
// at render), and an edit spreads over the existing widget to keep its layout.
//
// Seed with the widget's *effective* scope (its own, else the inherited
// dashboard scope) rather than a fabricated 'global', so editing a widget that
// inherits its scope doesn't silently repin it and change its data.
function toWidget(widget: DashboardWidget, dashboardScope: string): Widget {
  return {
    title: widget.title,
    view: widget.view,
    scope: widget.scope ?? dashboardScope,
    timeRange: widget.timeRange,
    metrics: widget.metrics,
  };
}

export function DashboardBuilder({
  initialDashboard,
  onSaved,
  onCancel,
}: {
  initialDashboard?: Dashboard;
  onSaved?: (dashboard: Dashboard) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('metrics');
  const api = useBackend();
  const canCall = useCanCall();
  const [dashboard, setDashboard] = useState<Dashboard>(
    initialDashboard ?? EMPTY_DASHBOARD,
  );
  // Index of the widget being edited, or null when adding a new one; drives the
  // modal's seed and where its result lands.
  const [editing, setEditing] = useState<number | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const save = useMutation({
    ...api.resources.saveDashboard.mutationOptions(),
    onSuccess: ({ dashboard: saved }) => {
      setDashboard(saved);
      onSaved?.(saved);
    },
  });

  const openAdd = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (index: number) => {
    setEditing(index);
    setModalOpen(true);
  };

  const onModalSave = (widget: Widget) => {
    setDashboard((current) => ({
      ...current,
      widgets:
        editing === null
          ? [...current.widgets, widget]
          : current.widgets.map((existing, at) =>
              at === editing ? { ...existing, ...widget } : existing,
            ),
    }));
    setModalOpen(false);
  };

  const removeWidget = (index: number) =>
    setDashboard((current) => ({
      ...current,
      widgets: current.widgets.filter((_, at) => at !== index),
    }));

  // A complete form *and* the permission the save call needs — the endpoint checks
  // platform:dashboard.edit, so offering Save to someone else only produces a refusal
  // after they have done the work of building the dashboard.
  const canSave =
    dashboard.name.trim().length > 0 &&
    dashboard.widgets.length > 0 &&
    canCall('resources.saveDashboard');

  return (
    <SpaceBetween size="l">
      <Container
        header={
          <Header
            variant="h2"
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                {onCancel && (
                  <Button variant="link" onClick={onCancel}>
                    {t('builder.cancel')}
                  </Button>
                )}
                <Button iconName="add-plus" onClick={openAdd}>
                  {t('builder.addMetric')}
                </Button>
                <Button
                  variant="primary"
                  disabled={!canSave}
                  loading={save.isPending}
                  onClick={() => save.mutate({ dashboard })}
                >
                  {t('builder.save')}
                </Button>
              </SpaceBetween>
            }
          >
            {initialDashboard ? t('builder.editTitle') : t('builder.newTitle')}
          </Header>
        }
      >
        <SpaceBetween size="m">
          <Input
            value={dashboard.name}
            onChange={({ detail }) =>
              setDashboard((current) => ({ ...current, name: detail.value }))
            }
            placeholder={t('builder.namePlaceholder')}
          />

          {save.isError && (
            <Alert type="error" header={t('builder.saveErrorHeader')}>
              {save.error instanceof Error
                ? save.error.message
                : t('builder.unknownError')}
            </Alert>
          )}

          {dashboard.widgets.length > 0 ? (
            <DashboardView
              dashboard={dashboard}
              onWidgetsChange={(widgets) =>
                setDashboard((current) => ({ ...current, widgets }))
              }
              renderItemSettings={(index) => (
                <ButtonDropdown
                  variant="icon"
                  items={[
                    { id: 'edit', text: t('builder.editWidget') },
                    { id: 'remove', text: t('builder.removeWidget') },
                  ]}
                  onItemClick={({ detail }) => {
                    if (detail.id === 'edit') openEdit(index);
                    else if (detail.id === 'remove') removeWidget(index);
                  }}
                  ariaLabel={t('builder.widgetActions')}
                />
              )}
            />
          ) : (
            <Box textAlign="center" color="text-body-secondary" padding="l">
              <SpaceBetween size="m" alignItems="center">
                {t('builder.empty')}
                <Button iconName="add-plus" onClick={openAdd}>
                  {t('builder.addMetric')}
                </Button>
              </SpaceBetween>
            </Box>
          )}
        </SpaceBetween>
      </Container>

      <MetricBuilderModal
        visible={modalOpen}
        initialWidget={
          editing === null
            ? undefined
            : toWidget(dashboard.widgets[editing], dashboard.scope ?? 'global')
        }
        onDismiss={() => setModalOpen(false)}
        onSave={onModalSave}
      />
    </SpaceBetween>
  );
}
