/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import { asSqlServerRecord } from '../schema/sqlserver-inventory.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import { errorMessage } from '../utils/errors.js';
import {
  backedUpBy,
  buildLogBackupsAfterFullSql,
  isOwnLogBackup,
  parseLogBackups,
} from './backup-history-tsql-templates.js';
import { OTHER_LOG_BACKUPS_STEP } from '../procedures/sqlserver-step-titles.js';
import type { IBackupPreflight } from './backup-preflight-tsql-templates.js';
import { buildOtherSessionsSql } from './cutover-tsql-templates.js';
import { serverFailureMarkdown, withCommands } from './failure-markdown.js';
import { saveFinalLogRecord } from './final-log-store.js';
import { saveFullBackupRecord } from './full-backup-store.js';
import {
  buildBackupSql,
  buildFullBackupFilesSql,
  parseFullBackupFiles,
  RUNNING_BACKUPS_SQL,
} from './full-backup-tsql-templates.js';
import {
  buildFinalLogBackupSql,
  NO_LOG_CHAIN_FIX,
  buildLogBackupJobSql,
  buildRemoveLogBackupJobSql,
  buildWriteAfterFinalLogSql,
  parseFinalLogBackup,
  parseWriteAfterFinalLog,
  type IFinalLogBackup,
} from './log-backup-tsql-templates.js';
import { backupTimeoutMs } from './backup-timeout.js';
import {
  locationSeparator,
  stripeFileNames,
} from './native-backup-locations.js';
import {
  loadServerBackupPlan,
  type IServerBackupPlan,
} from './native-backup-plan.js';
import { gib, serverResult, type IFinding } from './findings.js';
import {
  databaseFindings,
  extraFileFindings,
  permissionFindings,
  planFindings,
  readBackupPreflight,
  sourceFindings,
  writableFindings,
} from './source-checks.js';
import { connectToSource } from './sqlserver-connections.js';
import {
  assertServerSucceeded,
  failedDatabase,
  type IServerResult,
} from './server-result.js';
import { executeTSql, StatementTimeoutError } from './tsql-execution.js';
import { resolveTargetAccount } from './target-account.js';

type IDatabaseBackupResult = {
  readonly databaseName: string;
  readonly outcome: 'backed-up' | 'failed';
  readonly message?: string;
};

type IServerBackupResult = IServerResult & {
  readonly databases: IDatabaseBackupResult[];
};

interface IServerBackup {
  readonly migrationId: string;
  readonly connection: ISqlCmdConnection;
  readonly plan: IServerBackupPlan;
  readonly preflight: IBackupPreflight;
}

/**
 * Backs up a source while its applications keep running, and starts the log
 * backups that are restored on top of it until the cutover.
 */
