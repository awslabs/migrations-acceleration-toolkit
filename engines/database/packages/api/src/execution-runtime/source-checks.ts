/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  SQL_SERVER_2012,
  SQL_SERVER_2022,
} from '../schema/sqlserver-inventory.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import {
  buildBackupPreflightSql,
  parseBackupPreflight,
  type IBackupPreflight,
  type IDatabasePreflight,
  type IVolumeSpace,
} from './backup-preflight-tsql-templates.js';
import { MSDB_HISTORY_TABLES } from './backup-setup-tsql-templates.js';
import {
  memoryOptimizedRefusal,
  openWriteRefusal,
} from './log-backup-tsql-templates.js';
import { withCommands } from './failure-markdown.js';
import { gib, problem, unless, warning, type IFinding } from './findings.js';
import type { IBackupFile } from './full-backup-store.js';
import {
  FULL_BACKUP_FOLDER,
  LOG_BACKUP_FOLDER,
} from './native-backup-layout.js';
import {
  localBackupFolder,
  longestBackupLocation,
  MAX_BACKUP_DEVICE_LENGTH,
  pathSeparator,
  S3_MAX_BACKUP_BYTES,
  stripeFileNames,
} from './native-backup-locations.js';
import {
  BACKUP_FOLDER_PLACEHOLDER,
  type IServerBackupPlan,
} from './native-backup-plan.js';
import { NO_MIGRATION_DATABASES } from './resolve-record.js';
import { sourceDbSecretName } from './source-db-secret.js';
import { executeTSql } from './tsql-execution.js';
import { RESTORABLE_DATABASE_NAME_RULE } from './tsql-literals.js';

const BACK_UP_TO_SOURCE_DISK =
  'Set Back up to Source disk for this server in Data Migration Settings';

export function planFindings(plan: IServerBackupPlan): IFinding[] {
  const hasFolder =
    plan.backupTo === 's3' || plan.backupFolder !== BACKUP_FOLDER_PLACEHOLDER;
  return [
    ...unless(
      plan.databaseNames.length > 0,
      problem(
        plan.manualDatabaseNames.length > 0
          ? `MAT can back up none of this server's Migration Databases: ${RESTORABLE_DATABASE_NAME_RULE} Migrate them another way, and exclude this server from the wave.`
          : NO_MIGRATION_DATABASES,
      ),
    ),
    ...unless(
      hasFolder,
      problem(
        'No source backup folder is set for this server; set it in Data Migration Settings.',
      ),
    ),
    ...(hasFolder ? backupLocationLengthFindings(plan) : []),
  ];
}

/** Every log backup of a database whose names make its location too long would fail. */
function backupLocationLengthFindings(plan: IServerBackupPlan): IFinding[] {
  return plan.databaseNames.flatMap((databaseName) => {
    const length = longestBackupLocation(plan, databaseName).length;
    if (length <= MAX_BACKUP_DEVICE_LENGTH) return [];
    return [
      problem(
        plan.backupTo === 's3'
          ? `Its backups to S3 would have URLs of up to ${length} characters, and SQL Server takes at most ${MAX_BACKUP_DEVICE_LENGTH}. ${BACK_UP_TO_SOURCE_DISK}.`
          : `Its backup files would have paths of up to ${length} characters, and SQL Server takes at most ${MAX_BACKUP_DEVICE_LENGTH}. Set a shorter source backup folder for this server in Data Migration Settings.`,
        databaseName,
      ),
    ];
  });
}

/** What the source says, through MAT's login, about the plan's databases and itself. */
export async function readBackupPreflight(
  connection: ISqlCmdConnection,
  { databaseNames }: IServerBackupPlan,
): Promise<IBackupPreflight> {
  return parseBackupPreflight(
    await executeTSql(connection, buildBackupPreflightSql(databaseNames)),
  );
}

/**
 * What Check servers and the full backup both check on the source through
 * MAT's login, before anything is backed up.
 */
export function sourceFindings(
  preflight: IBackupPreflight,
  plan: IServerBackupPlan,
  inventoryServerName: string | undefined,
): IFinding[] {
  return [
    ...versionFloorFindings(preflight),
    ...permissionFindings(preflight),
    ...logShippingPermissionFindings(preflight),
    ...agentFindings(preflight),
    ...preflight.databases.flatMap((database) => [
      ...databaseFindings(database),
      ...recoveryFindings(database),
      ...fileGuidFindings(database),
      ...tdeFindings(database),
    ]),
    ...spaceFindings(preflight, plan),
    ...s3Findings(preflight, plan),
    ...identityFindings(preflight, plan, inventoryServerName),
  ];
}

/** The backup, log shipping and setup SQL use THROW and ALTER ROLE ... ADD MEMBER. */
function versionFloorFindings({ majorVersion }: IBackupPreflight): IFinding[] {
  return unless(
    majorVersion >= SQL_SERVER_2012,
    problem(
      `This server runs SQL Server major version ${majorVersion}, and native backup and restore needs SQL Server 2012 (major version ${SQL_SERVER_2012}) or later. Upgrade it, or migrate it another way.`,
    ),
  );
}

