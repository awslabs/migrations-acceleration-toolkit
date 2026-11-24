/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { loadExecutionSettings } from '../procedures/inventory-io.js';
import { backedUpByMat } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  asSqlServerRecord,
  SQL_SERVER_2022,
} from '../schema/sqlserver-inventory.js';
import { errorMessage } from '../utils/errors.js';
import {
  loadServerBackupPlan,
  type IServerBackupPlan,
} from './native-backup-plan.js';
import {
  backedUpBy,
  buildRecentLogBackupsSql,
  isOwnLogBackup,
  OTHER_LOG_BACKUPS_DAYS,
  parseLogBackups,
  type ILogBackup,
} from './backup-history-tsql-templates.js';
import {
  buildS3CheckSql,
  type IBackupPreflight,
} from './backup-preflight-tsql-templates.js';
import { backupTimeoutMs } from './backup-timeout.js';
import { s3Endpoint } from './native-backup-locations.js';
import {
  buildMajorVersionSql,
  dropDatabaseCommand,
  parseMajorVersion,
} from './native-restore-tsql-templates.js';
import {
  problem,
  serverResult,
  unless,
  warning,
  type IFinding,
} from './findings.js';
import {
  planFindings,
  readBackupPreflight,
  sourceFindings,
} from './source-checks.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import {
  BACKUP_LOGIN,
  LINUX_CA_FOLDER,
  readS3BackupKeyCommand,
  RESET_BACKUP_LOGIN_PASSWORD_SQL,
} from './backup-setup-tsql-templates.js';
import { logBackupJobName } from './log-backup-tsql-templates.js';
import { sourceDbSecretName } from './source-db-secret.js';
import {
  connectToSource,
  SourceLoginMissingError,
} from './sqlserver-connections.js';
import { openRdsTargetOf, readDatabaseState } from './rds-target.js';
import { targetPathAdvice } from '../procedures/sqlserver-connect-guidance.js';
import { withCommands } from './failure-markdown.js';
import { assertServerSucceeded, type IServerResult } from './server-result.js';
import {
  ConnectionFailedError,
  executeTSql,
  LoginFailedError,
  StatementTimeoutError,
} from './tsql-execution.js';
import { resolveTargetAccount, type ITargetAccount } from './target-account.js';
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  loadFinishedCheck,
  type FinishedOnlineCheck,
} from './restore-finished.js';

const RDS_LOG_RESTORES_PER_HOUR = 60;

interface IServerSideCheck {
  readonly findings: IFinding[];
  readonly majorVersion?: number;
}

const NOT_LOGGED_IN: IServerSideCheck = { findings: [] };

export async function runServerChecks(
  migrationId: string,
  record: IInventoryRecord,
  { entity }: Pick<ExecutionRunContext, 'entity'>,
): Promise<IServerResult> {
  const result = await checkServer(migrationId, record, entity);
  assertServerSucceeded(result);
  return result;
}

async function checkServer(
  migrationId: string,
  record: IInventoryRecord,
  entity: IRosterEntity,
): Promise<IServerResult> {
  const plan = await loadServerBackupPlan(migrationId, record);
  const planProblems = planFindings(plan);
  if (planProblems.length > 0) {
    return serverResult(record.dbIdentifier, planProblems);
  }

  const settings = await loadExecutionSettings(
    migrationId,
    record.dbIdentifier,
  );
  let account: ITargetAccount;
  try {
    account = await resolveTargetAccount(migrationId, record);
  } catch (error) {
    return serverResult(record.dbIdentifier, [problem(errorMessage(error))]);
  }
  // The DBA checks a source MAT does not log in to, on the setup page.
  const [source, target] = await Promise.all([
    backedUpByMat(settings)
      ? checkSource(account, record, plan)
      : NOT_LOGGED_IN,
    checkTarget({
      account,
      record,
      plan,
      finishedOnline: await loadFinishedCheck(
        migrationId,
        plan.projectName,
        entity,
      ),
    }),
  ]);
  return serverResult(record.dbIdentifier, [
    ...source.findings,
    ...target.findings,
    ...versionFindings(source.majorVersion, target.majorVersion),
    ...logRestoreRateFindings(plan),
  ]);
}

/**
 * RDS restores two logs at a time, and each took about two minutes on RDS
 * even when small. Half of that rate leaves room for a backlog after a delay
 * to shrink as fast as it grew.
 */
