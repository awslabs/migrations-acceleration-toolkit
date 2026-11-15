/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Box from '@cloudscape-design/components/box';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import type { ISourceHostSummary } from '@mat/engine-database-api';

/**
 * Per Source host, the dumps the wave's next A1 writes to its DATA_PUMP_DIR
 * and the ones already there (02 §5.5 の 2), so the operator can make room
 * before the Export starts rather than after it stalls. Shown at UA1 / UB1.
 */
export const SourceHostsTable: React.FC<{ hosts: ISourceHostSummary[] }> = ({
  hosts,
}) => {
  const { t, i18n } = useTranslation('engine-database');
  const gb = (value: number) =>
    `${value.toLocaleString(i18n.language, { maximumFractionDigits: 1 })} GB`;
  const names = (ids: string[]) => ids.join(', ');

  return (
    <Table
      variant="embedded"
      wrapLines
      items={hosts}
      trackBy={(host) => host.host ?? host.exportDatabases.join(',')}
      header={
        <Header
          variant="h3"
          description={t('executionTask.sourceHosts.description')}
        >
          {t('executionTask.sourceHosts.header')}
        </Header>
      }
      columnDefinitions={[
        {
          id: 'host',
          header: t('executionTask.sourceHosts.column.host'),
          isRowHeader: true,
          cell: (host) =>
            host.host ?? (
              <Box color="text-status-inactive">
                {t('executionTask.sourceHosts.hostUnknown')}
              </Box>
            ),
        },
        {
          id: 'export',
          header: t('executionTask.sourceHosts.column.export'),
          cell: (host) => (
            <SpaceBetween size="xxs">
              <Box>{gb(host.exportGb)}</Box>
              <Box variant="small">{names(host.exportDatabases)}</Box>
            </SpaceBetween>
          ),
        },
        {
          id: 'leftover',
          header: t('executionTask.sourceHosts.column.leftover'),
          cell: (host) =>
            host.leftoverDatabases.length === 0 ? (
              '-'
            ) : (
              <SpaceBetween size="xxs">
                <Box>{gb(host.leftoverGb)}</Box>
                <Box variant="small">{names(host.leftoverDatabases)}</Box>
              </SpaceBetween>
            ),
        },
        {
          id: 'total',
          header: t('executionTask.sourceHosts.column.total'),
          cell: (host) => (
            <Box fontWeight="bold">{gb(host.exportGb + host.leftoverGb)}</Box>
          ),
        },
        {
          id: 'notes',
          header: t('executionTask.sourceHosts.column.notes'),
          minWidth: 220,
          cell: (host) =>
            host.sizeUnknown.length === 0 && host.otherWaveCdc.length === 0 ? (
              '-'
            ) : (
              <SpaceBetween size="xxs">
                {host.otherWaveCdc.length > 0 && (
                  <StatusIndicator type="warning">
                    {t('executionTask.sourceHosts.otherWaveCdc', {
                      dbs: names(host.otherWaveCdc.map((c) => c.dbIdentifier)),
                    })}
                  </StatusIndicator>
                )}
                {host.sizeUnknown.length > 0 && (
                  <Box variant="small" color="text-body-secondary">
                    {t('executionTask.sourceHosts.sizeUnknown', {
                      dbs: names(host.sizeUnknown),
                    })}
                  </Box>
                )}
              </SpaceBetween>
            ),
        },
      ]}
    />
  );
};