export function permissionFindings({
  canViewServerState,
}: IBackupPreflight): IFinding[] {
  return unless(
    canViewServerState,
    problem(
      "MAT's login does not have VIEW SERVER STATE. Grant it, as the setup script does.",
    ),
  );
}

export function databaseFindings({
  databaseName,
  state,
  canBackUp,
  hasFilestream,
  filesRead,
}: IDatabasePreflight): IFinding[] {
  if (state === 'MISSING') {
    return [problem('It does not exist on the source.', databaseName)];
  }
  if (state !== 'ONLINE') {
    return [problem(`It is ${state}, not ONLINE.`, databaseName)];
  }
  return [
    ...unless(
      canBackUp,
      problem(
        "MAT's login cannot back it up. Add the login to db_backupoperator in it, as the setup script does.",
        databaseName,
      ),
    ),
    ...unless(
      filesRead || !canBackUp,
      problem(
        "MAT's login could not read its sys.database_files. Check that the login's user in it, which the setup script creates, can SELECT from it.",
        databaseName,
      ),
    ),
    ...unless(
      !hasFilestream,
      unrestorable(
        databaseName,
        'has a FILESTREAM filegroup, which RDS cannot restore',
      ),
    ),
  ];
}

function unrestorable(databaseName: string, reason: string): IFinding {
  return problem(`It ${reason}. Migrate it another way.`, databaseName);
}

function logShippingPermissionFindings({
  canCreateJobs,
  canReadBackupHistory,
}: IBackupPreflight): IFinding[] {
  return [
    ...unless(
      canCreateJobs,
      problem(
        "MAT's login cannot create SQL Server Agent jobs. Add it to SQLAgentUserRole in msdb, as the setup script does.",
      ),
    ),
    ...unless(
      canReadBackupHistory,
      problem(
        `MAT's login cannot read the backup history in msdb. Grant it SELECT on ${MSDB_HISTORY_TABLES.join(', ')} there, as the setup script does.`,
      ),
    ),
  ];
}

function agentFindings({
  canViewServerState,
  agentStatus,
  machineName,
}: IBackupPreflight): IFinding[] {
  if (!canViewServerState || agentStatus === 'Running') return [];
  if (agentStatus === undefined) {
    return [
      problem(
        `SQL Server Agent is not installed on ${machineName}, and MAT's log backups run as an Agent job. SQL Server Express does not include it.`,
      ),
    ];
  }
  return [
    problem(
      withCommands(
        `SQL Server Agent is ${agentStatus} on ${machineName}. Start it, or on Linux enable it and restart SQL Server:`,
        [
          'sudo /opt/mssql/bin/mssql-conf set sqlagent.enabled true',
          'sudo systemctl restart mssql-server',
        ],
      ),
    ),
  ];
}

function recoveryFindings({
  databaseName,
  state,
  recoveryModel,
}: IDatabasePreflight): IFinding[] {
  return unless(
    state !== 'ONLINE' || recoveryModel !== 'SIMPLE',
    problem(
      'It uses the SIMPLE recovery model. Switch it to FULL, as the setup script does.',
      databaseName,
    ),
  );
}

const RDS_TDE_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/TDE.BackupRestoreRDS.html';

function tdeFindings({
  databaseName,
  tdeEncrypted,
}: IDatabasePreflight): IFinding[] {
  return unless(
    !tdeEncrypted,
    unrestorable(
      databaseName,
      `is encrypted with TDE, and RDS restores it only once its certificate is imported (${RDS_TDE_DOCS}), which MAT does not do`,
    ),
  );
}

function fileGuidFindings({
  databaseName,
  hasFileWithoutGuid,
}: IDatabasePreflight): IFinding[] {
  return unless(
    !hasFileWithoutGuid,
    unrestorable(
      databaseName,
      'has a file with no file_guid, as databases upgraded from SQL Server 2005 or earlier can, so RDS cannot restore its log backups',
    ),
  );
}

export function extraFileFindings(
  plan: IServerBackupPlan,
  databaseName: string,
  files: IBackupFile[],
): IFinding[] {
  const stripes = stripeFileNames(plan, databaseName);
  const extra = files
    .map((file) => file.name)
    .filter((name) => !stripes.includes(name));
  return unless(
    extra.length === 0,
    problem(
      `Its full backup folder ${localBackupFolder(plan.backupFolder, databaseName, FULL_BACKUP_FOLDER)} also holds ${extra.join(', ')}, which RDS would try to restore with MAT's backup. Delete them, then retry.`,
      databaseName,
    ),
  );
}

/** Room for the full backups, and for the log backups, which stay. */
function spaceFindings(
  preflight: IBackupPreflight,
  plan: IServerBackupPlan,
): IFinding[] {
  if (plan.backupTo === 's3') return [];
  return [
    ...fullBackupSpaceFindings(preflight, plan),
    ...preflight.databases.flatMap((database) =>
      logBackupRoomWarnings(database, plan),
    ),
  ];
}

