/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  SQL_SERVER_2012,
  SQL_SERVER_2022,
} from '../schema/sqlserver-inventory.js';
import { MSDB_HISTORY_TABLES } from './backup-setup-tsql-templates.js';
import { withCommands } from './failure-markdown.js';
import {
  assertSafePlan,
  s3Endpoint,
  transferOptions,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  databaseIdentifier,
  databaseNameLiteral,
  MAJOR_VERSION_SQL,
  safeSqlString,
} from './tsql-literals.js';
import { markerRows, markerRowSql } from './marker-rows.js';
import {
  memoryOptimizedFilegroupsSql,
  openWritersSql,
  otherSessionsSql,
} from './log-backup-tsql-templates.js';

const PREFLIGHT_SERVER_MARKER = 'MAT_PREFLIGHT_SERVER:';
const PREFLIGHT_DATABASE_MARKER = 'MAT_PREFLIGHT_DATABASE:';
const PREFLIGHT_VOLUME_MARKER = 'MAT_PREFLIGHT_VOLUME:';
const PREFLIGHT_AGENT_MARKER = 'MAT_PREFLIGHT_AGENT:';
const PREFLIGHT_LOG_BACKUPS_MARKER = 'MAT_PREFLIGHT_LOG_BACKUPS:';
const PREFLIGHT_OPEN_WRITERS_MARKER = 'MAT_PREFLIGHT_OPEN_WRITERS:';
const CAN_READ_BACKUP_HISTORY_SQL = MSDB_HISTORY_TABLES.map(
  (table) =>
    `HAS_PERMS_BY_NAME(N'msdb.dbo.${table}', N'OBJECT', N'SELECT') = 1`,
).join(' AND ');
/** The regular log backups of the last day, which show how fast the logs grow. */
const LAST_DAY_LOG_BACKUPS_SQL =
  "b.type = 'L' AND b.is_copy_only = 0 AND b.backup_finish_date >= DATEADD(day, -1, GETDATE())";
const LOG_BACKUP_BYTES_SQL =
  'SUM(ISNULL(b.compressed_backup_size, b.backup_size))';

/**
 * The other sessions with a transaction open that wrote to a database, as
 * `53, 61`; none; or unknown, where the pre-flight could not look.
 */
export type OpenWriters = 'none' | 'unknown' | { readonly sessions: string };

/** Whether a database has a memory-optimized filegroup, or unknown, where its details could not be read. */
export type MemoryOptimizedData = 'present' | 'absent' | 'unknown';

export interface IDatabasePreflight {
  readonly databaseName: string;
  readonly state: string;
  readonly readOnly: boolean;
  readonly canBackUp: boolean;
  readonly otherSessions: number;
  readonly openWriters: OpenWriters;
  readonly usedBytes: number;
  readonly recoveryModel: string;
  readonly logChainStarted: boolean;
  readonly hasFilestream: boolean;
  readonly hasFileWithoutGuid: boolean;
  readonly tdeEncrypted: boolean;
  readonly filesRead: boolean;
  /** A memory-optimized filegroup's writes show in neither of MAT's write checks. */
  readonly memoryOptimizedData: MemoryOptimizedData;
  /** Missing where msdb has no regular log backup of it from the last day that MAT can read. */
  readonly logBackupBytesLastDay?: number;
}

export interface IVolumeSpace {
  readonly mountPoint: string;
  readonly availableBytes: number;
}

export interface IBackupPreflight {
  readonly machineName: string;
  readonly majorVersion: number;
  readonly canViewServerState: boolean;
  readonly canCreateJobs: boolean;
  readonly canReadBackupHistory: boolean;
  readonly agentStatus?: string;
  readonly databases: IDatabasePreflight[];
  readonly volumes: IVolumeSpace[];
}

