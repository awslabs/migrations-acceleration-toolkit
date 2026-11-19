/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/** The SQL Server execution workflow's task ids. */
export const SQLSERVER_STEPS = {
  connectToTarget: 'sql-server-connect-to-target',
  setUpServers: 'sql-server-set-up-servers',
  checkServers: 'sql-server-check-servers',
  fullBackup: 'sql-server-full-backup',
  manualFullBackup: 'sql-server-manual-full-backup',
  restore: 'sql-server-restore',
  restoreLogs: 'sql-server-restore-logs',
  readyToCutOver: 'sql-server-ready-to-cut-over',
  retryStep: 'sql-server-retry-step',
  migrateToCutover: 'sql-server-migrate-to-cutover',
  prepareRds: 'sql-server-prepare-rds',
  stopApplications: 'sql-server-stop-applications',
  finalLogBackup: 'sql-server-final-log-backup',
  manualFinalLogBackup: 'sql-server-manual-final-log-backup',
  finishRestore: 'sql-server-finish-restore',
  finishMigration: 'sql-server-finish-migration',
  switchApplications: 'sql-server-switch-applications',
  cleanUp: 'sql-server-clean-up',
} as const;