function fullBackupSpaceFindings(
  { databases, volumes }: IBackupPreflight,
  { backupFolder }: IServerBackupPlan,
): IFinding[] {
  const fullBytes = sum(databases.map((database) => database.usedBytes));
  const volume = backupVolume(volumes, backupFolder);
  if (!volume) {
    return [
      warning(
        `MAT could not check the free space for ${backupFolder}; make sure it has room for the full backups, ${gib(fullBytes)}.`,
      ),
    ];
  }
  return unless(
    volume.availableBytes >= fullBytes,
    problem(
      `${backupFolder} is on ${volume.mountPoint}, which has ${gib(volume.availableBytes)} free, and the full backups need ${gib(fullBytes)}. Free up space, or choose a backup folder on another volume. MAT's own full backup files from an earlier try, in each database's ${FULL_BACKUP_FOLDER} folder there, can be deleted first: a retry backs the databases up again.`,
    ),
  );
}

/** Nothing where msdb has no log backup of the database from the last day. */
function logBackupRoomWarnings(
  { databaseName, logBackupBytesLastDay }: IDatabasePreflight,
  { backupFolder }: IServerBackupPlan,
): IFinding[] {
  if (logBackupBytesLastDay === undefined) return [];
  return [
    warning(
      `Its log backups came to ${gib(logBackupBytesLastDay)} in the last day, and MAT deletes none of its own. Keep room in ${localBackupFolder(backupFolder, databaseName, LOG_BACKUP_FOLDER)} for about ${gib(logBackupBytesLastDay)} more a day until the cutover.`,
      databaseName,
    ),
  ];
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * SQL Server only reports the volumes that hold database files. On Linux every
 * path starts with "/", so a match on the root says nothing about a folder on
 * another mount.
 */
function backupVolume(
  volumes: IVolumeSpace[],
  backupFolder: string,
): IVolumeSpace | undefined {
  const separator = pathSeparator(backupFolder);
  const comparable = (path: string) => {
    const withSeparator = path.endsWith(separator) ? path : path + separator;
    return separator === '/' ? withSeparator : withSeparator.toLowerCase();
  };
  const folder = comparable(backupFolder);
  return volumes
    .filter((volume) => !(separator === '/' && volume.mountPoint === '/'))
    .filter((volume) => folder.startsWith(comparable(volume.mountPoint)))
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0];
}

function identityFindings(
  { machineName }: IBackupPreflight,
  { projectName }: IServerBackupPlan,
  inventoryServerName: string | undefined,
): IFinding[] {
  if (
    !inventoryServerName ||
    machineName.toLowerCase() === inventoryServerName.toLowerCase()
  ) {
    return [];
  }
  return [
    warning(
      `MAT's login connects to ${machineName}, but the inventory lists this server as ${inventoryServerName}. Check that ${sourceDbSecretName(projectName)} points at the right server.`,
    ),
  ];
}

function s3Findings(
  { majorVersion, databases }: IBackupPreflight,
  { backupTo }: IServerBackupPlan,
): IFinding[] {
  if (backupTo !== 's3') return [];
  if (majorVersion < SQL_SERVER_2022) {
    return [
      problem(
        `Only SQL Server 2022 or later can back up straight to S3, and this server runs major version ${majorVersion}. ${BACK_UP_TO_SOURCE_DISK}.`,
      ),
    ];
  }
  return databases
    .filter(({ usedBytes }) => usedBytes > S3_MAX_BACKUP_BYTES)
    .map(({ databaseName, usedBytes }) =>
      warning(
        `It uses ${gib(usedBytes)}, and a backup straight to S3 holds at most ${gib(S3_MAX_BACKUP_BYTES)} compressed. ${BACK_UP_TO_SOURCE_DISK} if it will not compress to that.`,
        databaseName,
      ),
    );
}

export function writableFindings({
  databaseName,
  state,
  readOnly,
  otherSessions,
  openWriters,
  memoryOptimizedData,
}: IDatabasePreflight): IFinding[] {
  if (state !== 'ONLINE' || readOnly) return [];
  if (openWriters === 'unknown') {
    return [
      problem(
        "MAT could not see whether a transaction that wrote to it is open: the pre-flight found no open-transaction row for it, as when MAT's login lacks VIEW SERVER STATE and sees no other session. Check that MAT's login has VIEW SERVER STATE, as the setup script grants, then retry this step. MAT keeps its log backup job until then.",
        databaseName,
      ),
    ];
  }
  if (openWriters !== 'none') {
    return [
      problem(
        openWriteRefusal(openWriters.sessions, 'it', { jobRemoved: false }),
        databaseName,
      ),
    ];
  }
  if (memoryOptimizedData !== 'absent' && otherSessions > 0) {
    return [
      problem(
        memoryOptimizedRefusal(String(otherSessions), 'it', {
          jobRemoved: false,
          filegroupsUnread: memoryOptimizedData === 'unknown',
        }),
        databaseName,
      ),
    ];
  }
  const connected =
    otherSessions > 0
      ? `, and ${otherSessions} other session(s) are still connected to it`
      : '';
  return [
    warning(
      `It is not read-only${connected}, so nothing stops a write during its final log backup. That backup refuses to start while a transaction that wrote to it is open, and once all the final log backups are taken, MAT checks for writes after it started.`,
      databaseName,
    ),
  ];
}
