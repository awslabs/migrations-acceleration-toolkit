/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import Box from '@cloudscape-design/components/box';
import Input from '@cloudscape-design/components/input';
import type { TableProps } from '@cloudscape-design/components/table';
import type { IConfigureExecutionSettingsRow as SettingsRow } from '@mat/engine-database-api';
import { HeaderWithTooltip } from './InventoryTable';
import type { IStrategyColumnsProps } from './execution-settings-rules';

type CdcReadiness = NonNullable<SettingsRow['cdcReadiness']>;

/** DataPump + DMS CDC's readiness thresholds. */
export function cdcReadinessColumns({
  rows,
  t,
  isCompleted,
  updateRow,
}: IStrategyColumnsProps): TableProps.ColumnDefinition<SettingsRow>[] {
  if (!rows.some((row) => row.cdcReadiness)) return [];
  const update = (row: SettingsRow, patch: Partial<CdcReadiness>) => {
    if (row.cdcReadiness) {
      updateRow(row.dbIdentifier, {
        cdcReadiness: { ...row.cdcReadiness, ...patch },
      });
    }
  };
  const notUsed = (
    <Box color="text-body-secondary">
      {t('configureExecutionSettings.notUsedWithoutCdc')}
    </Box>
  );
  return [
    {
      id: 'cdcLagSecondsMax',
      header: (
        <HeaderWithTooltip
          label={t('configureExecutionSettings.columns.cdcLagMax')}
          description={t('configureExecutionSettings.help.cdcLagMax')}
        />
      ),
      minWidth: 140,
      cell: (row) =>
        row.cdcReadiness ? (
          <Input
            type="number"
            value={String(row.cdcReadiness.lagSecondsMax)}
            disabled={isCompleted || row.executionMode !== 'hybrid'}
            ariaLabel={`${t('configureExecutionSettings.columns.cdcLagMax')} ${row.dbIdentifier}`}
            onChange={({ detail }) =>
              update(row, {
                lagSecondsMax: Math.max(0, Number(detail.value) || 0),
              })
            }
          />
        ) : (
          notUsed
        ),
    },
    {
      id: 'cdcLagSustainedMinutes',
      header: (
        <HeaderWithTooltip
          label={t('configureExecutionSettings.columns.cdcLagSustained')}
          description={t('configureExecutionSettings.help.cdcLagSustained')}
        />
      ),
      minWidth: 140,
      cell: (row) =>
        row.cdcReadiness ? (
          <Input
            type="number"
            value={String(row.cdcReadiness.lagSustainedMinutes)}
            disabled={isCompleted || row.executionMode !== 'hybrid'}
            ariaLabel={`${t('configureExecutionSettings.columns.cdcLagSustained')} ${row.dbIdentifier}`}
            onChange={({ detail }) =>
              update(row, {
                lagSustainedMinutes: Math.max(0, Number(detail.value) || 0),
              })
            }
          />
        ) : (
          notUsed
        ),
    },
  ];
}
