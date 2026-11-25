/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  loadLastLogRestorePasses,
  type ILogRestorePassRecord,
} from '../execution-runtime/log-restore-loop.js';
import type { IDatabaseLogRestores } from '../schema/log-restore.js';
import type {
  IExecutionAsyncTaskState,
  IExecutionUserTaskState,
} from '../schema/execution-tasks.js';
import type { IRosterStepResult, IWaveRoster } from '../schema/wave-roster.js';
import { readWaveRoster } from '../execution-runtime/wave-roster-store.js';
import { SQLSERVER_STEPS } from '../execution-runtime/sqlserver-steps.js';
import {
  loadWaveProgress,
  type IDatabaseFinishProgress,
  type IDatabaseProgressRow,
  type IDatabaseRestoreProgress,
  type IRdsTaskProgress,
  type IWaveProgress,
} from '../execution-runtime/sqlserver-wave-progress.js';
import {
  ServerResultSchema,
  type IServerResult,
} from '../execution-runtime/server-result.js';
import { escapeMarkdown, oneLine } from '../utils/markdown.js';
import { utcTime } from '../utils/time.js';
import {
  FINISH_RESTORE_STEP,
  RETRY_LOG_RESTORES_STEP,
} from './sqlserver-step-titles.js';

type WaveState = Pick<
  IExecutionUserTaskState,
  'migrationId' | 'waveId' | 'entityIds'
>;

const PROGRESS_HEADING = '## How far each database has got';

/** The state of a step that shows how far each database has got. */
type StepState = WaveState & Pick<IExecutionAsyncTaskState, 'status'>;

interface IProgressColumns<TRow> {
  readonly notStarted: string;
  readonly status: (row: TRow) => string;
  readonly notes: (row: TRow, now: Date) => string;
}

interface IStepProgressRows {
  readonly 'full-restore': IDatabaseRestoreProgress;
  readonly 'finish-restore': IDatabaseFinishProgress;
}

type ProgressStep = keyof IStepProgressRows;

const PROGRESS_COLUMNS: {
  readonly [TStep in ProgressStep]: IProgressColumns<IStepProgressRows[TStep]>;
} = {
  'full-restore': {
    notStarted: 'MAT has not started restoring yet.',
    status: restoreStatus,
    notes: ({ note }) => note ?? '',
  },
  'finish-restore': {
    notStarted: 'MAT has not started finishing the restore yet.',
    status: finishStatus,
    notes: finishNotes,
  },
};

/** Where each database of the step has got, from its latest check. */
export async function waveProgressStatus<TStep extends ProgressStep>(
  step: TStep,
  state: StepState | undefined,
  now = new Date(),
): Promise<string> {
  if (!state) return '';
  return renderWaveProgress(
    step,
    await loadWaveProgress<IStepProgressRows[TStep]>(
      state.migrationId,
      state.waveId,
      step,
      state.entityIds ?? [],
    ),
    now,
    state.status === 'failed',
  );
}

/** Once the step has failed, a failed database's error is in the page's alert. */
export function renderWaveProgress<TStep extends ProgressStep>(
  step: TStep,
  progress: IWaveProgress<IStepProgressRows[TStep]> | undefined,
  now: Date,
  stepFailed = false,
): string {
  const { notStarted, status, notes } = PROGRESS_COLUMNS[step];
  if (!progress || progress.databases.length === 0) {
    return `${PROGRESS_HEADING}\n\n${notStarted}\n`;
  }
  return [
    PROGRESS_HEADING,
    '',
    `As of MAT's latest check, at ${utcTime(progress.checkedAt)} (${relativeTime(progress.checkedAt, now, 'behind')}).`,
    '',
    '| Database | Status | Notes |',
    '|---|---|---|',
    ...progress.databases.map(
      (row) =>
        `| ${cell(databaseLabel(row))} | ${cell(status(row))} | ${cell(stepFailed && row.stage === 'failed' ? '' : notes(row, now))} |`,
    ),
    '',
  ].join('\n');
}

function databaseLabel({
  dbIdentifier,
  databaseName,
}: IDatabaseProgressRow): string {
  return databaseName ? `${dbIdentifier} / ${databaseName}` : dbIdentifier;
}

