/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Container,
  Header,
  Spinner,
} from '@cloudscape-design/components';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { MetricChart } from '../MetricChart';
import { MetricTable } from '../MetricChart/MetricTable';
import type { EvaluateWidgetOutput, WidgetView } from ':mat/backend';

export function MetricPreview({
  view,
  hasMetrics,
  xDomain,
  dimensionNames,
  query,
}: {
  view: WidgetView;
  hasMetrics: boolean;
  xDomain?: string[];
  dimensionNames: string[];
  query: UseQueryResult<EvaluateWidgetOutput>;
}) {
  const { t } = useTranslation('metrics');
  const series = query.data?.series ?? [];
  return (
    <Container header={<Header variant="h3">{t('preview.title')}</Header>}>
      {!hasMetrics ? (
        <Box textAlign="center" color="text-status-inactive" padding="l">
          {t('preview.noMetrics')}
        </Box>
      ) : query.isError ? (
        <Alert type="error">
          {query.error instanceof Error
            ? query.error.message
            : t('preview.evaluateError')}
        </Alert>
      ) : query.isFetching ? (
        <Box textAlign="center" padding="l">
          <Spinner />
        </Box>
      ) : view === 'table' ? (
        <MetricTable series={series} dimensionNames={dimensionNames} />
      ) : (
        <MetricChart view={view} series={series} xDomain={xDomain} />
      )}
    </Container>
  );
}
