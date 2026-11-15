/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Alert, Box, SpaceBetween } from '@cloudscape-design/components';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';

/**
 * Renders nothing while role data is readable. When the permission store cannot be
 * opened or migrated, says so — because the alternative is worse than a blank page:
 * the backend fails closed (design §7.4), so *every* gated call refuses and the
 * console would tell each user they lack access when nothing about their roles is
 * actually known.
 *
 * It sits in the app shell rather than on an administrative page, since an
 * unreadable store also empties the caller's permissions and so hides the very
 * pages that would explain it.
 */
export function PermissionStoreStatusAlert() {
  const api = useBackend();
  const { t } = useTranslation();
  const { data } = useQuery(api.permissions.getStoreStatus.queryOptions());

  if (!data || data.available) return null;

  return (
    <Alert type="error" header={t('permissionStoreUnavailable.heading')}>
      <SpaceBetween size="s">
        <Box variant="p">{t('permissionStoreUnavailable.description')}</Box>
        {data.detail && <Box variant="code">{data.detail}</Box>}
        {data.databasePath && (
          <Box variant="p">
            {t('permissionStoreUnavailable.recovery', {
              path: data.databasePath,
            })}
          </Box>
        )}
      </SpaceBetween>
    </Alert>
  );
}

export default PermissionStoreStatusAlert;