function restoreStatus({ stage, task }: IDatabaseRestoreProgress): string {
  switch (stage) {
    case 'checking':
      return 'Checking the target';
    case 'waiting-for-backup':
      return 'Waiting for its full backup in S3';
    case 'restoring':
      return task ? rdsTaskStatus(task, 'restoring it') : 'RDS is restoring it';
    case 'restored':
      return 'Restored, waiting for its log backups';
    case 'already-restoring':
      return 'Restored by an earlier attempt';
    case 'failed':
      return 'Failed';
  }
}

function finishStatus({
  stage,
  queued,
  task,
}: IDatabaseFinishProgress): string {
  switch (stage) {
    case 'checking':
      return 'Checking the target';
    case 'restoring-logs':
      return `Restoring its logs: ${logCount(queued ?? 0)} queued in RDS`;
    case 'waiting-for-final-log':
      return 'Waiting for its final log backup in S3';
    case 'bringing-online':
      return task
        ? rdsTaskStatus(task, 'bringing it online')
        : 'Bringing it online';
    case 'online':
      return 'Online';
    case 'already-online':
      return 'Online since an earlier attempt';
    case 'failed':
      return 'Failed';
  }
}

function finishNotes(
  { caughtUpTo, waitingOn, finalLog, givesUpAt, note }: IDatabaseFinishProgress,
  now: Date,
): string {
  return [
    caughtUpTo ? `Restored up to the log taken at ${utcTime(caughtUpTo)}.` : '',
    waitingOn
      ? `First in RDS's queue: task ${waitingOn.taskId} (${waitingOn.lifecycle}), restoring ${waitingOn.fileName}.`
      : '',
    finalLog ? `Its final log backup is ${finalLog}.` : '',
    note ?? '',
    givesUpAt
      ? `MAT gives up if it gets no further by ${utcTime(givesUpAt)} (${relativeTime(givesUpAt, now, 'ahead')}).`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function rdsTaskStatus(
  { taskId, lifecycle, percentComplete }: IRdsTaskProgress,
  doing: string,
): string {
  if (lifecycle === 'CREATED') return `Queued in RDS as task ${taskId}`;
  const percent =
    percentComplete === undefined ? '' : `, ${percentComplete}% complete`;
  return `RDS is ${doing} as task ${taskId}${percent}`;
}

function logCount(count: number): string {
  return count === 1 ? '1 log' : `${count} logs`;
}

/**
 * Says so when the log restores have stopped on a failure: nothing is restored
 * until they run again, and Finish the restore has the more to do while the
 * applications are down.
 */
export async function logRestoresStoppedNote(
  state: WaveState | undefined,
): Promise<string> {
  if (!state) return '';
  const roster = await readRosterOf(state);
  const failed = (state.entityIds ?? []).filter(
    (id) =>
      onWave(roster, id) &&
      roster?.entities[id]?.steps[SQLSERVER_STEPS.restoreLogs]?.status ===
        'failed',
  );
  if (failed.length === 0) return '';
  return `## MAT has stopped restoring the logs

Restoring the logs of ${failed.map(escapeMarkdown).join(', ')} failed, so MAT stopped every server's log restores. Fix it on **${RETRY_LOG_RESTORES_STEP}**: until then, each new log backup lengthens **${FINISH_RESTORE_STEP}**, which runs while the applications are down.

`;
}

/** How far each database's log restores have got, from MAT's last pass over its server. */
export async function logRestoreStatus(
  state: WaveState | undefined,
  now = new Date(),
): Promise<string> {
  if (!state) return '';
  const roster = await readRosterOf(state);
  const servers = (state.entityIds ?? []).filter((id) => onWave(roster, id));
  return renderLogRestorePasses(
    servers,
    await loadLastLogRestorePasses(state.migrationId, state.waveId, servers),
    now,
  );
}

export function renderLogRestorePasses(
  servers: readonly string[],
  passes: ILogRestorePassRecord[],
  now: Date,
): string {
  if (passes.length === 0) {
    return `${PROGRESS_HEADING}\n\nMAT has not finished its first pass over the log backups yet.\n`;
  }
  const latest = passes
    .map(({ finishedAt }) => finishedAt)
    .reduce((last, at) => (at > last ? at : last));
  const passed = new Set(passes.map(({ dbIdentifier }) => dbIdentifier));
  const rows = [
    ...passes.flatMap(({ dbIdentifier, databases, failure }) =>
      failure
        ? [
            `| ${cell(dbIdentifier)} | | | ${cell(`${failure} MAT tries again with its next pass.`)} |`,
          ]
        : databases.map(
            (database) =>
              `| ${cell(`${dbIdentifier} / ${database.databaseName}`)} | ${restoredUpTo(database, now)} | ${queued(database)} | ${cell(note(database))} |`,
          ),
    ),
    ...servers
      .filter((server) => !passed.has(server))
      .map(
        (server) =>
          `| ${cell(server)} | | | MAT has not finished its first pass over this server yet. |`,
      ),
  ];
  const warnings = passes.flatMap(({ warnings }) => warnings ?? []);
  return [
    PROGRESS_HEADING,
    '',
    `As of MAT's latest pass, at ${utcTime(latest)} (${relativeTime(latest, now, 'behind')}).`,
    '',
    '| Database | Restored up to | Queued | Notes |',
    '|---|---|---|---|',
    ...rows,
    '',
    ...warnings.map((warning) => `- ${escapeMarkdown(warning)}`),
    ...(warnings.length > 0 ? [''] : []),
  ].join('\n');
}

/**
 * What an async step has found on each server it got through. A server's
 * failure is left out: the page shows the step's errors above its guidance.
 */
export async function asyncStepFindings(
  state: IExecutionAsyncTaskState | undefined,
): Promise<string> {
  if (!state) return '';
  const roster = await readRosterOf(state);
  const findings = Object.entries(state.entities ?? {})
    .filter(([dbIdentifier]) => onWave(roster, dbIdentifier))
    .flatMap(([dbIdentifier, result]) => {
      const lines = serverFindings(result);
      return lines.length > 0
        ? [`### ${escapeMarkdown(dbIdentifier)}`, '', ...lines, '']
        : [];
    });
  if (findings.length > 0) {
    return ['## What MAT found', '', ...findings].join('\n');
  }
  return state.status === 'completed'
    ? '## What MAT found\n\nNothing to warn about.\n'
    : '';
}

/**
 * Whether a server is still on the wave. One excluded keeps its results from
 * before, which no later step acts on.
 */
function onWave(roster: IWaveRoster | null, dbIdentifier: string): boolean {
  return roster?.entities[dbIdentifier]?.state !== 'excluded';
}

/** Nothing when it cannot be read: the page shows what it can without it. */
export function readRosterOf({ migrationId, waveId }: WaveState) {
  return readWaveRoster(migrationId, waveId).catch(() => null);
}

function serverFindings({ status, output }: IRosterStepResult): string[] {
  const result = ServerResultSchema.safeParse(output);
  const findings =
    status === 'succeeded' && result.success
      ? databaseFindings(result.data)
      : [];
  return findings.map((finding) => `- ${escapeMarkdown(finding)}`);
}

function databaseFindings({
  databases = [],
  warnings = [],
}: IServerResult): string[] {
  return [
    ...databases.flatMap(({ databaseName, outcome, message }) =>
      outcome === 'failed' ? [`${databaseName}: ${message ?? 'failed'}`] : [],
    ),
    ...warnings,
  ];
}

function restoredUpTo({ caughtUpTo }: IDatabaseLogRestores, now: Date): string {
  return caughtUpTo
    ? `the log taken at ${utcTime(caughtUpTo)} (${relativeTime(caughtUpTo, now, 'behind')})`
    : 'its full backup';
}

function queued({ queued }: IDatabaseLogRestores): string {
  return logCount(queued?.length ?? 0);
}

function note({
  outcome,
  message,
  failedRestore,
}: IDatabaseLogRestores): string {
  if (failedRestore) {
    return `RDS failed to restore ${failedRestore.fileName} (task ${failedRestore.taskId}, ${failedRestore.lifecycle}): ${failedRestore.taskInfo} MAT restores it again.`;
  }
  if (outcome === 'caught-up') return 'Up to date.';
  return message ?? '';
}

function cell(text: string): string {
  return escapeMarkdown(oneLine(text).trim());
}

/** Such as "in 30 minutes" or "3 hours ago". A time on the other side of now reads as now. */
function relativeTime(
  iso: string,
  now: Date,
  side: 'ahead' | 'behind',
): string {
  const ms = Date.parse(iso) - now.getTime();
  const minutes = Math.round((side === 'ahead' ? ms : -ms) / 60_000);
  if (minutes < 1) return side === 'ahead' ? 'any moment now' : 'just now';
  const span =
    minutes < 120
      ? `${minutes} minute${minutes === 1 ? '' : 's'}`
      : `${Math.round(minutes / 60)} hours`;
  return side === 'ahead' ? `in ${span}` : `${span} ago`;
}
