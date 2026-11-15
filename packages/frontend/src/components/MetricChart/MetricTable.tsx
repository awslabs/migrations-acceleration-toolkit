/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Table } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import { MetricEmpty } from './index';
import type { RouterOutputs } from '../../types/api';

type MetricSeries =
  RouterOutputs['resources']['getMetricData']['series'][number];

interface Row {
  keys: string[];
  series: string;
  value: number;
}

export function MetricTable({
  series,
  dimensionNames,
}: {
  series: MetricSeries[];
  dimensionNames: string[];
}) {
  const { t } = useTranslation('metrics');
  const rows: Row[] = series.flatMap((line) =>
    line.data.map((datum) => ({
      keys: datum.keys,
      series: line.label,
      value: datum.value,
    })),
  );

  const dimensionColumns = dimensionNames.map((name, index) => ({
    id: `dim${index}`,
    header: name,
    cell: (row: Row) => row.keys[index] ?? '—',
  }));

  const seriesColumn =
    series.length > 1
      ? [
          {
            id: 'series',
            header: t('table.metric'),
            cell: (row: Row) => row.series,
          },
        ]
      : [];

  return (
    <Table<Row>
      variant="embedded"
      items={rows}
      columnDefinitions={[
        ...seriesColumn,
        ...dimensionColumns,
        {
          id: 'value',
          header: t('table.value'),
          cell: (row: Row) => row.value,
        },
      ]}
      empty={<MetricEmpty />}
    />
  );
}