/** A COPY_ONLY log backup leaves the database's log chain as it is. */
export function buildS3CheckSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  assertSafePlan(plan);
  return [
    'SET NOCOUNT ON;',
    `BACKUP LOG ${databaseIdentifier(databaseName)} TO URL = ${safeSqlString(`${s3Endpoint(plan)}/mat-check/${plan.projectName}.trn`)}`,
    `WITH COPY_ONLY, FORMAT, ${transferOptions(plan).join(', ')};`,
  ].join('\n');
}

export function buildBackupPreflightSql(databaseNames: string[]): string {
  return [
    'SET NOCOUNT ON;',
    ...databaseDetailsSql(databaseNames),
    'DECLARE @volumes TABLE (mount_point nvarchar(512), available_bytes bigint);',
    "IF HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE') = 1 BEGIN",
    ...databaseNames.map(databaseVolumesSql),
    'END;',
    `SELECT ${markerRowSql(PREFLIGHT_SERVER_MARKER, [
      "CONVERT(nvarchar(256), SERVERPROPERTY('MachineName'))",
      "CONVERT(varchar(1), ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE'), 0))",
      MAJOR_VERSION_SQL,
      "CONVERT(varchar(1), ISNULL(HAS_PERMS_BY_NAME(N'msdb.dbo.sp_add_job', N'OBJECT', N'EXECUTE'), 0))",
      `CASE WHEN ${CAN_READ_BACKUP_HISTORY_SQL} THEN '1' ELSE '0' END`,
    ])};`,
    "IF HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE') = 1",
    `  SELECT ${markerRowSql(PREFLIGHT_AGENT_MARKER, ['status_desc'])} FROM sys.dm_server_services WHERE servicename LIKE N'SQL Server Agent%';`,
    "IF HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE') = 1",
    `  SELECT ${markerRowSql(PREFLIGHT_OPEN_WRITERS_MARKER, ['n.name', `ISNULL(${openWritersSql('d.database_id')}, N'')`])}`,
    `  FROM ${databaseNamesSql(databaseNames)} JOIN sys.databases d ON d.name COLLATE DATABASE_DEFAULT = n.name;`,
    `SELECT ${markerRowSql(PREFLIGHT_DATABASE_MARKER, [
      'n.name',
      "ISNULL(d.state_desc, 'MISSING')",
      'CONVERT(varchar(1), ISNULL(d.is_read_only, 0))',
      "CONVERT(varchar(1), ISNULL(HAS_PERMS_BY_NAME(n.name, N'DATABASE', N'BACKUP DATABASE'), 0))",
      `CONVERT(varchar(10), ${otherSessionsSql('d.database_id')})`,
      'CONVERT(varchar(20), ISNULL(u.used_bytes, 0))',
      "ISNULL(d.recovery_model_desc, '')",
      "CASE WHEN r.last_log_backup_lsn IS NULL THEN '0' ELSE '1' END",
      "CASE WHEN u.filestream_filegroups > 0 THEN '1' ELSE '0' END",
      "CASE WHEN u.files_without_guid > 0 THEN '1' ELSE '0' END",
      'CONVERT(varchar(1), ISNULL(d.is_encrypted, 0))',
      "CASE WHEN u.name IS NULL THEN '0' ELSE '1' END",
      "CASE WHEN u.name IS NULL THEN '?' WHEN u.memory_optimized_filegroups > 0 THEN '1' ELSE '0' END",
    ])}`,
    `${databasesWithDetailsSql(databaseNames)};`,
    `SELECT DISTINCT ${markerRowSql(PREFLIGHT_VOLUME_MARKER, [
      'mount_point',
      'CONVERT(varchar(20), available_bytes)',
    ])}`,
    'FROM @volumes WHERE mount_point IS NOT NULL AND available_bytes IS NOT NULL;',
    `IF ${CAN_READ_BACKUP_HISTORY_SQL}`,
    `  SELECT ${markerRowSql(PREFLIGHT_LOG_BACKUPS_MARKER, [
      'n.name',
      `CONVERT(varchar(40), ${LOG_BACKUP_BYTES_SQL})`,
    ])}`,
    `  FROM ${databaseNamesSql(databaseNames)} JOIN msdb.dbo.backupset b ON b.database_name = n.name`,
    `  WHERE ${LAST_DAY_LOG_BACKUPS_SQL} GROUP BY n.name;`,
  ].join('\n');
}

