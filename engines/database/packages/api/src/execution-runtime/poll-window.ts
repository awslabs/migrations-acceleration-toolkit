/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Polling windows for the long-running DataPump steps of the execution tasks.
 *
 * These used to be one shared `MAX_POLL_ATTEMPTS = 360` — a flat hour — for
 * every step regardless of how much data it moves (I-7). An hour is generous
 * for the sub-gigabyte dumps MAT is usually tested against and far too short
 * for a production one, and running out is worse than a plain timeout:
 * DBMS_DATAPUMP keeps working on the Oracle side after MAT gives up, so the
 * task is marked failed while the Import is still writing. Import is not
 * idempotent, so the obvious response — re-run the failed task — is the one
 * action that corrupts the Target.
 *
 * The window is therefore derived from the dump size, using the same
 * throughput coefficients the Assessment already uses to project cutover fit
 * (`export-time-estimation.ts`). Those coefficients are provisional (§9.4 Open
 * Item #5), so the window is deliberately generous rather than tight: it is a
 * runaway backstop, not a schedule. A slow-but-progressing Import should
 * finish, not be interrupted.
 */
import {
  estimateExportTimeMinutes,
  estimateImportTimeMinutes,
  estimateS3TransferTimeMinutes,
} from '../assessment-workflows/oracle/export-time-estimation.js';

export const POLL_INTERVAL_MS = 10_000;

/**
 * Floor for every derived window. Below this the estimate stops being useful:
 * a small dump's runtime is dominated by fixed costs (job setup, metadata,
 * index rebuilds) that do not scale with size, and 360 attempts is the value
 * every step used before this existed — so keeping it as the floor means no
 * migration that used to fit now stops fitting.
 */
export const MIN_POLL_ATTEMPTS = 360; // 1 hour at the default interval

/**
 * Ceiling. A step that has made no progress in 12 hours has hit something the
 * window cannot fix, and an unbounded loop would hold the async task open
 * indefinitely with nothing reporting why.
 */
export const MAX_POLL_ATTEMPTS_CAP = 4320; // 12 hours at the default interval

/**
 * Multiplier on the estimate. The coefficients are provisional and describe a
 * throughput MAT has not measured on the customer's hardware, so a window set
 * to exactly the estimate would time out on roughly half of all runs by
 * construction.
 */
const SAFETY_FACTOR = 4;

function attemptsForMinutes(minutes: number): number {
  const attempts = Math.ceil((minutes * 60_000) / POLL_INTERVAL_MS);
  return Math.min(MAX_POLL_ATTEMPTS_CAP, Math.max(MIN_POLL_ATTEMPTS, attempts));
}

/**
 * Poll attempts for a DataPump *Import*, sized from the dump.
 *
 * `dumpSizeBytes` comes from S3's own `HeadObject` on the uploaded .dmp, not
 * from the inventory's `storageUsedGb`: the inventory figure is
 * discovery/CSV data an operator can edit, and by Import time the actual
 * artifact is sitting in the bucket. Falls back to the floor when the size is
 * unavailable, so a missing ContentLength degrades to the previous behaviour
 * rather than to no window at all.
 */
export function importPollAttempts(dumpSizeBytes: number | undefined): number {
  if (dumpSizeBytes === undefined || dumpSizeBytes <= 0) {
    return MIN_POLL_ATTEMPTS;
  }
  const dumpSizeGb = dumpSizeBytes / 1024 ** 3;
  return attemptsForMinutes(
    estimateImportTimeMinutes(dumpSizeGb) * SAFETY_FACTOR,
  );
}

/**
 * Poll attempts for a DataPump *Export*, sized from the Source's reported used
 * storage (`storageUsedGb`) — the dump does not exist yet, so there is nothing
 * to measure. That figure is an upper bound on the dump anyway, since DataPump
 * writes less than the segments it reads.
 */
export function exportPollAttempts(storageUsedGb: number | undefined): number {
  if (storageUsedGb === undefined || storageUsedGb <= 0) {
    return MIN_POLL_ATTEMPTS;
  }
  return attemptsForMinutes(
    estimateExportTimeMinutes(storageUsedGb) * SAFETY_FACTOR,
  );
}

/**
 * Poll attempts for Route B's `rdsadmin_s3_tasks.download_from_s3` — a pure
 * S3-to-EBS copy, so it uses the transfer coefficient rather than the
 * DataPump one.
 */
export function s3DownloadPollAttempts(
  dumpSizeBytes: number | undefined,
): number {
  if (dumpSizeBytes === undefined || dumpSizeBytes <= 0) {
    return MIN_POLL_ATTEMPTS;
  }
  const dumpSizeGb = dumpSizeBytes / 1024 ** 3;
  return attemptsForMinutes(
    estimateS3TransferTimeMinutes(dumpSizeGb) * SAFETY_FACTOR,
  );
}

const MS_PER_HOUR = 3_600_000;

export function pollWindowHours(attempts: number): string {
  return ((attempts * POLL_INTERVAL_MS) / MS_PER_HOUR).toFixed(1);
}

/**
 * The message a step emits when it runs out of window. Spelled out here
 * because the previous wording ("did not complete within the polling window")
 * reads as "the job failed", and acting on that reading is what damages the
 * Target: DataPump is still running server-side, and re-running a
 * non-idempotent Import on top of a live one is worse than waiting.
 */
export function pollWindowExhaustedMessage(params: {
  what: string;
  attempts: number;
  advice: string;
  /** The caller went on to stop the job (Export, which starts over on a
   * retry anyway), so the message must not say it is still running. */
  stopAttempted?: boolean;
}): string {
  const hours = pollWindowHours(params.attempts);
  const state = params.stopAttempted
    ? `It had not failed: it was most likely still working when the window ran out, so MAT tried to stop it, because a retry starts it over and nothing would use what it went on to produce. `
    : `This is a timeout in MAT's observation, NOT a report that the job failed — ` +
      `DBMS_DATAPUMP runs in its own server session and is very likely still working. `;
  return (
    `${params.what} did not reach a terminal state within MAT's ${hours}h polling window. ` +
    state +
    params.advice
  );
}

/**
 * Consecutive polls a DataPump job may sit IDLING with no worker before MAT
 * stops it — 5 minutes. A worker that hits a full DATA_PUMP_DIR leaves the job
 * IDLING instead of failing it, and it stays there holding its partial dump.
 */
export const IDLE_STOP_POLLS = Math.ceil((5 * 60_000) / POLL_INTERVAL_MS);

/** The poll counts toward IDLE_STOP_POLLS: IDLING with only the master left. */
export function isStalledIdle(
  state: string,
  workers: number | undefined,
): boolean {
  return state === 'IDLING' && workers !== undefined && workers <= 1;
}

/** How long one status query may take before MAT counts the poll as lost. */
export const STATUS_QUERY_TIMEOUT_MS = 60_000;

/**
 * How long the Export's start call (OPEN through START_JOB and DETACH) may take.
 * It returns in seconds; a resumable quota wait in the master-table build held
 * it 6.5 minutes in a measurement, and DataPump arms that wait for 2 hours. Not
 * measured beyond that one case.
 */
export const EXPORT_START_TIMEOUT_MS = 5 * 60_000;

/**
 * Consecutive lost polls before MAT gives up. A database waiting on a
 * resumable space or quota problem blocks GET_STATUS itself, and sqlplus has no
 * timeout of its own, so without this the task would hang with no message.
 */
export const MAX_LOST_POLLS = 5;

export function isStatusQueryTimeout(err: unknown): boolean {
  return err instanceof Error && /sqlplus timed out/.test(err.message);
}

export function lostPollsMessage(params: {
  what: string;
  advice: string;
}): string {
  return (
    `MAT's status query for ${params.what} did not answer within ${STATUS_QUERY_TIMEOUT_MS / 1000}s, ${MAX_LOST_POLLS} times in a row. ` +
    `The job may still be running: a database waiting on a resumable space or quota problem blocks this query. ` +
    params.advice
  );
}