function logRestoreRateFindings({
  databaseNames,
  logBackupIntervalMinutes,
}: IServerBackupPlan): IFinding[] {
  const perHour = Math.round(
    (databaseNames.length * 60) / logBackupIntervalMinutes,
  );
  const budget = RDS_LOG_RESTORES_PER_HOUR / 2;
  const minimumInterval = Math.ceil((databaseNames.length * 60) / budget);
  return unless(
    logBackupIntervalMinutes >= minimumInterval,
    warning(
      `Backing up ${databaseNames.length} databases' logs every ${logBackupIntervalMinutes} minute(s) means about ${perHour} log restores an hour. RDS restores about ${RDS_LOG_RESTORES_PER_HOUR} an hour, and MAT plans for half that, ${budget}, so RDS can catch up after a delay. Set this server's log backup interval to at least ${minimumInterval} minutes in Data Migration Settings.`,
    ),
  );
}

async function checkSource(
  account: ITargetAccount,
  record: IInventoryRecord,
  plan: IServerBackupPlan,
): Promise<IServerSideCheck> {
  try {
    const connection = await connectToSource(account);
    const preflight = await readBackupPreflight(connection, plan);
    const logBackups = preflight.canReadBackupHistory
      ? parseLogBackups(
          await executeTSql(
            connection,
            buildRecentLogBackupsSql(plan.databaseNames),
          ),
        )
      : [];
    return {
      majorVersion: preflight.majorVersion,
      findings: [
        ...sourceFindings(
          preflight,
          plan,
          asSqlServerRecord(record).serverName,
        ),
        ...(await s3PathFindings(connection, plan, preflight)),
        ...otherLogBackupFindings(plan, logBackups),
      ],
    };
  } catch (error) {
    return { findings: [problem(sourceCheckFailure(error, plan))] };
  }
}

function sourceCheckFailure(
  error: unknown,
  { projectName }: IServerBackupPlan,
): string {
  if (error instanceof SourceLoginMissingError) return error.message;
  if (error instanceof LoginFailedError) {
    return withCommands(
      `${error.refusal} Check that ${sourceDbSecretName(projectName)} holds the login and password the setup script created. A login that was there before the setup script ran keeps its old password: to give it the one in the secret, run this on the source as a sysadmin login, with that password:`,
      [RESET_BACKUP_LOGIN_PASSWORD_SQL],
    );
  }
  return error instanceof ConnectionFailedError ||
    error instanceof StatementTimeoutError
    ? error.message
    : `MAT could not check the source: ${errorMessage(error)}`;
}

/**
 * Proves the credential, the network path and the CA certificate together,
 * with a COPY_ONLY log backup, which holds all the log since the last regular
 * one: hours of it once the customer has paused their own log backups.
 */
async function s3PathFindings(
  connection: ISqlCmdConnection,
  plan: IServerBackupPlan,
  { majorVersion, databases }: IBackupPreflight,
): Promise<IFinding[]> {
  if (plan.backupTo !== 's3' || majorVersion < SQL_SERVER_2022) return [];
  const backUpable = databases.filter(
    (database) => database.state === 'ONLINE' && database.canBackUp,
  );
  const withLog = backUpable.find((database) => database.logChainStarted);
  if (!withLog) {
    return [
      warning(
        backUpable.length > 0
          ? "MAT could not check that this server can back up to S3: the check backs up a log, and no migration database has a log chain yet. That is expected before a database's first full backup, or its first since it was switched to FULL. Nothing needs fixing: the migration's full backup starts the chain, and is the first to use S3."
          : "MAT could not check that this server can back up to S3: the check backs up a log, and no migration database is ONLINE for MAT's login to back up. The full backup is the first to use S3.",
      ),
    ];
  }
  const { databaseName, usedBytes } = withLog;
  try {
    await executeTSql(
      connection,
      buildS3CheckSql(plan, databaseName),
      backupTimeoutMs(usedBytes),
    );
    return [];
  } catch (error) {
    if (error instanceof StatementTimeoutError) {
      return [
        warning(
          `MAT stopped its check that this server can back up to ${s3Endpoint(plan)}, a COPY_ONLY log backup of ${databaseName}, after ${error.waited}. That means a lot of log since its last log backup, not that S3 is out of reach; the full backup is the first to use S3.`,
        ),
      ];
    }
    const endpoint = s3Endpoint(plan);
    return [
      problem(
        withCommands(
          `This server could not back up to ${endpoint}: ${errorMessage(error)} Check that its credential for that URL holds the access key the first command prints; if not, run the setup script again with it. Check that the server reaches S3 over HTTPS: the second, run on it, prints a status line if it does. On Linux, check that the third, run on it, lists Amazon's root certificate, and that SQL Server has restarted since it was added.`,
          [
            readS3BackupKeyCommand(plan),
            `curl -sSI ${endpoint.replace(/^s3:/, 'https:')}`,
            `ls ${LINUX_CA_FOLDER}`,
          ],
        ),
      ),
    ];
  }
}