/**
 * Read from each database's own catalog: sys.master_files shows MAT's login
 * no rows, as it has neither CREATE DATABASE nor VIEW ANY DEFINITION.
 */
function databaseDetailsSql(databaseNames: string[]): string[] {
  return [
    'DECLARE @details TABLE (name sysname, used_bytes bigint, filestream_filegroups int, memory_optimized_filegroups int, files_without_guid int);',
    ...databaseNames.map((databaseName) =>
      catchingSql(
        `INSERT INTO @details EXEC (${safeSqlString(
          `USE ${databaseIdentifier(databaseName)}; SELECT DB_NAME(), SUM(CASE WHEN type = 0 THEN CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint) ELSE 0 END) * 8192, (SELECT COUNT(*) FROM sys.filegroups WHERE type = 'FD'), ${memoryOptimizedFilegroupsSql('current database')}, SUM(CASE WHEN file_guid IS NULL THEN 1 ELSE 0 END) FROM sys.database_files;`,
        )});`,
      ),
    ),
  ];
}

function databaseVolumesSql(databaseName: string): string {
  return catchingSql(
    `INSERT INTO @volumes EXEC (${safeSqlString(
      `USE ${databaseIdentifier(databaseName)}; SELECT v.volume_mount_point, v.available_bytes FROM sys.database_files f CROSS APPLY sys.dm_os_volume_stats(DB_ID(), f.file_id) v;`,
    )});`,
  );
}

/** A database MAT's login cannot open has no details, which the checks report. */
function catchingSql(statement: string): string {
  return `BEGIN TRY ${statement} END TRY BEGIN CATCH END CATCH;`;
}

/** The names as the rows of a table aliased n(name). */
function databaseNamesSql(databaseNames: string[]): string {
  const rows = databaseNames
    .map((databaseName) => `(${databaseNameLiteral(databaseName)})`)
    .join(', ');
  return `(VALUES ${rows}) AS n(name)`;
}

function databasesWithDetailsSql(databaseNames: string[]): string {
  return [
    `FROM ${databaseNamesSql(databaseNames)}`,
    'LEFT JOIN sys.databases d ON d.name COLLATE DATABASE_DEFAULT = n.name',
    'LEFT JOIN sys.database_recovery_status r ON r.database_id = d.database_id',
    'LEFT JOIN @details u ON u.name COLLATE DATABASE_DEFAULT = n.name',
  ].join('\n');
}

/** Anything but a plain yes or no is unknown. */
function memoryOptimizedDataOf(flag: string): MemoryOptimizedData {
  if (flag === '1') return 'present';
  return flag === '0' ? 'absent' : 'unknown';
}

