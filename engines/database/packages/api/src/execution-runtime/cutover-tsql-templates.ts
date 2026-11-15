/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { BACKUP_LOGIN } from './backup-setup-tsql-templates.js';
import { logBackupJobName } from './log-backup-tsql-templates.js';
import { assertSafePlan } from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  databaseIdentifier,
  databaseNameLiteral,
  safeSqlString,
} from './tsql-literals.js';

export function buildSetReadWriteSql(plan: IServerBackupPlan): string {
  return setDatabaseAccessSql(plan, 'READ_WRITE');
}

function setDatabaseAccessSql(
  plan: IServerBackupPlan,
  access: 'READ_ONLY' | 'READ_WRITE',
): string {
  assertSafePlan(plan);
  return plan.databaseNames
    .map(
      (databaseName) =>
        `ALTER DATABASE ${databaseIdentifier(databaseName)} SET ${access} WITH ROLLBACK IMMEDIATE;`,
    )
    .join('\n');
}

/** For the DBA on RDS: the restored users whose login is missing there. */
export function buildUsersWithoutLoginSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return plan.databaseNames
    .flatMap((databaseName) => [
      `USE ${databaseIdentifier(databaseName)};`,
      `SELECT DB_NAME() AS database_name, dp.name AS user_without_login FROM sys.database_principals dp LEFT JOIN sys.server_principals sp ON sp.sid = dp.sid WHERE dp.authentication_type IN (1, 3) AND dp.principal_id > 4 AND sp.sid IS NULL AND dp.name <> N'${BACKUP_LOGIN}';`,
    ])
    .join('\n');
}

/**
 * For the DBA on the source: what the applications may rely on outside the
 * databases, less MAT's log backup job where the migration has one.
 */
export function buildOutsideDatabasesSql(
  plan: IServerBackupPlan,
  { withMatLogBackupJob }: { readonly withMatLogBackupJob: boolean },
): string {
  assertSafePlan(plan);
  const notListed = [
    ...(withMatLogBackupJob
      ? [safeSqlString(logBackupJobName(plan.projectName))]
      : []),
    "N'syspolicy_purge_history'",
  ];
  return [
    `SELECT N'SQL Server Agent job' AS kind, name FROM msdb.dbo.sysjobs WHERE name NOT IN (${notListed.join(', ')})`,
    "UNION ALL SELECT N'linked server', name FROM sys.servers WHERE is_linked = 1",
    "UNION ALL SELECT N'Database Mail profile', name FROM msdb.dbo.sysmail_profile",
    'ORDER BY kind, name;',
  ].join('\n');
}

/** For the DBA to find what is still connected before the final log backups. */
export function buildOtherSessionsSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  const databaseIds = plan.databaseNames
    .map((databaseName) => `DB_ID(${databaseNameLiteral(databaseName)})`)
    .join(', ');
  return [
    'SELECT DB_NAME(database_id) AS database_name, session_id, login_name, host_name, program_name',
    'FROM sys.dm_exec_sessions',
    `WHERE is_user_process = 1 AND session_id <> @@SPID AND database_id IN (${databaseIds})`,
    'ORDER BY database_name, session_id;',
  ].join('\n');
}

export function buildReadOnlySql(plan: IServerBackupPlan): string {
  return setDatabaseAccessSql(plan, 'READ_ONLY');
}

/** Run on the source and on RDS once restored: the two should match. */
export function buildRowCountsSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    'SET NOCOUNT ON;',
    ...plan.databaseNames.map((databaseName) =>
      [
        `USE ${databaseIdentifier(databaseName)};`,
        'SELECT DB_NAME() AS database_name, SCHEMA_NAME(t.schema_id) AS schema_name, t.name AS table_name, SUM(p.rows) AS row_count',
        'FROM sys.tables t JOIN sys.partitions p ON p.object_id = t.object_id',
        'WHERE p.index_id IN (0, 1) AND t.is_ms_shipped = 0',
        'GROUP BY t.schema_id, t.name ORDER BY schema_name, table_name;',
      ].join('\n'),
    ),
  ].join('\n');
}
