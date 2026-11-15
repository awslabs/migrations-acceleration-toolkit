/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';

import { useEngineDatabaseApi } from './api-client';

/** Region preselected when a record has no target region yet. */
export const DEFAULT_AWS_REGION = 'us-east-1';

export interface AwsRegionSelectProps {
  label: React.ReactNode;
  description?: string;
  value: unknown;
  onChange: (value: unknown) => void;
  /** Wraps the control to apply field-history highlighting, if any. */
  wrapInput?: (node: React.ReactNode) => React.ReactNode;
}

/**
 * Target AWS Region input rendered as a searchable dropdown backed by the
 * engine's `discovery.listTargetRegions` query (DescribeRegions). Not-enabled
 * opt-in regions stay in the list but are annotated and disabled so the user
 * sees why they cannot be selected. When the record has no region yet the
 * dropdown defaults to `us-east-1`. While the list loads — or if the query
 * fails — a plain text input is shown so the field is never blocked.
 */
const AwsRegionSelect: React.FC<AwsRegionSelectProps> = ({
  label,
  description,
  value,
  onChange,
  wrapInput = (node) => node,
}) => {
  const { t } = useTranslation('engine-database');
  const api = useEngineDatabaseApi();
  const regionsQuery = useQuery({
    ...api.discovery.listTargetRegions.queryOptions(),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });

  const currentValue = typeof value === 'string' ? value : '';

  // Default an unset region to us-east-1 so the field is never submitted empty
  // (the backend requires a region). Emitted once the value is actually unset.
  useEffect(() => {
    if (!currentValue) onChange(DEFAULT_AWS_REGION);
  }, [currentValue, onChange]);

  const options = useMemo(() => {
    const regions = regionsQuery.data?.regions ?? [];
    const opts = regions.map((r) => ({
      value: r.region,
      label: r.region,
      description: r.usable
        ? undefined
        : t('fields.targetAWSRegion.notEnabled'),
      disabled: !r.usable,
    }));
    // Preserve a current value that isn't in the returned list (e.g. a typo
    // imported from CSV) so it stays visible and editable rather than silently
    // cleared.
    if (currentValue && !regions.some((r) => r.region === currentValue)) {
      opts.unshift({
        value: currentValue,
        label: currentValue,
        description: t('fields.targetAWSRegion.unknownRegion'),
        disabled: false,
      });
    }
    return opts;
  }, [regionsQuery.data, currentValue, t]);

  // Fall back to a text input while loading or when the query failed, so the
  // field is always usable.
  if (regionsQuery.isLoading || regionsQuery.isError) {
    return (
      <FormField label={label} description={description}>
        {wrapInput(
          <Input
            value={currentValue}
            onChange={({ detail }) => onChange(detail.value)}
            placeholder={t('inventoryTable.enterField', {
              label: t('fields.targetAWSRegion.label'),
            })}
          />,
        )}
      </FormField>
    );
  }

  const selectedOption =
    options.find((o) => o.value === currentValue) ??
    (currentValue ? { value: currentValue, label: currentValue } : null);

  return (
    <FormField label={label} description={description}>
      {wrapInput(
        <Select
          selectedOption={selectedOption}
          options={options}
          filteringType="auto"
          placeholder={t('inventoryTable.selectPlaceholder')}
          onChange={({ detail }) =>
            onChange(detail.selectedOption?.value ?? undefined)
          }
        />,
      )}
    </FormField>
  );
};

export default AwsRegionSelect;
