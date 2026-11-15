/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { errorMessage } from '../utils/errors.js';
import {
  readJsonFile,
  removeJsonFile,
  writeJsonFileEntry,
} from './json-file.js';
import { assertServerSucceeded, type IServerResult } from './server-result.js';
import type {
  IRestoreTask,
  RestoreLifecycle,
} from './native-restore-tsql-templates.js';
import { wavePath } from './wave-files.js';

const PROGRESS = 'progress';

type WaveProgressStep = 'full-restore' | 'finish-restore';

export interface IDatabaseProgressRow {
  readonly dbIdentifier: string;
  /** Unset when the whole server failed. */
  readonly databaseName?: string;
  readonly stage: string;
  readonly note?: string;
}

export interface IRdsTaskProgress {
  readonly taskId: string;
  readonly lifecycle: RestoreLifecycle;
  readonly percentComplete?: number;
}

export function rdsTaskProgress({
  taskId,
  lifecycle,
  percentComplete,
}: IRestoreTask): IRdsTaskProgress {
  return {
    taskId,
    lifecycle,
    ...(percentComplete !== undefined ? { percentComplete } : {}),
  };
}

export interface IDatabaseRestoreProgress extends IDatabaseProgressRow {
  readonly stage:
    | 'checking'
    | 'waiting-for-backup'
    | 'restoring'
    | 'restored'
    | 'already-restoring'
    | 'failed';
  readonly task?: IRdsTaskProgress;
}

export interface IDatabaseFinishProgress extends IDatabaseProgressRow {
  readonly stage:
    | 'checking'
    | 'restoring-logs'
    | 'waiting-for-final-log'
    | 'bringing-online'
    | 'online'
    | 'already-online'
    | 'failed';
  /** When the last log restored was taken. */
  readonly caughtUpTo?: string;
  /** Logs queued in RDS, or about to be. */
  readonly queued?: number;
  /** The oldest restore RDS has still to finish, which holds up the rest. */
  readonly waitingOn?: IRdsTaskProgress & { readonly fileName: string };
  readonly finalLog?: string;
  /** When MAT stops waiting, if the database gets no further. */
  readonly givesUpAt?: string;
  readonly task?: IRdsTaskProgress;
}

export interface IWaveProgress<TRow extends IDatabaseProgressRow> {
  readonly checkedAt: string;
  readonly databases: TRow[];
}

/** What a database's row says, without the database it is for. */
export type DatabaseProgress<TRow extends IDatabaseProgressRow> = Omit<
  TRow,
  'dbIdentifier' | 'databaseName'
>;
export type ReportProgress<TRow extends IDatabaseProgressRow> = (
  progress: DatabaseProgress<TRow>,
) => void;
/** Reports where one of the server's databases has got. */
export type ReportDatabaseProgress<TRow extends IDatabaseProgressRow> = (
  databaseName: string,
) => ReportProgress<TRow>;

interface IServerProgressRecorder {
  record(row: IDatabaseProgressRow): void;
  /** Once everything recorded so far is in the file. */
  saved(): Promise<void>;
}

/**
 * Where each database of one server has got in this run of a step, for its
 * page. Replaces the server's last run. A failure to save is only logged: the
 * step matters more than its page.
 */
function recordServerProgress(
  migrationId: string,
  waveId: string | undefined,
  step: WaveProgressStep,
  dbIdentifier: string,
): IServerProgressRecorder {
  const path = progressFile(migrationId, waveId, step);
  const databases = new Map<string, IDatabaseProgressRow>();
  let saving = Promise.resolve();
  const save = () => {
    const progress: IWaveProgress<IDatabaseProgressRow> = {
      checkedAt: new Date().toISOString(),
      databases: [...databases.values()],
    };
    saving = saving
      .then(() => writeJsonFileEntry(path, dbIdentifier, progress))
      .catch((error) =>
        console.warn(
          `[WaveProgress] Could not save the progress of ${step} on ${dbIdentifier} to ${path}: ${errorMessage(error)}`,
        ),
      );
  };
  save();
  return {
    record(row) {
      databases.set(row.databaseName ?? '', row);
      save();
    },
    saved: () => saving,
  };
}

interface IServerOnWave {
  readonly migrationId: string;
  readonly waveId: string | undefined;
  readonly dbIdentifier: string;
}

/**
 * Runs one server's step, recording where each of its databases has got, and
 * the whole server as failed when the step throws. Once every row is saved,
 * fails the step with what failed on the server.
 */
export async function withServerProgress<
  TRow extends IDatabaseProgressRow,
  TResult extends IServerResult,
>(
  step: WaveProgressStep,
  { migrationId, waveId, dbIdentifier }: IServerOnWave,
  work: (report: ReportDatabaseProgress<TRow>) => Promise<TResult>,
): Promise<TResult> {
  const progress = recordServerProgress(
    migrationId,
    waveId,
    step,
    dbIdentifier,
  );
  let result: TResult;
  try {
    result = await work(
      (databaseName) => (row) =>
        progress.record({ dbIdentifier, databaseName, ...row }),
    );
  } catch (error) {
    progress.record({
      dbIdentifier,
      stage: 'failed',
      note: errorMessage(error),
    });
    throw error;
  } finally {
    await progress.saved();
  }
  assertServerSucceeded(result);
  return result;
}

/** Forgets the step's last run, so no server shows its rows while it waits to start. */
export async function clearWaveProgress(
  migrationId: string,
  waveId: string | undefined,
  step: WaveProgressStep,
): Promise<void> {
  await removeJsonFile(progressFile(migrationId, waveId, step));
}

/** Where the databases of these servers have got, as of each one's latest check. */
export async function loadWaveProgress<TRow extends IDatabaseProgressRow>(
  migrationId: string,
  waveId: string | undefined,
  step: WaveProgressStep,
  dbIdentifiers: readonly string[],
): Promise<IWaveProgress<TRow> | undefined> {
  const servers =
    (await readJsonFile<Record<string, IWaveProgress<TRow>>>(
      progressFile(migrationId, waveId, step),
    )) ?? {};
  const found = dbIdentifiers.flatMap((id) => servers[id] ?? []);
  if (found.length === 0) return undefined;
  return {
    checkedAt: found
      .map(({ checkedAt }) => checkedAt)
      .reduce((latest, at) => (at > latest ? at : latest)),
    databases: found.flatMap(({ databases }) => databases),
  };
}

function progressFile(
  migrationId: string,
  waveId: string | undefined,
  step: WaveProgressStep,
): string {
  return wavePath(migrationId, waveId, PROGRESS, `${step}.json`);
}