export function parseBackupPreflight(stdout: string): IBackupPreflight {
  const [server] = markerRows(stdout, PREFLIGHT_SERVER_MARKER, [
    'machineName',
    'viewServerState',
    'majorVersion',
    'createJobs',
    'readBackupHistory',
  ]);
  const [agent] = markerRows(stdout, PREFLIGHT_AGENT_MARKER, ['status']);
  if (!server) {
    throw new Error(
      withCommands(
        `The pre-flight query printed no line starting ${PREFLIGHT_SERVER_MARKER}. Check that the host and port in the source secret are this server's SQL Server, and that MAT's login can run this there:`,
        ["SELECT SERVERPROPERTY('MachineName');"],
      ),
    );
  }
  const logBackupBytes = new Map(
    markerRows(stdout, PREFLIGHT_LOG_BACKUPS_MARKER, [
      'databaseName',
      'bytes',
    ]).map((row) => [row.databaseName, Number(row.bytes)]),
  );
  const openWriteSessions = new Map(
    markerRows(stdout, PREFLIGHT_OPEN_WRITERS_MARKER, [
      'databaseName',
      'sessions',
    ]).map((row) => [row.databaseName, row.sessions.trim()]),
  );
  // No row is unknown: without VIEW SERVER STATE the query does not run.
  const openWritersOf = (databaseName: string): OpenWriters => {
    const sessions = openWriteSessions.get(databaseName);
    if (sessions === undefined) return 'unknown';
    return sessions === '' ? 'none' : { sessions };
  };
  return {
    machineName: server.machineName.trim(),
    majorVersion: Number(server.majorVersion),
    canViewServerState: server.viewServerState === '1',
    canCreateJobs: server.createJobs === '1',
    canReadBackupHistory: server.readBackupHistory === '1',
    ...(agent ? { agentStatus: agent.status.trim() } : {}),
    databases: markerRows(stdout, PREFLIGHT_DATABASE_MARKER, [
      'databaseName',
      'state',
      'readOnly',
      'canBackUp',
      'otherSessions',
      'usedBytes',
      'recoveryModel',
      'logChainStarted',
      'hasFilestream',
      'hasFileWithoutGuid',
      'tdeEncrypted',
      'filesRead',
      'memoryOptimizedData',
    ]).map((row) => {
      const logBackupBytesLastDay = logBackupBytes.get(row.databaseName);
      return {
        databaseName: row.databaseName,
        state: row.state,
        readOnly: row.readOnly === '1',
        canBackUp: row.canBackUp === '1',
        otherSessions: Number(row.otherSessions),
        openWriters: openWritersOf(row.databaseName),
        usedBytes: Number(row.usedBytes),
        recoveryModel: row.recoveryModel,
        logChainStarted: row.logChainStarted === '1',
        hasFilestream: row.hasFilestream === '1',
        hasFileWithoutGuid: row.hasFileWithoutGuid === '1',
        tdeEncrypted: row.tdeEncrypted === '1',
        filesRead: row.filesRead === '1',
        memoryOptimizedData: memoryOptimizedDataOf(row.memoryOptimizedData),
        ...(logBackupBytesLastDay === undefined
          ? {}
          : { logBackupBytesLastDay }),
      };
    }),
    volumes: markerRows(stdout, PREFLIGHT_VOLUME_MARKER, [
      'mountPoint',
      'availableBytes',
    ]).map((row) => ({
      mountPoint: row.mountPoint,
      availableBytes: Number(row.availableBytes),
    })),
  };
}

/**
 * For the DBA who backs up a server themselves, as sysadmin: the checks MAT
 * runs through its login, one row per check, FAIL first.
 */
