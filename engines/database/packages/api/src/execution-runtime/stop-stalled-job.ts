/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { runSqlInline } from '../oracle-collector/sqlplus-executor.js';
import {
  buildJobPresenceSql,
  buildStopJobSql,
  parseJobPresence,
} from './datapump-plsql-templates.js';
import { STATUS_QUERY_TIMEOUT_MS } from './poll-window.js';
import { sleep } from '../utils/sleep.js';

/**
 * What became of a stalled DataPump job MAT tried to stop.
 * - `stopped`: its row is gone from user_datapump_jobs (STOP_JOB without
 *   keeping the master table removes the job).
 * - `still-there`: it still answers, in `state`; the stop did not take.
 * - `unknown`: the check failed or did not answer in time.
 */
export type StopOutcome =
  | { outcome: 'stopped' }
  | { outcome: 'still-there'; state: string }
  | { outcome: 'unknown' };

/** Re-checks after the stop: STOP_JOB(immediate) can leave the row for a
 * moment (STOP PENDING) before the job and its master table go. */
const PRESENCE_CHECKS = 3;
const PRESENCE_CHECK_INTERVAL_MS = 5_000;

/**
 * Stop `jobName` and check that it is gone. buildStopJobSql swallows every
 * exception (a job already gone needs no stopping), so its own result says
 * nothing. The check is the job owner's user_datapump_jobs: `stopped` only
 * when the job's row is gone. A row still there is `still-there`; a check that
 * errors or does not answer is `unknown`, never `stopped`. Every call is bounded
 * by STATUS_QUERY_TIMEOUT_MS: the database a job stalls on can block ATTACH too,
 * and sqlplus has no timeout of its own.
 */
export async function stopStalledJob(
  connectString: string,
  jobName: string,
): Promise<StopOutcome> {
  try {
    await runSqlInline(connectString, buildStopJobSql(jobName), {
      timeout: STATUS_QUERY_TIMEOUT_MS,
    });
  } catch {
    // Timed out: the check below still says whether the job went.
  }
  let last: StopOutcome = { outcome: 'unknown' };
  for (let check = 0; check < PRESENCE_CHECKS; check++) {
    if (check > 0) await sleep(PRESENCE_CHECK_INTERVAL_MS);
    let presence: ReturnType<typeof parseJobPresence>;
    try {
      const result = await runSqlInline(
        connectString,
        buildJobPresenceSql(jobName),
        { timeout: STATUS_QUERY_TIMEOUT_MS },
      );
      presence = parseJobPresence(result.stdout);
    } catch {
      presence = { presence: 'unknown' };
    }
    if (presence.presence === 'absent') return { outcome: 'stopped' };
    last =
      presence.presence === 'present'
        ? { outcome: 'still-there', state: presence.state }
        : { outcome: 'unknown' };
  }
  return last;
}

/** The sentence telling the operator what MAT could not do, for a job that
 * did not stop. */
export function stopNotConfirmed(jobName: string, result: StopOutcome): string {
  const seen =
    result.outcome === 'still-there'
      ? `it still reports ${result.state}`
      : 'MAT could not read the job list in time';
  return (
    `MAT tried to stop it, but could not confirm that it stopped (${seen}). ` +
    `Check SELECT state FROM dba_datapump_jobs WHERE job_name = '${jobName}'; if it is still there, ` +
    `stop it with DBMS_DATAPUMP.ATTACH('${jobName}') and DBMS_DATAPUMP.STOP_JOB(h, 1, 0) before doing anything else.`
  );
}
