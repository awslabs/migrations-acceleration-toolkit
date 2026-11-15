/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { SelectProps } from '@cloudscape-design/components';
import type { MetricDimension } from '../../routes/metric-builder.helpers';

export function option(value: string): SelectProps.Option {
  return { value, label: value };
}

export function dimensionLabel(dimension: MetricDimension): string {
  return dimension.unit
    ? `${dimension.key} (${dimension.unit})`
    : dimension.key;
}
