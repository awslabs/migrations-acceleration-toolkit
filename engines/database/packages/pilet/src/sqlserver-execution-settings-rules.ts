/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '@mat/engine-database-api/dist/assessment-workflows/types.js';
import type { IExecutionSettingsRules } from './execution-settings-rules';
import {
  isBackupFolderInvalid,
  nativeBackupColumns,
} from './sqlserver-settings-columns';

export const SQLSERVER_EXECUTION_SETTINGS_RULES: IExecutionSettingsRules = {
  sourceEngine: 'sqlserver',
  pathLabelKey: (row) =>
    row.recMigrationStrategy === SQLSERVER_NATIVE_BACKUP_RESTORE
      ? 'configureExecutionSettings.path.sqlServerNativeBackupRestore'
      : 'configureExecutionSettings.path.sqlServerManual',
  // A locked server is one migrated by another strategy than native backup
  // and restore.
  hybridLockReasons: () => [{ key: 'sqlServerManual' }],
  // The native backups' commands name its bucket.
  needsTargetAccountWhenManual: (row) => row.nativeBackup !== undefined,
  hasInvalidSettings: isBackupFolderInvalid,
  strategyColumns: nativeBackupColumns,
  strategySettingsToSave: ({ nativeBackup }) => ({
    nativeBackup: nativeBackup && {
      ...nativeBackup,
      sourceBackupFolder: nativeBackup.sourceBackupFolder?.trim() || undefined,
    },
  }),
  missingSettingsNote: {
    key: 'configureExecutionSettings.sourceBackupFolderRequired',
    appliesTo: ({ nativeBackup }) =>
      nativeBackup?.backupTo === 'source-disk' &&
      !nativeBackup.sourceBackupFolder?.trim(),
  },
  leftBehindWording: {
    excludeTargetLoaded:
      'executionTask.databases.exclude.sqlServerTargetLoaded',
    excludeSyncRunning: 'executionTask.databases.exclude.sqlServerJobRunning',
    moveSyncRunning: 'configureExecutionSettings.wave.sqlServerJobRunning',
    rerunTargetLoaded: 'configureExecutionSettings.rerun.sqlServerTargetLoaded',
    rerunSyncRunning: 'configureExecutionSettings.rerun.sqlServerJobRunning',
  },
};
