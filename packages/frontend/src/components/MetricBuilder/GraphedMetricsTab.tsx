/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Button,
  Multiselect,
  Select,
  SelectProps,
  Table,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

import {
  defaultMode,
  dimensionId,
  readMetric,
  statisticsFor,
  toMetric,
  type Mode,
  type MetricDimension,
  type ParsedMetric,
  type Statistic,
} from '../../routes/metric-builder.helpers';
import { dimensionLabel, option } from './shared';
import { FilterEditor } from './FilterEditor';
import type { Metric, Widget } from ':mat/backend';

export function GraphedMetricsTab({
  widget,
  dimensions,
  onMetric,
  onRemove,
}: {
  widget: Widget;
  dimensions: MetricDimension[];
  onMetric: (index: number, metric: Metric) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation('metrics');
  const dimensionFor = ({ namespace, measure }: ParsedMetric) =>
    dimensions.find(
      (dimension) =>
        dimension.namespace === namespace && dimension.key === measure,
    );

  const groupByOptions: SelectProps.Option[] = dimensions.map((dimension) => ({
    value: dimensionId(dimension),
    label: `${dimension.namespace}: ${dimensionLabel(dimension)}`,
  }));

  const rows = widget.metrics.map((metric, index) => ({
    index,
    metric,
    parsed: readMetric(metric),
  }));

  return (
    <Table
      variant="embedded"
      items={rows}
      trackBy="index"
      columnDefinitions={[
        {
          id: 'metric',
          header: t('graphed.metric'),
          cell: ({ parsed }) =>
            parsed.measure === 'Resource'
              ? t('graphed.resources')
              : `${parsed.namespace}: ${parsed.measure}`,
        },
        {
          id: 'statistic',
          header: t('graphed.statistic'),
          cell: ({ index, parsed }) => {
            const dimension = dimensionFor(parsed);
            const numeric = parsed.measure !== 'Resource' && dimension?.numeric;
            return numeric ? (
              <Select
                expandToViewport
                selectedOption={option(parsed.statistic)}
                onChange={({ detail }) =>
                  onMetric(
                    index,
                    toMetric({
                      ...parsed,
                      statistic: detail.selectedOption.value as Statistic,
                    }),
                  )
                }
                options={(dimension ? statisticsFor(dimension) : ['Sum']).map(
                  option,
                )}
              />
            ) : (
              <Box>{t('graphed.count')}</Box>
            );
          },
        },
        {
          id: 'groupBy',
          header: t('graphed.breakDownBy'),
          cell: ({ index, parsed }) => (
            <Multiselect
              expandToViewport
              placeholder={t('graphed.noBreakdown')}
              selectedOptions={parsed.groupBy.map(
                (key) =>
                  groupByOptions.find((choice) => choice.value === key) ?? {
                    value: key,
                    label: key,
                  },
              )}
              onChange={({ detail }) =>
                onMetric(
                  index,
                  toMetric({
                    ...parsed,
                    groupBy: detail.selectedOptions
                      .map((selected) => selected.value)
                      .filter((value): value is string => Boolean(value)),
                  }),
                )
              }
              options={groupByOptions}
            />
          ),
        },
        // Mode only means something for an event-log query, which a timeRange
        // selects; hide it for a current-state (no-range) widget.
        ...(widget.timeRange
          ? [
              {
                id: 'mode',
                header: t('graphed.mode'),
                cell: ({ index, parsed }: (typeof rows)[number]) => (
                  <Select
                    expandToViewport
                    selectedOption={option(
                      parsed.mode ?? defaultMode(widget.view),
                    )}
                    onChange={({ detail }) =>
                      onMetric(
                        index,
                        toMetric({
                          ...parsed,
                          mode: detail.selectedOption.value as Mode,
                        }),
                      )
                    }
                    options={[
                      { value: 'occupancy', label: t('graphed.modeOccupancy') },
                      {
                        value: 'transitions',
                        label: t('graphed.modeTransitions'),
                      },
                    ]}
                  />
                ),
              },
            ]
          : []),
        {
          id: 'filter',
          header: t('graphed.filter'),
          cell: ({ index, parsed }) => (
            <FilterEditor
              filter={parsed.filter}
              dimensions={dimensions}
              onChange={(filter) =>
                onMetric(index, toMetric({ ...parsed, filter }))
              }
            />
          ),
        },
        {
          id: 'remove',
          header: '',
          cell: ({ index }) => (
            <Button
              variant="icon"
              iconName="remove"
              ariaLabel={t('graphed.removeMetric')}
              onClick={() => onRemove(index)}
            />
          ),
        },
      ]}
      empty={
        <Box textAlign="center" color="text-status-inactive">
          {t('graphed.empty')}
        </Box>
      }
    />
  );
}
