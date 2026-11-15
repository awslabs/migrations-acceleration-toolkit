/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';

/**
 * What an inventory upload changed or left out, row by row. The upload
 * succeeds with the rest either way, so without this a left-out row just goes
 * missing from the table and a renamed one shows up under a name nobody wrote.
 */
const UploadResultAlerts: React.FC<{
  /** Rows left out, each with why. */
  warnings?: string[] | null;
  /** Rows whose Database Identifier had its slash replaced. */
  renamed?: string[] | null;
}> = ({ warnings, renamed }) => {
  const { t } = useTranslation('engine-database');
  if (!warnings?.length && !renamed?.length) return null;
  return (
    <SpaceBetween size="s">
      {!!warnings?.length && (
        <Alert
          type="warning"
          header={t('common.skippedRows.header', { count: warnings.length })}
        >
          <Box variant="p">{t('common.skippedRows.body')}</Box>
          <ul>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </Alert>
      )}
      {!!renamed?.length && (
        <Alert
          type="info"
          header={t('common.renamedRows.header', { count: renamed.length })}
        >
          <Box variant="p">{t('common.renamedRows.body')}</Box>
          <ul>
            {renamed.map((entry) => (
              <li key={entry}>{entry}</li>
            ))}
          </ul>
        </Alert>
      )}
    </SpaceBetween>
  );
};

export default UploadResultAlerts;
