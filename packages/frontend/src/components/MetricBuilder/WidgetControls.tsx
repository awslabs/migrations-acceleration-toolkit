/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  ColumnLayout,
  DateRangePicker,
  DateRangePickerProps,
  FormField,
  Input,
  Select,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

import { RELATIVE_UNITS, isValidRange } from '../../routes/dashboards.helpers';
import {
  DEFAULT_TIME_RANGE,
  isWindowed,
} from '../../routes/metric-builder.helpers';
import { option } from './shared';
import type { Bucket, Widget, WidgetView } from ':mat/backend';

const VIEWS = ['bar', 'pie', 'timeSeries', 'table'] as const;
const BUCKETS = ['auto', 'hour', 'day', 'month'] as const;

// Presets from hour (the backend's finest bucket) up. Sub-hour spans aren't
// offered because auto-bucketing has no minute grain — they'd collapse to a
// single hourly point. Weeks/months use `day` since the duration grammar only
// supports D and T(H/M/S).
const RELATIVE_OPTIONS: DateRangePickerProps.RelativeOption[] = [
  { key: 'prev-1-hour', amount: 1, unit: 'hour', type: 'relative' },
  { key: 'prev-6-hours', amount: 6, unit: 'hour', type: 'relative' },
  { key: 'prev-12-hours', amount: 12, unit: 'hour', type: 'relative' },
  { key: 'prev-1-day', amount: 1, unit: 'day', type: 'relative' },
  { key: 'prev-3-days', amount: 3, unit: 'day', type: 'relative' },
  { key: 'prev-7-days', amount: 7, unit: 'day', type: 'relative' },
];

export function WidgetControls({
  widget,
  range,
  onPatch,
  onView,
  onRange,
}: {
  widget: Widget;
  range: DateRangePickerProps.Value | null;
  onPatch: (patch: Partial<Widget>) => void;
  onView: (view: WidgetView) => void;
  onRange: (value: DateRangePickerProps.Value | null) => void;
}) {
  const { t } = useTranslation('metrics');
  const windowed = isWindowed(widget);
  const bucket = widget.timeRange?.bucket ?? 'auto';
  return (
    <ColumnLayout columns={4}>
      <FormField label={t('controls.title')}>
        <Input
          value={widget.title ?? ''}
          onChange={({ detail }) =>
            onPatch({ title: detail.value || undefined })
          }
          placeholder={t('controls.titlePlaceholder')}
        />
      </FormField>
      <FormField label={t('controls.scope')}>
        <Input
          value={widget.scope}
          onChange={({ detail }) => onPatch({ scope: detail.value })}
          placeholder={t('controls.scopePlaceholder')}
        />
      </FormField>
      <FormField label={t('controls.view')}>
        <Select
          selectedOption={option(widget.view)}
          onChange={({ detail }) =>
            onView(detail.selectedOption.value as WidgetView)
          }
          options={VIEWS.map(option)}
        />
      </FormField>
      <FormField label={t('controls.timeRange')}>
        <DateRangePicker
          value={range}
          onChange={({ detail }) => onRange(detail.value)}
          relativeOptions={RELATIVE_OPTIONS}
          customRelativeRangeUnits={RELATIVE_UNITS}
          isValidRange={isValidRange}
          placeholder={t('controls.timeRangePlaceholder')}
          rangeSelectorMode="default"
        />
      </FormField>
      {windowed && (
        <FormField label={t('controls.bucket')}>
          <Select
            selectedOption={option(bucket)}
            onChange={({ detail }) => {
              const value = detail.selectedOption.value as Bucket | 'auto';
              onPatch({
                timeRange: {
                  from: widget.timeRange?.from ?? DEFAULT_TIME_RANGE.from,
                  to: widget.timeRange?.to,
                  bucket: value === 'auto' ? undefined : value,
                },
              });
            }}
            options={BUCKETS.map(option)}
          />
        </FormField>
      )}
    </ColumnLayout>
  );
}