export function buildSourceChecksSql(
  plan: IServerBackupPlan,
  targetMajorVersion: number,
): string {
  assertSafePlan(plan);
  const version = `CONVERT(int, ${MAJOR_VERSION_SQL})`;
  const versionText = `N'Major version ' + CONVERT(nvarchar(10), ${version})`;
  return [
    'SET NOCOUNT ON;',
    ...databaseDetailsSql(plan.databaseNames),
    'SELECT result, [check], detail FROM (',
    `  SELECT CASE WHEN ${version} <= ${targetMajorVersion} THEN 'PASS' ELSE 'FAIL' END AS result, N'SQL Server version' AS [check],`,
    `    ${versionText} + N'; RDS runs ${targetMajorVersion}, and a backup restores only on the same version or newer.' AS detail`,
    '  UNION ALL',
    `  SELECT CASE WHEN ${version} >= ${SQL_SERVER_2012} THEN 'PASS' ELSE 'FAIL' END, N'Native backup and restore',`,
    `    ${versionText} + N'; native backup and restore needs SQL Server 2012 (major version ${SQL_SERVER_2012}) or later.'`,
    ...(plan.backupTo === 's3'
      ? [
          '  UNION ALL',
          `  SELECT CASE WHEN ${version} >= ${SQL_SERVER_2022} THEN 'PASS' ELSE 'FAIL' END, N'Backing up to S3',`,
          `    ${versionText} + N'; only SQL Server 2022 or later can back up straight to S3. Otherwise back it up to the source disk, in Data Migration Settings.'`,
        ]
      : []),
    '  UNION ALL',
    "  SELECT CASE WHEN EXISTS (SELECT 1 FROM sys.dm_server_services WHERE servicename LIKE N'SQL Server Agent%' AND status_desc = N'Running') THEN 'PASS' ELSE 'FAIL' END,",
    "    N'SQL Server Agent', N'Runs the log backup job. Express does not have it.'",
    '  UNION ALL',
    "  SELECT CASE WHEN problems = N'' THEN 'PASS' ELSE 'FAIL' END, name,",
    "    CASE WHEN problems = N'' THEN N'Recovery model ' + recovery_model_desc ELSE STUFF(problems, 1, 2, N'') END",
    `  FROM (SELECT n.name, d.recovery_model_desc, ${databaseProblemsSql()} AS problems`,
    `  ${databasesWithDetailsSql(plan.databaseNames)}) AS databases`,
    ...(plan.backupTo === 's3' ? [] : backupSpaceRowsSql(plan)),
    ") AS checks ORDER BY CASE result WHEN 'FAIL' THEN 0 WHEN 'INFO' THEN 2 ELSE 1 END, [check];",
  ].join('\n');
}

/** What stops MAT restoring a database, as in source-checks.ts, each after "; ". */
function databaseProblemsSql(): string {
  return [
    "CASE WHEN d.name IS NULL THEN N'; not on this server' ELSE",
    "CASE WHEN d.state_desc <> N'ONLINE' THEN N'; ' + d.state_desc + N', not ONLINE' ELSE N'' END",
    "+ CASE WHEN d.recovery_model_desc = N'SIMPLE' THEN N'; recovery model SIMPLE, which keeps no log to back up: run the setup script, which switches it to FULL' ELSE N'' END",
    "+ CASE WHEN d.is_encrypted = 1 THEN N'; encrypted with TDE, which RDS restores only after its certificate is imported' ELSE N'' END",
    "+ CASE WHEN u.filestream_filegroups > 0 THEN N'; has a FILESTREAM filegroup, which RDS cannot restore' ELSE N'' END",
    "+ CASE WHEN u.files_without_guid > 0 THEN N'; a file has no file_guid, so RDS cannot restore its log backups' ELSE N'' END",
    'END',
  ].join(' ');
}

function backupSpaceRowsSql(plan: IServerBackupPlan): string[] {
  const folder = safeSqlString(plan.backupFolder);
  const gb = (bytes: string) =>
    `CONVERT(nvarchar(20), CONVERT(decimal(12, 2), ${bytes} / 1073741824.0)) + N' GB'`;
  return [
    '  UNION ALL',
    `  SELECT 'INFO', N'Space for the full backups in ' + ${folder}, ${gb('SUM(CAST(size AS bigint)) * 8192')} + N' at most: the size of the databases'' data files'`,
    `  FROM sys.master_files WHERE type = 0 AND database_id IN (${plan.databaseNames.map((databaseName) => `DB_ID(${databaseNameLiteral(databaseName)})`).join(', ')})`,
    '  UNION ALL',
    `  SELECT 'INFO', N'Log backups of ' + b.database_name + N' in the last day', ${gb(LOG_BACKUP_BYTES_SQL)} + N': MAT''s log backups add about that much a day to its logs folder in ' + ${folder} + N', and stay there until you remove them'`,
    `  FROM msdb.dbo.backupset b WHERE ${LAST_DAY_LOG_BACKUPS_SQL} AND b.database_name IN (${plan.databaseNames.map(databaseNameLiteral).join(', ')}) GROUP BY b.database_name`,
  ];
}
