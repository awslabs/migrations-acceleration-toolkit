/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { RestoreLifecycle } from './native-restore-tsql-templates.js';
import type { FakeBucket } from './fake-s3.test-support.js';

type TaskType =
  | 'RESTORE_DB_NORECOVERY'
  | 'RESTORE_DB_LOG_NORECOVERY'
  | 'FINISH_RESTORE';

/** A task in RDS's history, or how RDS takes one MAT starts. */
interface ITaskSpec {
  readonly type: TaskType;
  readonly fileName?: string;
  readonly arn?: string;
  readonly lifecycle?: RestoreLifecycle;
  readonly info?: string;
  /** How a full restore ends. */
  readonly outcome?: RestoreLifecycle;
  /** Steps RDS keeps it queued behind other work. */
  readonly queued?: number;
  /** Steps RDS takes over it once it runs. */
  readonly steps?: number;
}

interface IRdsTask {
  readonly id: number;
  readonly type: TaskType;
  readonly fileName?: string;
  readonly arn: string;
  readonly outcome: RestoreLifecycle;
  lifecycle: RestoreLifecycle;
  info: string;
  queued: number;
  steps: number;
}

export interface IFakeRdsDatabase {
  state?: string;
  redoStartLsn?: bigint;
  /** Oldest first. */
  readonly tasks?: ITaskSpec[];
  /** How RDS takes the full restore MAT starts. */
  readonly restore?: Omit<ITaskSpec, 'type'>;
}

interface IDatabase {
  state?: string;
  redoStartLsn?: bigint;
  readonly tasks: IRdsTask[];
  readonly restore: Omit<ITaskSpec, 'type'>;
}

export const fullRestoreTask = (
  spec: Omit<ITaskSpec, 'type'> = {},
): ITaskSpec => ({ type: 'RESTORE_DB_NORECOVERY', ...spec });

export const logRestoreTask = (
  fileName: string,
  lifecycle: RestoreLifecycle = 'SUCCESS',
): ITaskSpec => ({ type: 'RESTORE_DB_LOG_NORECOVERY', fileName, lifecycle });

export const finishTask = (
  lifecycle: RestoreLifecycle = 'SUCCESS',
  steps = 1,
): ITaskSpec => ({ type: 'FINISH_RESTORE', lifecycle, steps });

/** RDS moves each database's oldest unfinished task on this often. */
const RDS_STEP_MS = 10_000;

const PENDING: readonly RestoreLifecycle[] = ['CREATED', 'IN_PROGRESS'];

/**
 * RDS for SQL Server as MAT sees it through sqlcmd: its databases, and the
 * restore tasks it works through in order as time passes, restoring logs from
 * the server's bucket. `events` are what MAT asked of it and how each task
 * ended, in order; `requests` only what MAT asked.
 */
export class FakeRds {
  readonly events: string[] = [];
  readonly requests: string[] = [];
  readonly requestedAt = new Map<string, number>();
  private readonly databases = new Map<string, IDatabase>();
  private lastTaskId = 0;
  private lastStepAt = Date.now();

  constructor(
    private readonly bucket: FakeBucket,
    readonly majorVersion: number,
    databases: Record<string, IFakeRdsDatabase>,
  ) {
    for (const [name, { tasks = [], restore = {}, ...state }] of Object.entries(
      databases,
    )) {
      this.databases.set(name, {
        ...state,
        restore,
        tasks: tasks.map((spec) => this.task(name, spec)),
      });
    }
  }