/**
 * Those MAT's login took elsewhere are an earlier run's, whose job MAT
 * replaces unless it had another name.
 */
function otherLogBackupFindings(
  plan: IServerBackupPlan,
  logBackups: ILogBackup[],
): IFinding[] {
  const others = logBackups.filter((backup) => !isOwnLogBackup(plan, backup));
  return plan.databaseNames.flatMap((databaseName) => {
    const backups = others.filter(
      (backup) => backup.databaseName === databaseName,
    );
    const earlierRuns = backups.filter(
      ({ userName }) => userName === BACKUP_LOGIN,
    );
    const elsewhere = backups.filter(
      ({ userName }) => userName !== BACKUP_LOGIN,
    );
    const latest = elsewhere.at(-1);
    const latestEarlierRun = earlierRuns.at(-1);
    return [
      ...(latest
        ? [
            warning(
              `Something else backed up its log ${elsewhere.length} time(s) in the last ${OTHER_LOG_BACKUPS_DAYS} days, most recently at ${latest.finishedAt} by ${backedUpBy(latest)}, to ${latest.device}. Pause it, or make it take COPY_ONLY log backups, before MAT's full backup: after that, its log backups break the chain MAT restores.`,
              databaseName,
            ),
          ]
        : []),
      ...(latestEarlierRun
        ? [
            warning(
              `MAT's login backed up its log to ${latestEarlierRun.device} at ${latestEarlierRun.finishedAt}, in an earlier run that backed up somewhere else. MAT replaces its job, ${logBackupJobName(plan.projectName)}, before its full backup. If SQL Server Agent has a MAT log backups job from that run under another name, delete it before then: after that, its log backups break the chain MAT restores.`,
              databaseName,
            ),
          ]
        : []),
    ];
  });
}

interface ITargetToCheck {
  readonly account: ITargetAccount;
  readonly record: IInventoryRecord;
  readonly plan: IServerBackupPlan;
  readonly finishedOnline: FinishedOnlineCheck;
}

async function checkTarget({
  account,
  record,
  plan,
  finishedOnline,
}: ITargetToCheck): Promise<IServerSideCheck> {
  try {
    const target = await openRdsTargetOf(account, record);
    const { connection } = target;
    const majorVersion = parseMajorVersion(
      await executeTSql(connection, buildMajorVersionSql()),
    );
    const findings: IFinding[] = [];
    for (const databaseName of plan.databaseNames) {
      const state = await readDatabaseState(connection, databaseName);
      // A server continued on a run again, whose restore MAT finished.
      if (state === 'ONLINE' && (await finishedOnline(target, databaseName))) {
        continue;
      }
      findings.push(...targetDatabaseFindings(databaseName, state));
    }
    return { majorVersion, findings };
  } catch (error) {
    return {
      findings: [
        problem(
          error instanceof LoginFailedError
            ? error.message
            : error instanceof ConnectionFailedError
              ? [error.message, targetPathAdvice(record)]
                  .filter(Boolean)
                  .join(' ')
              : `MAT could not check the RDS target: ${errorMessage(error)}`,
        ),
      ],
    };
  }
}

function targetDatabaseFindings(
  databaseName: string,
  state: string | undefined,
): IFinding[] {
  if (state === undefined) return [];
  if (state === 'RESTORING') {
    return [
      warning(
        `It is already restoring on the RDS target. Restore into RDS carries on from it if MAT restored it from its full backup. To start over instead, drop it with ${dropDatabaseCommand(databaseName)}, on a Multi-AZ instance after finishing its restore.`,
        databaseName,
      ),
    ];
  }
  return [
    problem(
      withCommands(
        `It already exists on the RDS target (${state}). If it is left from an earlier attempt, drop it:`,
        [dropDatabaseCommand(databaseName)],
      ),
      databaseName,
    ),
  ];
}

function versionFindings(
  sourceVersion: number | undefined,
  targetVersion: number | undefined,
): IFinding[] {
  if (sourceVersion === undefined || targetVersion === undefined) return [];
  return unless(
    sourceVersion <= targetVersion,
    problem(
      `The source runs SQL Server major version ${sourceVersion} and the RDS target ${targetVersion}, which cannot restore its backups. Upgrade the target to ${sourceVersion} or later.`,
    ),
  );
}
