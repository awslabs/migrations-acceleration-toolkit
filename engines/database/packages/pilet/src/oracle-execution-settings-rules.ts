/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IConfigureExecutionSettingsRow as SettingsRow } from '@mat/engine-database-api';
import { ORACLE_DATA_PUMP_AND_DMS } from '@mat/engine-database-api/dist/assessment-workflows/types.js';
import type { IExecutionSettingsRules } from './execution-settings-rules';
import { hybridLockReasons } from './oracle-hybrid-lock-reasons';
import { cdcReadinessColumns } from './oracle-settings-columns';

function usesDmsCdc(row: SettingsRow): boolean {
  return row.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS;
}

export const ORACLE_EXECUTION_SETTINGS_RULES: IExecutionSettingsRules = {
  sourceEngine: 'oracle',
  pathLabelKey: (row) =>
    usesDmsCdc(row)
      ? 'configureExecutionSettings.path.oracleDataPumpAndDmsCdc'
      : 'configureExecutionSettings.path.oracleDataPump',
  hybridLockReasons,
  strategyColumns: cdcReadinessColumns,
  strategySettingsToSave: ({ cdcReadiness }) => ({ cdcReadiness }),
  // The workflow takes one branch per wave after Deploy infrastructure.
  mixedModesNote: 'configureExecutionSettings.mixedExecutionModes',
  // Allowed, but the DataPump only databases wait at the comparison for the
  // DataPump + DMS ones to cut over, their Sources stopped all the while.
  waveWarnings: (rows) =>
    rows.some(usesDmsCdc) && !rows.every(usesDmsCdc)
      ? ['configureExecutionSettings.mixedPaths']
      : [],
  continueNote: {
    key: 'configureExecutionSettings.rerun.pathAContinue',
    appliesTo: (row) => !usesDmsCdc(row) && !!row.previous?.lastStep,
  },
  leftBehindWording: {
    excludeTargetLoaded: 'executionTask.databases.exclude.targetLoaded',
    excludeSyncRunning: 'executionTask.databases.exclude.cdcRunning',
    moveSyncRunning: 'configureExecutionSettings.wave.cdcRunning',
    rerunTargetLoaded: 'configureExecutionSettings.rerun.targetLoaded',
    rerunSyncRunning: 'configureExecutionSettings.rerun.cdcRunning',
  },
};
