/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Container,
  DateRangePickerProps,
  SpaceBetween,
  Spinner,
  Tabs,
} from '@cloudscape-design/components';
import { useMemo, useState } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useReadGate } from '../../hooks/useCanCall';
import {
  bucketAxis,
  dateRangeToTimeRange,
  type DateRangePickerValue,
} from '../../routes/dashboards.helpers';
import {
  defaultMetricFor,
  dimensionId,
  ensureWindowed,
  groupDimensionNames,
  needsTableFallback,
  parseWidget,
  primaryDimensionId,
  serializeWidget,
  type MetricDimension,
  type Namespace,
} from '../../routes/metric-builder.helpers';
import { AvailableMetricsTab } from './AvailableMetricsTab';
import { GraphedMetricsTab } from './GraphedMetricsTab';
import { JsonTab } from './JsonTab';
import { MetricPreview } from './MetricPreview';
import { WidgetControls } from './WidgetControls';
import type {
  EvaluateWidgetOutput,
  Metric,
  Widget,
  WidgetView,
} from ':mat/backend';

// Controlled editor: the parent owns the widget model so it can read the result
// (e.g. a modal that saves it onto a dashboard).
export function MetricBuilder({
  widget,
  onWidgetChange,
}: {
  widget: Widget;
  onWidgetChange: (widget: Widget) => void;
}) {
  const { t } = useTranslation('metrics');
  const api = useBackend();
  // `platform:metric.view` is in the Users floor role but that role is editable, so
  // this read can still be refused — in which case the builder offers no dimensions
  // rather than issuing a request that is denied and logged.
  //
  // `useReadGate`, not `useCanCall`: the dimension list *is* the builder's content, so
  // gating it on `canCall` alone would leave the builder permanently empty for an
  // entitled user whenever the policy table failed to load, which it never retries.
  const gate = useReadGate();
  const { data } = useQuery({
    ...api.resources.listDimensions.queryOptions(),
    enabled: gate.shouldRead('resources.listDimensions'),
  });
  const dimensions = useMemo<MetricDimension[]>(
    () => data?.dimensions ?? [],
    [data],
  );

  const namespaces = useMemo<Namespace[]>(
    () => [...new Set(dimensions.map((dimension) => dimension.namespace))],
    [dimensions],
  );

  const [jsonDraft, setJsonDraft] = useState(() => serializeWidget(widget));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [namespace, setNamespace] = useState<Namespace | null>(null);
  const activeNamespace = namespace ?? namespaces[0];
  const [range, setRange] = useState<DateRangePickerProps.Value | null>(null);

  // A visual edit is the source of truth: commit the widget and re-mirror the
  // JSON draft from it (the JSON tab reflects visual changes). A timeSeries can't
  // plot a multi-dimensional breakdown, so selecting one flips the view to table.
  const commit = (edited: Widget) => {
    const next = needsTableFallback(edited)
      ? { ...edited, view: 'table' as const }
      : edited;
    onWidgetChange(next);
    setJsonDraft(serializeWidget(next));
    setJsonError(null);
  };

  // A JSON edit parses into the model; on failure the model is left as-is and the
  // draft keeps the user's text so they can fix it.
  const onJson = (text: string) => {
    setJsonDraft(text);
    const result = parseWidget(text);
    if (result.ok) {
      onWidgetChange(result.widget);
      setJsonError(null);
    } else {
      setJsonError(result.error);
    }
  };

  const onView = (view: WidgetView) =>
    commit(ensureWindowed({ ...widget, view }));

  const onRange = (value: DateRangePickerProps.Value | null) => {
    setRange(value);
    const timeRange = dateRangeToTimeRange(
      value as DateRangePickerValue | null,
    );
    commit(ensureWindowed({ ...widget, timeRange: timeRange ?? undefined }));
  };

  const onMetric = (index: number, metric: Metric) =>
    commit({
      ...widget,
      metrics: widget.metrics.map((existing, at) =>
        at === index ? metric : existing,
      ),
    });

  const onRemove = (index: number) =>
    commit({
      ...widget,
      metrics: widget.metrics.filter((_, at) => at !== index),
    });

  const inNamespace = dimensions.filter(
    (dimension) => dimension.namespace === activeNamespace,
  );
  const selectedIds = new Set(
    widget.metrics.map(primaryDimensionId).filter(Boolean) as string[],
  );
  const selectedInNamespace = inNamespace.filter((dimension) =>
    selectedIds.has(dimensionId(dimension)),
  );

  // Add/remove this namespace's metrics to match the checked rows, keeping any
  // metric whose primary dimension is still selected.
  const onToggle = (rows: MetricDimension[]) => {
    const checked = new Set(rows.map(dimensionId));
    const kept = widget.metrics.filter((metric) => {
      const id = primaryDimensionId(metric);
      const inThisNamespace = inNamespace.some(
        (dimension) => dimensionId(dimension) === id,
      );
      return !inThisNamespace || (id != null && checked.has(id));
    });
    const existing = new Set(
      kept.map(primaryDimensionId).filter(Boolean) as string[],
    );
    const added = rows
      .filter((dimension) => !existing.has(dimensionId(dimension)))
      .map((dimension) => defaultMetricFor(dimension, widget));
    commit({ ...widget, metrics: [...kept, ...added] });
  };

  // The preview only depends on the data-affecting fields; excluding the
  // presentational `title` keeps the query key stable so typing a title doesn't
  // refetch.
  const queryWidget = useMemo(
    () => ({
      view: widget.view,
      scope: widget.scope,
      timeRange: widget.timeRange,
      metrics: widget.metrics,
    }),
    [widget.view, widget.scope, widget.timeRange, widget.metrics],
  );

  const preview = useQuery({
    ...api.resources.getMetricData.queryOptions({
      widget: queryWidget as never,
    }),
    enabled: widget.metrics.length > 0,
    retry: false,
  });

  // Full window axis so a timeSeries chart spans the requested range rather than
  // shrinking to where data exists.
  const xDomain = useMemo(
    () =>
      widget.view === 'timeSeries' && widget.timeRange
        ? bucketAxis(widget.timeRange)
        : undefined,
    [widget.view, widget.timeRange],
  );

  return (
    <SpaceBetween size="m">
      <MetricPreview
        view={widget.view}
        hasMetrics={widget.metrics.length > 0}
        xDomain={xDomain}
        dimensionNames={groupDimensionNames(widget)}
        query={preview as UseQueryResult<EvaluateWidgetOutput>}
      />
      <WidgetControls
        widget={widget}
        range={range}
        onPatch={(patch) => commit({ ...widget, ...patch })}
        onView={onView}
        onRange={onRange}
      />
      <Container>
        <Tabs
          tabs={[
            {
              id: 'available',
              label: t('tabs.available'),
              content: activeNamespace ? (
                <AvailableMetricsTab
                  namespace={activeNamespace}
                  namespaces={namespaces}
                  dimensions={inNamespace}
                  selected={selectedInNamespace}
                  onNamespace={setNamespace}
                  onToggle={onToggle}
                />
              ) : (
                <Box textAlign="center" padding="l">
                  <Spinner />
                </Box>
              ),
            },
            {
              id: 'graphed',
              label: t('tabs.graphed', { count: widget.metrics.length }),
              content: (
                <GraphedMetricsTab
                  widget={widget}
                  dimensions={dimensions}
                  onMetric={onMetric}
                  onRemove={onRemove}
                />
              ),
            },
            {
              id: 'json',
              label: t('tabs.json'),
              content: (
                <JsonTab
                  draft={jsonDraft}
                  error={jsonError}
                  onChange={onJson}
                />
              ),
            },
          ]}
        />
      </Container>
    </SpaceBetween>
  );
}
