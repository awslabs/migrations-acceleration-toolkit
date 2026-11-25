/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, vi } from 'vitest';
import {
  CloudFormationClient,
  type DescribeStacksCommand,
} from '@aws-sdk/client-cloudformation';
import {
  SecretsManagerClient,
  type GetSecretValueCommand,
} from '@aws-sdk/client-secrets-manager';
import { loadExecutionSettings } from '../procedures/inventory-io.js';
import {
  saveDatabaseSettings,
  writeInventoryRevision,
} from '../procedures/inventory-io.test-support.js';
import { useTaskTestEnv } from '../procedures/task-state-store.test-support.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type {
  ISqlCmdConnection,
  ISqlCmdResult,
} from '../sql-server-collector/sqlcmd-executor.js';
import {
  loadBackupRequest,
  saveBackupRequest,
} from './backup-request-store.js';
import { FakeRds, type IFakeRdsDatabase } from './fake-rds.test-support.js';
import { fakeBucket, fakeS3, type FakeBucket } from './fake-s3.test-support.js';

export const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
export const ACCOUNT_ID = '123456789012';
const GIB = 1024 ** 3;

export function sqlcmdResult(
  stdout: string,
  errors: ISqlCmdResult['errors'] = [],
): ISqlCmdResult {
  return { stdout, stderr: '', exitCode: 0, errors };
}

type Answer = (sql: string, timeoutMs: number) => ISqlCmdResult;
const servers = new Map<string, Answer>();

/** sqlcmd, answered by the fake server the connection is to. */
export const sqlcmd = vi.fn(
  async (
    connection: ISqlCmdConnection,
    sql: string,
    options?: { timeout?: number },
  ): Promise<ISqlCmdResult> => {
    const answer = servers.get(connection.host);
    if (!answer) {
      return {
        ...sqlcmdResult('', [
          { code: 'Sqlcmd', message: `TCP Provider: ${connection.host}` },
        ]),
        exitCode: 1,
      };
    }
    return answer(sql, options?.timeout ?? Infinity);
  },
);

/**
 * The request Take your final log backups records for a server you back up,
 * long before any log here, unless the test recorded its own.
 */
export async function askedForFinalLogs(projectName: string): Promise<void> {
  if (await loadBackupRequest(MIGRATION_ID, projectName, 'final-log-backups')) {
    return;
  }
  await saveBackupRequest(
    MIGRATION_ID,
    projectName,
    'final-log-backups',
    new Date(0),
  );
}

/** Why the step failed; empty when it did not. */
export function failureOf(step: Promise<unknown>): Promise<string> {
  return step.then(
    () => '',
    (error: Error) => error.message,
  );
}

/** For tests that wait out MAT's hour-long polling windows, each poll saving the step's progress. */
export const WAITS_OUT_POLLING_WINDOWS = { timeout: 30_000 };

/** A wait passes at once, moving the clock on by it. */
export const sleep = vi.fn(async (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
  await new Promise((resolve) => setImmediate(resolve));
});

const secrets = new Map<string, unknown>();
const stacks = new Map<string, Record<string, string>>();

/**
 * Each test gets its own DATA_DIR, a fake clock, and a target account whose
 * secrets, stacks, buckets and SQL Servers are only the ones it sets up.
 */
export function useFakeSqlServers(): void {
  useTaskTestEnv();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    servers.clear();
    secrets.clear();
    stacks.clear();
    sqlcmd.mockClear();
    sleep.mockClear();
    fakeAws();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
}

/** Answers the AWS clients from the target accounts and buckets set up, until the spies are restored. */
function fakeAws(): void {
  fakeS3();
  vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation((async ({
    input,
  }: GetSecretValueCommand) => {
    const secret = secrets.get(input.SecretId ?? '');
    if (secret instanceof Error) throw secret;
    if (secret === undefined) throw awsError('ResourceNotFoundException');
    return { SecretString: JSON.stringify(secret) };
  }) as never);
  vi.spyOn(CloudFormationClient.prototype, 'send').mockImplementation((async ({
    input,
  }: DescribeStacksCommand) => {
    const outputs = stacks.get(input.StackName ?? '');
    if (!outputs) {
      throw awsError(
        'ValidationError',
        `Stack with id ${input.StackName} does not exist`,
      );
    }
    return {
      Stacks: [
        {
          Outputs: Object.entries(outputs).map(([OutputKey, OutputValue]) => ({
            OutputKey,
            OutputValue,
          })),
        },
      ],
    };
  }) as never);
}

function awsError(name: string, message = name): Error {
  return Object.assign(new Error(message), { name });
}

interface ISqlServerSettings {
  readonly databases?: string[];
  readonly mode?: 'hybrid' | 'dba';
  readonly backupTo?: 'source-disk' | 's3';
  readonly backupFolder?: string;
  readonly logBackupIntervalMinutes?: number;
  readonly targetAccount?: boolean;
  readonly sourceSecret?: 'placeholders' | 'unreadable';
  readonly storageUsedGb?: number;
}

