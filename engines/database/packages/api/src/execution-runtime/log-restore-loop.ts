/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import { DEFAULT_LOG_BACKUP_INTERVAL_MINUTES } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IServerLogRestores } from '../schema/log-restore.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import { errorMessage } from '../utils/errors.js';
import {
  readJsonFile,
  writeJsonFile,
  writeJsonFileEntry,
} from './json-file.js';
import { restoreServerLogs } from './log-restore.js';
import { resolveExecutionRecords } from './resolve-record.js';
import type { FailedLogRestores } from './log-restore-failures.js';
import { assertServerSucceeded, type IServerResult } from './server-result.js';
import { wavePath } from './wave-files.js';

export interface ILogRestorePassRecord extends IServerLogRestores {
  readonly finishedAt: string;
}

interface ILogRestoresOutput extends Record<string, unknown> {
  readonly stoppedAt: string;
  readonly lastPass?: ILogRestorePassRecord;
}

interface IStopRequest {
  readonly requestedAt: string;
}

/** Each wave's running loops, so that a stop made during a pass ends their waits. */
const runningLoops = new Map<string, Set<AbortController>>();

function logRestoresPath(
  migrationId: string,
  waveId: string | undefined,
  ...parts: string[]
): string {
  return wavePath(migrationId, waveId, 'log-restores', ...parts);
}

/**
 * Restores the server's new log backups as often as it backs up its logs, for
 * as long as its task runs: until the cutover calls stopRestoringLogs, or
 * another server's log restores fail.
 */
export async function restoreLogsUntilStopped(
  migrationId: string,
  record: IInventoryRecord,
  {
    waveId,
    signal,
    entity,
  }: Pick<ExecutionRunContext, 'waveId' | 'signal' | 'entity'>,
): Promise<ILogRestoresOutput> {
  const failures: FailedLogRestores = new Map();
  let intervalMinutes = DEFAULT_LOG_BACKUP_INTERVAL_MINUTES;
  const key = logRestoresPath(migrationId, waveId);
  const stop = new AbortController();
  const loops = runningLoops.get(key) ?? new Set<AbortController>();
  loops.add(stop);
  runningLoops.set(key, loops);
  try {
    for (;;) {
      const stoppedAt = signal.aborted
        ? new Date().toISOString()
        : await stopRequestedAt(migrationId, waveId);
      if (stoppedAt) {
        const lastPass = (
          await loadLastLogRestorePasses(migrationId, waveId, [
            record.dbIdentifier,
          ])
        )[0];
        return { stoppedAt, ...(lastPass ? { lastPass } : {}) };
      }
      const pass = await restorePass(
        migrationId,
        record.dbIdentifier,
        entity,
        failures,
      );
      await writeJsonFileEntry(
        logRestoresPath(migrationId, waveId, 'last-passes.json'),
        record.dbIdentifier,
        pass,
      );
      const failingDatabases = lastingFailures(pass);
      // Once the cutover has stopped the loop, Finish the restore deals with it.
      if (await stopRequestedAt(migrationId, waveId)) continue;
      assertServerSucceeded(failingDatabases);
      // The next log cannot appear sooner than the server's log backup
      // interval. A failed pass leaves it as it was.
      intervalMinutes = pass.logBackupIntervalMinutes ?? intervalMinutes;
      await nextPassOrStop(
        AbortSignal.any([stop.signal, signal]),
        intervalMinutes * 60_000,
      );
    }
  } finally {
    loops.delete(stop);
    if (loops.size === 0) runningLoops.delete(key);
  }
}

/**
 * Nothing new is queued once the pass in progress ends; the restores already
 * queued in RDS carry on.
 */
export async function stopRestoringLogs(
  migrationId: string,
  waveId: string | undefined,
): Promise<void> {
  const stop: IStopRequest = { requestedAt: new Date().toISOString() };
  await writeJsonFile(logRestoresPath(migrationId, waveId, 'stop.json'), stop);
  for (const loop of runningLoops.get(logRestoresPath(migrationId, waveId)) ??
    []) {
    loop.abort();
  }
}

/** A wave run again restores its logs afresh, rather than as stopped by its last run. */
export async function clearLogRestores(
  migrationId: string,
  waveId: string | undefined,
): Promise<void> {
  await fs.rm(logRestoresPath(migrationId, waveId), {
    recursive: true,
    force: true,
  });
}

/** The last pass over each of these servers that has had one. */
export async function loadLastLogRestorePasses(
  migrationId: string,
  waveId: string | undefined,
  dbIdentifiers: readonly string[],
): Promise<ILogRestorePassRecord[]> {
  const passes =
    (await readJsonFile<Record<string, ILogRestorePassRecord>>(
      logRestoresPath(migrationId, waveId, 'last-passes.json'),
    )) ?? {};
  return dbIdentifiers.flatMap((id) => passes[id] ?? []);
}

/**
 * The wave's stop, wherever this run was when it was made: during it, while
 * the step waited on its retry page, or before an engine restart.
 */
async function stopRequestedAt(
  migrationId: string,
  waveId: string | undefined,
): Promise<string | undefined> {
  const stop = await readJsonFile<IStopRequest>(
    logRestoresPath(migrationId, waveId, 'stop.json'),
  );
  return stop?.requestedAt;
}

/** Reads the server's record again each time, so a change to its migration databases applies from the next pass. */
async function restorePass(
  migrationId: string,
  dbIdentifier: string,
  entity: IRosterEntity,
  failures: FailedLogRestores,
): Promise<ILogRestorePassRecord> {
  try {
    const [record] = await resolveExecutionRecords(migrationId, [dbIdentifier]);
    const pass = await restoreServerLogs(migrationId, record, entity, failures);
    return { ...pass, finishedAt: new Date().toISOString() };
  } catch (error) {
    console.warn(
      `[LogRestore] The pass over ${dbIdentifier} failed, so MAT tries again at its next interval: ${errorMessage(error)}`,
    );
    return {
      dbIdentifier,
      databases: [],
      finishedAt: new Date().toISOString(),
      failure: errorMessage(error),
    };
  }
}

/** The databases whose log restores cannot go on: RDS keeps failing the same log, or the database is not restoring. */
function lastingFailures({
  dbIdentifier,
  databases,
}: ILogRestorePassRecord): IServerResult {
  return {
    dbIdentifier,
    databases: databases.filter((database) => database.cannotContinue),
  };
}

function nextPassOrStop(stop: AbortSignal, delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    const wakeUp = () => {
      clearTimeout(timer);
      stop.removeEventListener('abort', wakeUp);
      resolve();
    };
    const timer = setTimeout(wakeUp, delayMs);
    stop.addEventListener('abort', wakeUp);
    if (stop.aborted) wakeUp();
  });
}
