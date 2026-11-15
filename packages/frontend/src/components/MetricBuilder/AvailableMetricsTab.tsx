/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  SegmentedControl,
  SpaceBetween,
  Table,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

import {
  dimensionId,
  type MetricDimension,
  type Namespace,
} from '../../routes/metric-builder.helpers';

export function AvailableMetricsTab({
  namespace,
  namespaces,
  dimensions,
  selected,
  onNamespace,
  onToggle,
}: {
  namespace: Namespace;
  namespaces: Namespace[];
  dimensions: MetricDimension[];
  selected: MetricDimension[];
  onNamespace: (namespace: Namespace) => void;
  onToggle: (rows: MetricDimension[]) => void;
}) {
  const { t } = useTranslation('metrics');
  return (
    <SpaceBetween size="s">
      <SegmentedControl
        selectedId={namespace}
        onChange={({ detail }) => onNamespace(detail.selectedId as Namespace)}
        options={namespaces.map((name) => ({ id: name, text: name }))}
        label={t('available.namespaceLabel')}
      />
      <Table<MetricDimension>
        variant="embedded"
        selectionType="multi"
        items={dimensions}
        trackBy={dimensionId}
        selectedItems={selected}
        onSelectionChange={({ detail }) => onToggle(detail.selectedItems)}
        columnDefinitions={[
          {
            id: 'key',
            header: t('available.dimension'),
            cell: (dimension) => dimension.key,
          },
          {
            id: 'unit',
            header: t('available.unit'),
            cell: (dimension) => dimension.unit ?? '—',
          },
          {
            id: 'numeric',
            header: t('available.numeric'),
            cell: (dimension) =>
              dimension.numeric ? t('available.yes') : t('available.no'),
          },
        ]}
        empty={<Box textAlign="center">{t('available.empty')}</Box>}
      />
    </SpaceBetween>
  );
}