export interface IFakeSqlServer {
  readonly record: IInventoryRecord;
  readonly bucket: FakeBucket;
  /** Puts MAT's login to the source in its secret. */
  source(options?: IFakeSourceOptions): FakeSource;
  /** Deploys the RDS target. */
  rds(
    databases?: Record<string, IFakeRdsDatabase>,
    majorVersion?: number,
  ): FakeRds;
  /** Deploys the RDS target, which MAT can't reach. */
  unreachableRds(): void;
}

/**
 * A server in the inventory with its settings and target account. Its source
 * login and RDS target are there once the test sets them up.
 */
export async function sqlServer(
  dbIdentifier: string,
  {
    databases = ['Sales'],
    mode = 'hybrid',
    backupTo = 'source-disk',
    backupFolder = backupTo === 's3' ? undefined : 'D:\\Backups',
    logBackupIntervalMinutes = 5,
    targetAccount = true,
    sourceSecret = 'placeholders',
    storageUsedGb = 2,
  }: ISqlServerSettings = {},
): Promise<IFakeSqlServer> {
  const record = {
    dbIdentifier,
    serverName: dbIdentifier,
    sourceEngine: 'sqlserver',
    targetAWSRegion: 'us-east-1',
    recMigrationStrategy: 'native-backup-restore',
    sqlServerEditionShort: 'Standard',
    migrationDatabases: databases,
    storageUsedGb,
  } as unknown as IInventoryRecord;
  await writeInventoryRevision(
    MIGRATION_ID,
    [record],
    new Date().toISOString(),
  );
  await saveDatabaseSettings(MIGRATION_ID, {
    ...(await loadExecutionSettings(MIGRATION_ID))?.databases,
    [dbIdentifier]: {
      executionMode: mode,
      ...(targetAccount ? { targetAwsAccountId: ACCOUNT_ID } : {}),
      nativeBackup: {
        backupTo,
        sourceBackupFolder: backupFolder,
        logBackupIntervalMinutes,
      },
    },
  });
  const sourceSecretName = `${dbIdentifier}-source-db-credentials`;
  secrets.set(
    sourceSecretName,
    sourceSecret === 'unreadable'
      ? awsError('AccessDeniedException')
      : {
          host: 'SOURCE_HOST_PLACEHOLDER',
          port: 1433,
          username: 'SOURCE_USER_PLACEHOLDER',
          password: 'generated',
        },
  );
  const bucket = fakeBucket(`${dbIdentifier}-landing-${ACCOUNT_ID}`);
  /** Its stacks and admin secret, which name the host it answers on. */
  const deployRds = () => {
    const host = `${dbIdentifier}.rds.test`;
    stacks.set(`${dbIdentifier}-rds`, {
      EndpointAddress: host,
      EndpointPort: '1433',
    });
    secrets.set(`${dbIdentifier}-target-db-credentials`, {
      username: 'admin',
      password: 'secret',
    });
    return host;
  };
  return {
    record,
    bucket,
    source(options = {}) {
      const host = `${dbIdentifier}.source.test`;
      secrets.set(sourceSecretName, {
        host,
        port: 1433,
        username: 'mat_backup',
        password: 'secret',
      });
      const source = new FakeSource({
        machineName: dbIdentifier.toUpperCase(),
        ...options,
      });
      servers.set(host, (sql, timeoutMs) => source.answer(sql, timeoutMs));
      return source;
    },
    rds(rdsDatabases = {}, majorVersion = 15) {
      const rds = new FakeRds(bucket, majorVersion, rdsDatabases);
      servers.set(deployRds(), (sql) => sqlcmdResult(rds.answer(sql)));
      return rds;
    },
    unreachableRds() {
      deployRds();
    },
  };
}

interface IFakeSourceDatabase {
  readonly state?: string;
  readonly readOnly?: boolean;
  readonly sessions?: number;
  readonly usedGib?: number;
  /** Unset when msdb has no log backups of it from the last day. */
  readonly logGibLastDay?: number;
  readonly recoveryModel?: string;
  readonly logChainStarted?: boolean;
  readonly filestream?: boolean;
  readonly fileWithoutGuid?: boolean;
  readonly tde?: boolean;
  /** What is in its full folder besides MAT's backup. */
  readonly otherFullFolderFiles?: string[];
  readonly backupError?: string;
  readonly backupMinutes?: number;
  readonly finalLogMinutes?: number;
  /** When something wrote to it after its final log backup started. */
  readonly writtenAfterFinalLog?: string;
  /** The sessions with a transaction open that wrote to it. */
  readonly openWriteSessions?: number[];
  /** It has a memory-optimized filegroup. */
  readonly memoryOptimized?: boolean;
  /** The other sessions that connect to it once the pre-flight has run. */
  readonly sessionsAfterPreflight?: number;
  /** False where its own catalog could not be read, so its details are missing. */
  readonly detailsRead?: boolean;
  /** The sessions that open a transaction writing to it once the pre-flight has run. */
  readonly openWriteSessionsAfterPreflight?: number[];
}