  answer(sql: string): string {
    this.catchUp();
    if (sql.includes('MAT_MAJOR_VERSION')) {
      return `MAT_MAJOR_VERSION:${this.majorVersion}`;
    }
    if (sql.includes('rds_restore_database')) {
      const name = literal(sql, '@restore_db_name');
      this.start(name, {
        ...this.database(name).restore,
        type: 'RESTORE_DB_NORECOVERY',
        arn: literal(sql, '@s3_arn_to_restore_from'),
      });
      this.request(`restore ${name}`);
      return '';
    }
    if (sql.includes('rds_restore_log')) {
      const arn = literal(sql, '@s3_arn_to_restore_from');
      const fileName = arn.split('/').at(-1);
      this.start(literal(sql, '@restore_db_name'), {
        type: 'RESTORE_DB_LOG_NORECOVERY',
        fileName,
        arn,
      });
      this.request(`restore ${fileName}`);
      return '';
    }
    if (sql.includes('rds_finish_restore')) {
      const name = literal(sql, '@db_name');
      this.start(name, { type: 'FINISH_RESTORE' });
      this.request(`finish ${name}`);
      return '';
    }
    if (sql.includes('rds_fn_task_status')) {
      return this.taskStatus(sql);
    }
    if (!sql.includes('FROM sys.databases')) {
      throw new Error(`The fake RDS does not answer:\n${sql}`);
    }
    const { state, redoStartLsn } = this.database(
      /name = N'([^']*)'/.exec(sql)?.[1] ?? '',
    );
    if (state === undefined) return '';
    return sql.includes('redo_start_lsn')
      ? `MAT_RESTORE_POSITION:${state}|${redoStartLsn ?? ''}`
      : `MAT_DATABASE_STATE:${state}`;
  }

  private taskStatus(sql: string): string {
    const name = /rds_fn_task_status\(N'([^']*)'/.exec(sql)?.[1] ?? '';
    const types = /task_type IN \(([^)]*)\)/.exec(sql)?.[1] ?? '';
    const top = Number(/SELECT TOP (\d+)/.exec(sql)?.[1]);
    return this.database(name)
      .tasks.filter(({ type }) => types.includes(`'${type}'`))
      .reverse()
      .slice(0, top)
      .map(
        ({ id, lifecycle, arn, info }) =>
          `MAT_RESTORE_TASK:${id}|${lifecycle}||${arn}|${info}`,
      )
      .join('\n');
  }

  private database(name: string): IDatabase {
    const database = this.databases.get(name) ?? { tasks: [], restore: {} };
    this.databases.set(name, database);
    return database;
  }

  private request(request: string): void {
    this.requests.push(request);
    this.events.push(request);
    this.requestedAt.set(request, Date.now());
  }

  private start(name: string, spec: ITaskSpec): void {
    this.database(name).tasks.push(
      this.task(name, { ...spec, lifecycle: 'CREATED' }),
    );
  }

  private task(databaseName: string, spec: ITaskSpec): IRdsTask {
    return {
      id: ++this.lastTaskId,
      type: spec.type,
      fileName: spec.fileName,
      arn: spec.arn ?? this.arn(databaseName, spec),
      outcome: spec.outcome ?? 'SUCCESS',
      lifecycle: spec.lifecycle ?? 'SUCCESS',
      info: spec.info ?? '',
      queued: spec.queued ?? 0,
      steps: spec.steps ?? 1,
    };
  }

  private arn(databaseName: string, { type, fileName }: ITaskSpec): string {
    if (type === 'FINISH_RESTORE') return '';
    const key =
      type === 'RESTORE_DB_NORECOVERY'
        ? `${databaseName}/full/*`
        : `${databaseName}/logs/${fileName}`;
    return `arn:aws:s3:::${this.bucket.name}/${key}`;
  }

  private catchUp(): void {
    while (Date.now() - this.lastStepAt >= RDS_STEP_MS) {
      this.lastStepAt += RDS_STEP_MS;
      for (const [name, database] of this.databases) {
        this.step(name, database);
      }
    }
  }

  /** A task left cancelling stays as it is: stuck. */
  private step(name: string, database: IDatabase): void {
    const task = database.tasks.find(({ lifecycle }) =>
      PENDING.includes(lifecycle),
    );
    if (!task) return;
    if (task.queued > 0) {
      task.queued--;
      return;
    }
    task.lifecycle = 'IN_PROGRESS';
    if (task.type === 'RESTORE_DB_NORECOVERY') database.state ??= 'RESTORING';
    if (task.type === 'FINISH_RESTORE') database.state = 'ONLINE';
    if (--task.steps > 0) return;
    this.end(task, database);
    this.events.push(
      `${task.type === 'FINISH_RESTORE' ? `finish ${name}` : (task.fileName ?? name)}: ${task.lifecycle}`,
    );
  }

  private end(task: IRdsTask, database: IDatabase): void {
    if (task.type !== 'RESTORE_DB_LOG_NORECOVERY') {
      task.lifecycle = task.outcome;
      if (task.lifecycle === 'ERROR') task.info = 'Backup file is corrupt.';
      return;
    }
    task.info = this.whyLogNotRestored(task, database) ?? '';
    task.lifecycle = task.info ? 'ERROR' : 'SUCCESS';
  }

  private whyLogNotRestored(
    task: IRdsTask,
    database: IDatabase,
  ): string | undefined {
    const log = this.bucket.object(
      task.arn.slice(`arn:aws:s3:::${this.bucket.name}/`.length),
    );
    const firstLsn = BigInt(
      /_(\d+)(_final)?\.trn$/.exec(task.fileName ?? '')?.[1] ?? 0,
    );
    const redoStartLsn = database.redoStartLsn ?? 0n;
    if (database.state !== 'RESTORING') {
      return 'The database is not in a restoring state.';
    }
    if (log?.lastLsn === undefined) {
      return 'The media family on the device is incorrectly formed.';
    }
    if (log.lastLsn <= redoStartLsn) {
      return `The log in this backup set terminates at LSN ${log.lastLsn}, which is too early to apply to the database.`;
    }
    if (firstLsn > redoStartLsn) {
      return `The log in this backup set begins at LSN ${firstLsn}, which is too recent to apply to the database.`;
    }
    database.redoStartLsn = log.lastLsn;
    return undefined;
  }
}

function literal(sql: string, parameter: string): string {
  return new RegExp(`${parameter} = N'([^']*)'`).exec(sql)?.[1] ?? '';
}
