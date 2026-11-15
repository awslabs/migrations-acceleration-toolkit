/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Alert, Box, SpaceBetween } from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';

/**
 * Renders nothing while the registry is healthy. When it could not be opened or
 * migrated, says so — otherwise resource tables and dashboards render empty with
 * no indication that anything is wrong.
 */
export function RegistryStatusAlert() {
  const api = useBackend();
  const { t } = useTranslation('resources');
  const { data } = useQuery(api.resources.getRegistryStatus.queryOptions());

  if (!data || data.available) return null;

  return (
    <Alert type="error" header={t('registryUnavailable.heading')}>
      <SpaceBetween size="s">
        <Box variant="p">{t('registryUnavailable.description')}</Box>
        {data.detail && <Box variant="code">{data.detail}</Box>}
        {data.databasePath && (
          <Box variant="p">
            {t('registryUnavailable.recovery', { path: data.databasePath })}
          </Box>
        )}
      </SpaceBetween>
    </Alert>
  );
}
