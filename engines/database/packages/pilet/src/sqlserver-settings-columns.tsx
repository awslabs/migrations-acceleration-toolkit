/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import Box from '@cloudscape-design/components/box';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import type { TableProps } from '@cloudscape-design/components/table';
import type { IConfigureExecutionSettingsRow as SettingsRow } from '@mat/engine-database-api';
import {
  MAX_LOG_BACKUP_INTERVAL_MINUTES,
  SOURCE_BACKUP_FOLDER_RE,
} from '@mat/engine-database-api/dist/schema/execution-settings.js';
import { HeaderWithTooltip } from './InventoryTable';
import type { IStrategyColumnsProps } from './execution-settings-rules';

type NativeBackup = NonNullable<SettingsRow['nativeBackup']>;

export function isBackupFolderInvalid({ nativeBackup }: SettingsRow): boolean {
  const folder = nativeBackup?.sourceBackupFolder?.trim();
  return (
    nativeBackup?.backupTo !== 's3' &&
    !!folder &&
    !SOURCE_BACKUP_FOLDER_RE.test(folder)
  );
}

/** Native backup and restore's settings: where and how often the source backs up. */
export function nativeBackupColumns({
  rows,
  t,
  isCompleted,
  updateRow,
}: IStrategyColumnsProps): TableProps.ColumnDefinition<SettingsRow>[] {
  if (!rows.some((row) => row.nativeBackup)) return [];
  const update = (row: SettingsRow, patch: Partial<NativeBackup>) => {
    if (row.nativeBackup) {
      updateRow(row.dbIdentifier, {
        nativeBackup: { ...row.nativeBackup, ...patch },
      });
    }
  };
  const notUsed = (
    <Box color="text-body-secondary">
      {t('configureExecutionSettings.notUsed')}
    </Box>
  );
  return [
    {
      id: 'backupTo',
      header: (
        <HeaderWithTooltip
          label={t('configureExecutionSettings.columns.backupTo')}
          description={t('configureExecutionSettings.help.backupTo')}
        />
      ),
      minWidth: 220,
      cell: (row) => {
        if (!row.nativeBackup) return notUsed;
        const options = [
          {
            value: 'source-disk',
            label: t('configureExecutionSettings.backupTo.sourceDisk'),
          },
          {
            value: 's3',
            label: t('configureExecutionSettings.backupTo.s3'),
            disabled: !row.canBackUpToS3,
          },
        ];
        return (
          <SpaceBetween size="xxs">
            <Select
              selectedOption={
                options.find(
                  ({ value }) => value === row.nativeBackup?.backupTo,
                ) ?? null
              }
              options={options}
              disabled={isCompleted}
              ariaLabel={`${t('configureExecutionSettings.columns.backupTo')} ${row.dbIdentifier}`}
              onChange={({ detail }) =>
                update(row, {
                  backupTo:
                    detail.selectedOption.value === 's3' ? 's3' : 'source-disk',
                })
              }
            />
            {row.nativeBackup.backupTo === 's3' && (
              <StatusIndicator type="warning">
                {t('configureExecutionSettings.s3LinuxRestartWarning')}
              </StatusIndicator>
            )}
          </SpaceBetween>
        );
      },
    },
    {
      id: 'sourceBackupFolder',
      header: (
        <HeaderWithTooltip
          label={t('configureExecutionSettings.columns.sourceBackupFolder')}
          description={t('configureExecutionSettings.help.sourceBackupFolder')}
        />
      ),
      minWidth: 200,
      cell: (row) =>
        row.nativeBackup?.backupTo === 's3' ? (
          <Box color="text-body-secondary">
            {t('configureExecutionSettings.notUsedWithS3')}
          </Box>
        ) : row.nativeBackup ? (
          <FormField
            errorText={
              isBackupFolderInvalid(row)
                ? t('configureExecutionSettings.sourceBackupFolderInvalid')
                : undefined
            }
          >
            <Input
              type="text"
              value={row.nativeBackup.sourceBackupFolder ?? ''}
              placeholder="D:\Backups"
              disabled={isCompleted}
              invalid={isBackupFolderInvalid(row)}
              ariaLabel={`${t('configureExecutionSettings.columns.sourceBackupFolder')} ${row.dbIdentifier}`}
              onChange={({ detail }) =>
                update(row, { sourceBackupFolder: detail.value })
              }
            />
          </FormField>
        ) : (
          notUsed
        ),
    },
    {
      id: 'logBackupIntervalMinutes',
      header: (
        <HeaderWithTooltip
          label={t('configureExecutionSettings.columns.logBackupInterval')}
          description={t('configureExecutionSettings.help.logBackupInterval')}
        />
      ),
      minWidth: 180,
      cell: (row) =>
        row.nativeBackup ? (
          <Input
            type="number"
            value={String(row.nativeBackup.logBackupIntervalMinutes)}
            disabled={isCompleted}
            ariaLabel={`${t('configureExecutionSettings.columns.logBackupInterval')} ${row.dbIdentifier}`}
            onChange={({ detail }) =>
              update(row, {
                logBackupIntervalMinutes: Math.min(
                  MAX_LOG_BACKUP_INTERVAL_MINUTES,
                  Math.max(1, Math.round(Number(detail.value)) || 1),
                ),
              })
            }
          />
        ) : (
          notUsed
        ),
    },
  ];
}
