/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { PropertyFilter } from '@cloudscape-design/components';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useBackend } from '../../hooks/useBackend';
import {
  dimensionId,
  filterToTokens,
  tokensToFilter,
  type FilterMap,
  type FilterToken,
  type MetricDimension,
} from '../../routes/metric-builder.helpers';
import { dimensionLabel } from './shared';

// `=`-only properties + `hideOperations` keep the built query equality-and-only,
// matching the backend Filter (no operators, no OR). Values for the dimension
// being edited are fetched lazily and offered as suggestions.
export function FilterEditor({
  filter,
  dimensions,
  onChange,
}: {
  filter?: FilterMap;
  dimensions: MetricDimension[];
  onChange: (filter: FilterMap | undefined) => void;
}) {
  const api = useBackend();
  const [activeKey, setActiveKey] = useState('');
  const { data } = useQuery({
    ...api.resources.listDimensionValues.queryOptions({ dimension: activeKey }),
    enabled: activeKey !== '',
  });

  return (
    <PropertyFilter
      query={{ operation: 'and', tokens: filterToTokens(filter) }}
      onChange={({ detail }) => {
        const next = tokensToFilter(detail.tokens as FilterToken[]);
        onChange(Object.keys(next).length ? next : undefined);
      }}
      onLoadItems={({ detail }) =>
        setActiveKey(detail.filteringProperty?.key ?? '')
      }
      filteringProperties={dimensions.map((dimension) => ({
        key: dimensionId(dimension),
        propertyLabel: `${dimension.namespace}: ${dimensionLabel(dimension)}`,
        groupValuesLabel: `${dimension.key} values`,
        operators: ['='],
      }))}
      filteringOptions={(data?.values ?? []).map((value) => ({
        propertyKey: activeKey,
        value,
      }))}
      hideOperations
      expandToViewport
    />
  );
}