export async function runFullBackup(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IServerBackupResult> {
  const result = await backUpServer(migrationId, record);
  assertServerSucceeded(result);
  return result;
}

/**
 * Takes the last log backup of each database once its applications have
 * stopped, after removing MAT's log backup job so the two cannot collide.
 */
export async function runFinalLogBackup(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IServerBackupResult> {
  const result = await takeFinalLogBackups(migrationId, record);
  assertServerSucceeded(result);
  return result;
}

async function backUpServer(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IServerBackupResult> {
  const plan = await loadServerBackupPlan(migrationId, record);
  const connection = await connectToSource(
    await resolveTargetAccount(migrationId, record),
  );
  const planned = serverResult(record.dbIdentifier, planFindings(plan));
  if (planned.failure) return { ...planned, databases: [] };
  const preflight = await readBackupPreflight(connection, plan);
  const backup: IServerBackup = { migrationId, connection, plan, preflight };
  const server = serverResult(record.dbIdentifier, [
    ...sourceFindings(preflight, plan, asSqlServerRecord(record).serverName),
    ...(await fullFolderFindings(backup)),
  ]);
  if (server.failure) return { ...server, databases: [] };

  // Before the full backups, which can take hours: the customer has paused
  // their own log backups, and a log nobody backs up grows until its disk
  // fills and the database stops taking writes.
  const failure = await startLogBackups(backup);
  if (failure) {
    return {
      dbIdentifier: server.dbIdentifier,
      databases: [],
      failure: serverFailureMarkdown([{ message: failure }], server.warnings),
    };
  }
  const databases: IDatabaseBackupResult[] = [];
  for (const databaseName of plan.databaseNames) {
    databases.push(await backUpDatabase(backup, databaseName));
  }
  return { ...server, databases };
}

/** As the pre-flight query measured it; 0 for a database it could not open. */
function usedBytesOf(
  { databases }: IBackupPreflight,
  databaseName: string,
): number {
  return (
    databases.find((database) => database.databaseName === databaseName)
      ?.usedBytes ?? 0
  );
}

/** Failed with the reason the backup returns, or with the error it throws. */
async function databaseResult(
  databaseName: string,
  backUp: () => Promise<string | undefined>,
): Promise<IDatabaseBackupResult> {
  try {
    const failure = await backUp();
    return failure
      ? failedDatabase(databaseName, failure)
      : { databaseName, outcome: 'backed-up' };
  } catch (error) {
    return failedDatabase(databaseName, errorMessage(error));
  }
}

/** In S3, each backup overwrites the objects of the one before. */
async function fullFolderFindings({
  connection,
  plan,
}: IServerBackup): Promise<IFinding[]> {
  if (plan.backupTo === 's3') return [];
  const findings: IFinding[] = [];
  for (const databaseName of plan.databaseNames) {
    const { files } = parseFullBackupFiles(
      await executeTSql(
        connection,
        buildFullBackupFilesSql(plan, databaseName),
      ),
    );
    findings.push(...extraFileFindings(plan, databaseName, files));
  }
  return findings;
}

async function startLogBackups({
  connection,
  plan,
}: IServerBackup): Promise<string | undefined> {
  try {
    await executeTSql(connection, buildLogBackupJobSql(plan));
    return undefined;
  } catch (error) {
    return `MAT could not create its log backup job, so it backed up nothing: ${errorMessage(error)}`;
  }
}

async function backUpDatabase(
  { migrationId, connection, plan, preflight }: IServerBackup,
  databaseName: string,
): Promise<IDatabaseBackupResult> {
  const usedBytes = usedBytesOf(preflight, databaseName);
  return databaseResult(databaseName, async () => {
    try {
      await executeTSql(
        connection,
        buildBackupSql({ ...plan, databaseNames: [databaseName] }),
        backupTimeoutMs(usedBytes),
      );
    } catch (error) {
      return backupTimedOut(
        error,
        'the full backup',
        usedBytes,
        'takes it again',
      );
    }
    await recordBackup(migrationId, connection, plan, databaseName);
    return otherLogBackupSinceFull(connection, plan, databaseName);
  });
}

/** What to do about a backup MAT stopped waiting for; other errors are thrown on. */
function backupTimedOut(
  error: unknown,
  backup: string,
  usedBytes: number,
  retry: string,
): string {
  if (!(error instanceof StatementTimeoutError)) throw error;
  return withCommands(
    `MAT stopped waiting for ${backup} after ${error.waited}, all it allows for a database that uses ${gib(usedBytes)}, and closed its connection, so SQL Server stops it once it notices. When this shows no backup running on the source, retry this step, which ${retry}:`,
    [RUNNING_BACKUPS_SQL],
  );
}

async function recordBackup(
  migrationId: string,
  connection: ISqlCmdConnection,
  plan: IServerBackupPlan,
  databaseName: string,
): Promise<void> {
  const { finishedAt, files } = parseFullBackupFiles(
    await executeTSql(connection, buildFullBackupFilesSql(plan, databaseName)),
  );
  if (!finishedAt) {
    throw new Error(
      'The full backup finished, but msdb.dbo.backupset has no record of it.',
    );
  }
  const stripes = stripeFileNames(plan, databaseName);
  await saveFullBackupRecord(migrationId, plan.projectName, {
    databaseName,
    finishedAt,
    files: files.filter((file) => stripes.includes(file.name)),
  });
}

async function otherLogBackupSinceFull(
  connection: ISqlCmdConnection,
  plan: IServerBackupPlan,
  databaseName: string,
): Promise<string | undefined> {
  const [other] = parseLogBackups(
    await executeTSql(
      connection,
      buildLogBackupsAfterFullSql(plan, databaseName),
    ),
  ).filter((backup) => !isOwnLogBackup(plan, backup));
  if (!other) return undefined;
  return `After MAT's full backup, ${backedUpBy(other)} backed up its log to ${other.device} at ${other.finishedAt}, breaking the chain MAT restores. Turn it off, as the "${OTHER_LOG_BACKUPS_STEP}" step of Set up the servers says, then retry this step.`;
}

async function takeFinalLogBackups(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IServerBackupResult> {
  const plan = await loadServerBackupPlan(migrationId, record);
  const connection = await connectToSource(
    await resolveTargetAccount(migrationId, record),
  );
  const preflight = await readBackupPreflight(connection, plan);
  const server = serverResult(record.dbIdentifier, [
    ...permissionFindings(preflight),
    ...preflight.databases.flatMap((database) => [
      ...databaseFindings(database),
      ...writableFindings(database),
    ]),
  ]);
  // Only once the final log backups can be taken: until then the job keeps
  // the logs from filling their disks.
  if (server.failure) return { ...server, databases: [] };

  await executeTSql(connection, buildRemoveLogBackupJobSql(plan));
  const backup: IServerBackup = { migrationId, connection, plan, preflight };
  const finalLogs = new Map<string, IFinalLogBackup>();
  const databases: IDatabaseBackupResult[] = [];
  for (const databaseName of plan.databaseNames) {
    databases.push(
      await databaseResult(databaseName, async () => {
        const finalLog = await takeAndRecordFinalLog(backup, databaseName);
        if (typeof finalLog === 'string') return finalLog;
        finalLogs.set(databaseName, finalLog);
        return undefined;
      }),
    );
  }
  // After them all, as a final log can take hours: a write to one database
  // while another's was being taken counts too.
  return {
    ...server,
    databases: await withWritesAfterFinalLogs(backup, databases, finalLogs),
  };
}

async function takeAndRecordFinalLog(
  { migrationId, connection, plan, preflight }: IServerBackup,
  databaseName: string,
): Promise<IFinalLogBackup | string> {
  const finalLog = await takeFinalLogBackup(
    connection,
    plan,
    databaseName,
    usedBytesOf(preflight, databaseName),
  );
  if (typeof finalLog === 'string') return finalLog;
  const { device } = finalLog;
  await saveFinalLogRecord(migrationId, plan.projectName, {
    databaseName,
    fileName: device.slice(device.lastIndexOf(locationSeparator(plan)) + 1),
  });
  return finalLog;
}

async function withWritesAfterFinalLogs(
  { connection, plan, preflight }: IServerBackup,
  databases: IDatabaseBackupResult[],
  finalLogs: ReadonlyMap<string, IFinalLogBackup>,
): Promise<IDatabaseBackupResult[]> {
  const readOnly = new Set(
    preflight.databases
      .filter((database) => database.readOnly)
      .map((database) => database.databaseName),
  );
  const checked: IDatabaseBackupResult[] = [];
  for (const database of databases) {
    const finalLog = finalLogs.get(database.databaseName);
    checked.push(
      finalLog && !readOnly.has(database.databaseName)
        ? await databaseResult(database.databaseName, () =>
            writeAfterFinalLog(
              connection,
              plan,
              database.databaseName,
              finalLog,
            ),
          )
        : database,
    );
  }
  return checked;
}

/** The final log backup MAT took, or why it took none. */
async function takeFinalLogBackup(
  connection: ISqlCmdConnection,
  plan: IServerBackupPlan,
  databaseName: string,
  usedBytes: number,
): Promise<IFinalLogBackup | string> {
  let stdout: string;
  try {
    stdout = await executeTSql(
      connection,
      buildFinalLogBackupSql(plan, databaseName),
      backupTimeoutMs(usedBytes),
    );
  } catch (error) {
    return backupTimedOut(
      error,
      'its final log backup',
      usedBytes,
      'takes another final log backup of each database',
    );
  }
  return (
    parseFinalLogBackup(stdout) ??
    `MAT took no final log backup: its log chain has not started. ${NO_LOG_CHAIN_FIX}`
  );
}

async function writeAfterFinalLog(
  connection: ISqlCmdConnection,
  plan: IServerBackupPlan,
  databaseName: string,
  finalLog: IFinalLogBackup,
): Promise<string | undefined> {
  const write = parseWriteAfterFinalLog(
    await executeTSql(
      connection,
      buildWriteAfterFinalLogSql(databaseName, finalLog),
    ),
  );
  if (!write) return undefined;
  return withCommands(
    `Something wrote to it at ${write.writtenAt}, after its final log backup started at ${write.finalLogStartedAt}, so that backup may miss the write. Stop what is connected to it, then retry this step, which takes a new final log backup for the restore to end at:`,
    buildOtherSessionsSql({ ...plan, databaseNames: [databaseName] }).split(
      '\n',
    ),
  );
}