interface ILogBackupRow {
  readonly databaseName: string;
  readonly finishedAt: string;
  readonly userName: string;
  readonly software: string;
  readonly device: string;
}

interface IFakeSourceOptions {
  readonly machineName?: string;
  readonly majorVersion?: number;
  readonly agent?: string | null;
  readonly canCreateJobs?: boolean;
  readonly canViewServerState?: boolean;
  readonly databases?: Record<string, IFakeSourceDatabase>;
  /** Free GiB by mount point. */
  readonly volumes?: Record<string, number>;
  /** msdb's log backups, other than those of MAT's own job. */
  readonly logBackups?: ILogBackupRow[];
  readonly jobError?: string;
  readonly s3CheckError?: string;
  readonly s3CheckMinutes?: number;
}

/**
 * The source SQL Server as MAT's login sees it. `events` are what MAT did on
 * it, in order; a statement that takes longer than MAT gives it times out.
 */
class FakeSource {
  readonly statements: string[] = [];
  readonly events: string[] = [];
  private readonly backedUp = new Set<string>();

  constructor(private readonly options: IFakeSourceOptions) {}

  answer(sql: string, timeoutMs: number): ISqlCmdResult {
    this.statements.push(sql);
    if (sql.includes('MAT_PREFLIGHT_SERVER')) {
      return sqlcmdResult(this.preflight(sql));
    }
    if (sql.includes('MAT_BACKUP_FINISHED')) {
      return sqlcmdResult(this.fullBackupFiles(sql));
    }
    if (sql.includes('MAT_LOG_BACKUP')) {
      return sqlcmdResult(
        (this.options.logBackups ?? [])
          .filter(({ databaseName }) => sql.includes(`N'${databaseName}'`))
          .map((row) =>
            [
              `MAT_LOG_BACKUP:${row.databaseName}`,
              row.finishedAt,
              row.userName,
              row.software,
              row.device,
            ].join('|'),
          )
          .join('\n'),
      );
    }
    if (sql.includes('sp_add_job ')) {
      this.events.push('create log backup job');
      return this.result(this.options.jobError, 'Msg 229');
    }
    if (sql.includes('MAT_WRITE_AFTER_FINAL_LOG')) {
      const name = /DB_ID\(N'([^']+)'\)/.exec(sql)?.[1] ?? '';
      this.events.push(`check writes to ${name}`);
      const writtenAt = this.database(name).writtenAfterFinalLog;
      return sqlcmdResult(
        writtenAt
          ? `MAT_WRITE_AFTER_FINAL_LOG:${writtenAt}|2026-10-26T03:00:00`
          : '',
      );
    }
    if (sql.includes('MAT_FINAL_LOG')) {
      const name = /BACKUP LOG \[([^\]]+)\]/.exec(sql)?.[1] ?? '';
      const refusal =
        this.openWriteRefusal(sql, name) ??
        this.memoryOptimizedRefusal(sql, name);
      if (refusal) return this.result(refusal, 'Msg 50000');
      this.takes(this.database(name).finalLogMinutes, timeoutMs);
      this.events.push(`final log of ${name}`);
      const file = /DECLARE @file nvarchar\(4000\) = N'([^']*)'/.exec(sql)?.[1];
      return sqlcmdResult(
        `MAT_FINAL_LOG:${file}20261026030000000_480_final.trn`,
      );
    }
    if (sql.includes('sp_delete_job')) {
      this.events.push('remove log backup job');
      return sqlcmdResult('');
    }
    if (sql.includes('/mat-check/')) {
      const name = /BACKUP LOG \[([^\]]+)\]/.exec(sql)?.[1];
      this.takes(this.options.s3CheckMinutes, timeoutMs);
      this.events.push(`check S3 with ${name}`);
      return this.result(this.options.s3CheckError, 'Msg 3201');
    }
    if (sql.includes('BACKUP DATABASE')) {
      const name = /BACKUP DATABASE \[([^\]]+)\]/.exec(sql)?.[1] ?? '';
      const database = this.database(name);
      this.events.push(`back up ${name}`);
      this.takes(database.backupMinutes, timeoutMs);
      if (!database.backupError) this.backedUp.add(name);
      return this.result(database.backupError, 'Msg 3201');
    }
    throw new Error(`The fake source does not answer:\n${sql}`);
  }

  /** What the batch throws, built as it builds it, if it checks for open writes. */
  /** What the batch throws, built as it builds it, if it checks a memory-optimized database for other sessions. */
  private memoryOptimizedRefusal(
    sql: string,
    name: string,
  ): string | undefined {
    const database = this.database(name);
    const sessions = database.sessionsAfterPreflight ?? database.sessions ?? 0;
    const refusal =
      /@connectedRefusal nvarchar\(2048\) = N'(.*?)' \+ CONVERT\(nvarchar\(10\), @connected\) \+ N'(.*?)';/.exec(
        sql,
      );
    if (!database.memoryOptimized || sessions === 0 || !refusal) {
      return undefined;
    }
    return `${refusal[1]}${sessions}${refusal[2]}`.replaceAll("''", "'");
  }

  private openWriteRefusal(sql: string, name: string): string | undefined {
    const database = this.database(name);
    const sessions =
      database.openWriteSessionsAfterPreflight ??
      database.openWriteSessions ??
      [];
    const refusal =
      /@refusal nvarchar\(2048\) = N'(.*?)' \+ @openWriters \+ N'(.*?)';/.exec(
        sql,
      );
    if (sessions.length === 0 || !refusal) return undefined;
    return `${refusal[1]}${sessions.join(', ')}${refusal[2]}`.replaceAll(
      "''",
      "'",
    );
  }

  private database(name: string): IFakeSourceDatabase {
    return this.options.databases?.[name] ?? {};
  }

  private result(error: string | undefined, code: string): ISqlCmdResult {
    return sqlcmdResult('', error ? [{ code, message: error }] : []);
  }

  private takes(minutes = 0, timeoutMs: number): void {
    if (minutes * 60_000 > timeoutMs) {
      throw new Error(`sqlcmd timed out after ${timeoutMs}ms`);
    }
  }

  private preflight(sql: string): string {
    const {
      machineName,
      majorVersion = 15,
      agent = 'Running',
      canCreateJobs = true,
      canViewServerState = true,
      volumes = { 'D:\\': 1024 },
    } = this.options;
    const names = [
      ...(/FROM \(VALUES (.*)\) AS n\(name\)/.exec(sql)?.[1] ?? '').matchAll(
        /N'([^']*)'/g,
      ),
    ].map(([, name]) => name);
    const flag = (value: boolean | undefined) => (value ? 1 : 0);
    return [
      `MAT_PREFLIGHT_SERVER:${machineName}|${flag(canViewServerState)}|${majorVersion}|${flag(canCreateJobs)}|1`,
      ...(agent === null || !canViewServerState
        ? []
        : [`MAT_PREFLIGHT_AGENT:${agent}`]),
      ...names.map((name) => {
        const db = this.database(name);
        return [
          `MAT_PREFLIGHT_DATABASE:${name}`,
          db.state ?? 'ONLINE',
          flag(db.readOnly ?? true),
          1,
          db.sessions ?? 0,
          (db.usedGib ?? 1) * GIB,
          db.recoveryModel ?? 'FULL',
          flag(db.logChainStarted ?? true),
          flag(db.filestream),
          flag(db.fileWithoutGuid),
          flag(db.tde),
          flag(db.detailsRead ?? true),
          db.detailsRead === false ? '?' : flag(db.memoryOptimized),
        ].join('|');
      }),
      ...names.flatMap((name) => {
        const gib = this.database(name).logGibLastDay;
        return gib === undefined
          ? []
          : [`MAT_PREFLIGHT_LOG_BACKUPS:${name}|${gib * GIB}`];
      }),
      ...(sql.includes('MAT_PREFLIGHT_OPEN_WRITERS:') && canViewServerState
        ? names.map(
            (name) =>
              `MAT_PREFLIGHT_OPEN_WRITERS:${name}|${(this.database(name).openWriteSessions ?? []).join(', ')}`,
          )
        : []),
      ...Object.entries(volumes).map(
        ([mountPoint, freeGib]) =>
          `MAT_PREFLIGHT_VOLUME:${mountPoint}|${freeGib * GIB}`,
      ),
    ].join('\n');
  }

  private fullBackupFiles(sql: string): string {
    const name = /database_name = N'([^']+)'/.exec(sql)?.[1] ?? '';
    const backedUp = this.backedUp.has(name);
    const files = [
      ...(backedUp
        ? [1, 2, 3, 4].map((stripe) => `${name}_${stripe}.bak`)
        : []),
      ...(this.database(name).otherFullFolderFiles ?? []),
    ];
    return [
      ...(sql.includes('dm_os_enumerate_filesystem')
        ? files.map((file) => `MAT_BACKUP_FILE:${file}|4096`)
        : []),
      ...(backedUp
        ? [`MAT_BACKUP_FINISHED:${new Date().toISOString().slice(0, 19)}`]
        : []),
    ].join('\n');
  }
}
