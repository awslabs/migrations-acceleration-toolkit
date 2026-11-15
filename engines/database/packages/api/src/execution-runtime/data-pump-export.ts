/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  runSqlInline,
  buildConnectString,
} from '../oracle-collector/sqlplus-executor.js';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import {
  loadExecutionSettings,
  loadOrCreateExternalId,
} from '../procedures/inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import type { IDataPumpExportOutput } from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import { assumeExecutorRole } from './executor-credentials.js';
import { missingTargetAccountError } from './executor-role.js';
import { getOracleSourceDbSecret } from './source-db-secret.js';
import {
  resolveMigrationSchemas,
  resolveTargetOracleVersion,
} from './resolve-record.js';
import {
  EXPORT_START_TIMEOUT_MS,
  IDLE_STOP_POLLS,
  MAX_LOST_POLLS,
  MIN_POLL_ATTEMPTS,
  POLL_INTERVAL_MS,
  STATUS_QUERY_TIMEOUT_MS,
  exportPollAttempts,
  isStalledIdle,
  isStatusQueryTimeout,
  lostPollsMessage,
  pollWindowExhaustedMessage,
} from './poll-window.js';
import {
  buildComputeSha256Sql,
  buildDumpFileName,
  buildExportSql,
  buildExportUserReadinessSql,
  buildJobName,
  buildQueryCurrentScnSql,
  buildReadExportLogSql,
  buildStatusCheckSql,
  parseExportUserReadiness,
  parseJobState,
  parseJobWorkers,
  parseLogOutcome,
  parseScnFromOutput,
  parseSha256FromOutput,
} from './datapump-plsql-templates.js';
import { saveExportScn } from './scn-store.js';
import { awsClientConfig } from './aws-client-config.js';
import {
  stopStalledJob,
  stopNotConfirmed,
  type StopOutcome,
} from './stop-stalled-job.js';
import { landingBucketName } from './landing-bucket.js';
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import { sleep } from '../utils/sleep.js';
import { formatSqlErrors } from '../utils/errors.js';

/**
 * Poll DBMS_DATAPUMP.GET_STATUS until the Export job reaches a terminal
 * state (§6.4.1 B1). DataPump jobs run in their own session once STARTed, so
 * this is a separate connection from the one that issued the export.
 *
 * `NOT RUNNING` is not treated as a failure on its own: DataPump tears the
 * job down the moment it completes, so a job that finishes inside one poll
 * interval is unattachable by the time the next GET_STATUS runs and reports
 * exactly the same state as a job that never started. The log file DataPump
 * leaves in DATA_PUMP_DIR distinguishes the two, so it is consulted before
 * failing the task.
 *
 * `maxAttempts` is sized from the Source's data volume by the caller (see
 * poll-window.ts) and defaults to the floor, which is the flat one-hour window
 * this used before I-7.
 */
async function pollExportJob(
  connectString: string,
  jobName: string,
  maxAttempts: number = MIN_POLL_ATTEMPTS,
): Promise<void> {
  let idlePolls = 0;
  let lostPolls = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let result;
    try {
      result = await runSqlInline(connectString, buildStatusCheckSql(jobName), {
        timeout: STATUS_QUERY_TIMEOUT_MS,
      });
    } catch (err) {
      if (!isStatusQueryTimeout(err)) throw err;
      if (++lostPolls >= MAX_LOST_POLLS) {
        // Stopped here, inside the Source host's slot: a job left running would
        // keep filling DATA_PUMP_DIR for the next Export on the host.
        const stop = await stopStalledJob(connectString, jobName);
        throw new Error(
          lostPollsMessage({
            what: `DataPump Export job ${jobName}`,
            advice:
              `${stopSentence(jobName, stop)} ` +
              `Check dba_resumable on the source, fix what it reports (often the export user's tablespace quota), then retry. ` +
              rerunSentence(stop),
          }),
        );
      }
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    lostPolls = 0;
    const state = parseJobState(result.stdout);
    if (state === 'COMPLETED') return;
    if (state === 'STOPPED' || state === 'NOT RUNNING') {
      // Bounded like the status query: NOT RUNNING is also what a Source that
      // has just stopped answering looks like, and this runs inside the host's
      // slot. The job is already gone, so there is nothing to stop.
      let logResult;
      try {
        logResult = await runSqlInline(
          connectString,
          buildReadExportLogSql(`${jobName}.log`),
          { timeout: STATUS_QUERY_TIMEOUT_MS },
        );
      } catch (err) {
        if (!isStatusQueryTimeout(err)) throw err;
        throw new Error(
          `DataPump Export job ${jobName} is no longer running (state: ${state}), and MAT could not read ${jobName}.log ` +
            `in DATA_PUMP_DIR within ${STATUS_QUERY_TIMEOUT_MS / 1000}s to tell whether it completed. ` +
            `Check that the Source database is responsive and read the log there; Export is safe to re-run.`,
        );
      }
      const outcome = parseLogOutcome(logResult.stdout);
      if (outcome === 'COMPLETED') return;
      throw new Error(
        `DataPump Export job ${jobName} did not complete (state: ${state}, log: ${outcome}): ${result.stdout || result.stderr}`,
      );
    }
    idlePolls = isStalledIdle(state, parseJobWorkers(result.stdout))
      ? idlePolls + 1
      : 0;
    if (idlePolls >= IDLE_STOP_POLLS) {
      const stop = await stopStalledJob(connectString, jobName);
      throw new Error(
        `DataPump Export job ${jobName} stopped working: it sat IDLING with no worker for 5 minutes. ` +
          `${stopSentence(jobName, stop)} ` +
          `The usual cause is DATA_PUMP_DIR running out of space — the job's log is then empty, and the ORA-27072 "No space left on device" appears only in the Data Pump worker trace files on the database server. ` +
          `Check free space with df on the path from SELECT directory_path FROM dba_directories WHERE directory_name = 'DATA_PUMP_DIR', free or extend it, then retry. ` +
          `The dumps of databases whose export succeeded stay on that disk until MAT loads them into the target, so count them in. ` +
          rerunSentence(stop),
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  // A retry starts the Export over (buildExportSql drops a same-named job), so
  // nothing uses what this job would still produce; stopping it inside the
  // slot keeps it from filling DATA_PUMP_DIR for the next Export on the host.
  const stop = await stopStalledJob(connectString, jobName);
  throw new Error(
    pollWindowExhaustedMessage({
      what: `DataPump Export job ${jobName}`,
      attempts: maxAttempts,
      stopAttempted: true,
      advice:
        `${stopSentence(jobName, stop)} ` +
        `Read ${jobName}.log in DATA_PUMP_DIR for how far it got. Unlike Import, Export starts over ` +
        `on a retry — buildExportSql drops any prior job of the same name and passes reusefile so ` +
        `the .dmp is overwritten. ` +
        rerunSentence(stop),
    }),
  );
}

/** What MAT did to a job it gave up on, for the failure message. */
function stopSentence(jobName: string, stop: StopOutcome): string {
  return stop.outcome === 'stopped'
    ? `MAT stopped it, which also removed its partial dump.`
    : stopNotConfirmed(jobName, stop);
}

function rerunSentence(stop: StopOutcome): string {
  return stop.outcome === 'stopped'
    ? `Export is safe to re-run.`
    : `Export is safe to re-run once the job is gone.`;
}

/**
 * Refuse to start the Export when the export user cannot run one, naming the
 * privilege that is missing (§6.4.1 B1).
 *
 * ORA-31626 is the reason this exists: without a tablespace quota,
 * DBMS_DATAPUMP.OPEN cannot create the job's master table and reports only
 * `ORA-31626: job does not exist` — a message that names nothing an operator
 * could act on, and that reads far more like a MAT bug than like a missing
 * GRANT. See buildExportUserReadinessSql for the measurement.
 *
 * Unlike Import's assertTargetSchemasImportable, a probe that does not report
 * cleanly is *not* fatal here. The two checks guard different things: there,
 * not knowing the Target's state is not the same as knowing it is empty, and
 * guessing wrong destroys data. Here the very next statement is the OPEN that
 * would have failed anyway, so a check that malfunctions costs a worse error
 * message and nothing else — while making it fatal would newly break Sources
 * where the Export works today.
 *
 * A probe that does not answer is fatal, though: the check returns in under a
 * second, so a Source that takes 60 s is one the next statement would wait on
 * too, and without the timeout the task would hang with no message. It runs
 * outside the host slot, so a host that does not answer fails all of its
 * databases within one timeout rather than two at a time, and a database that
 * hangs here delays no other one queued on the host.
 */
async function assertExportUserReady(
  connectString: string,
  migrationId: string,
): Promise<void> {
  let result;
  try {
    result = await runSqlInline(connectString, buildExportUserReadinessSql(), {
      timeout: STATUS_QUERY_TIMEOUT_MS,
    });
  } catch (err) {
    if (!isStatusQueryTimeout(err)) throw err;
    throw new Error(
      `The Source did not answer MAT's export-user check within ${STATUS_QUERY_TIMEOUT_MS / 1000}s before Export (migration ${migrationId}). ` +
        `Nothing was started on the Source. Check that the Source database is responsive, then retry.`,
    );
  }
  const readiness = parseExportUserReadiness(result.stdout);
  if (!readiness) return;

  const missing: string[] = [];
  if (!readiness.hasQuota) {
    missing.push(
      `no quota on its default tablespace ${readiness.defaultTablespace} ` +
        `(fix: ALTER USER ${readiness.username} QUOTA UNLIMITED ON ${readiness.defaultTablespace}) ` +
        `— DataPump creates this job's master table there, and without the quota ` +
        `DBMS_DATAPUMP.OPEN fails as a bare ORA-31626`,
    );
  }
  if (!readiness.hasCreateTable) {
    missing.push(
      `no CREATE TABLE privilege (fix: GRANT CREATE TABLE TO ${readiness.username}) ` +
        `— also required for the master table`,
    );
  }
  if (!readiness.hasDbmsCrypto) {
    missing.push(
      `no EXECUTE on SYS.DBMS_CRYPTO ` +
        `(fix: GRANT EXECUTE ON SYS.DBMS_CRYPTO TO ${readiness.username}) ` +
        `— needed for the .sha256 manifest after the Export, so this would fail ` +
        `at the very end instead of now`,
    );
  }
  if (missing.length === 0) return;

  throw new Error(
    `The Source export user ${readiness.username} cannot run a DataPump Export: ` +
      `${missing.join('; ')}. Fix these on the Source (the export-user step in "Stop the app and prepare the source DB" or "Keep the app up and log source changes") and retry — ` +
      `Export is safe to re-run.`,
  );
}

/**
 * a1DataPumpExport (§6.4.1 B1-B2), on both paths. Only a Hybrid wave reaches
 * it: with Hybrid data migration = No the wave takes the manual branch after
 * Deploy.
 *
 * The two paths differ in exactly one thing: Path B pins the Export to a
 * FLASHBACK_SCN so that DMS CDC (ab3StartDmsCdc) can pick up from precisely
 * the snapshot the dump was taken at, whereas Path A quiesces the Source
 * beforehand and so has no boundary to align and no CDC to start. That one
 * difference is `pathB` below; everything else — settings, credentials, the
 * Export itself, polling, the SHA-256 manifest, the S3 hand-off — is common,
 * which is why this used to be two ~85%-identical runners (runDataPumpExport
 * and runDataPumpExportScn) whose comments had already drifted apart.
 */
export async function runDataPumpExport(
  migrationId: string,
  record: IInventoryRecord,
  context: Pick<ExecutionRunContext, 'withSourceHost'> = {
    withSourceHost: (work) => work(),
  },
): Promise<IDataPumpExportOutput> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const projectName = sanitizeProjectName(record.dbIdentifier);
  const region = record.targetAWSRegion;
  const pathB = record.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS;
  // One job name for both paths, unique per database.
  const jobName = buildJobName('export', projectName, migrationId);
  const dumpFileName = buildDumpFileName(record.dbIdentifier, migrationId);

  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }

  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  const credentials = assumeExecutorRole(
    settings.targetAwsAccountId,
    projectName,
    externalId,
  );
  const sourceSecret = await getOracleSourceDbSecret(
    projectName,
    credentials,
    region,
  );
  const connectString = buildConnectString(
    sourceSecret.username,
    sourceSecret.password,
    sourceSecret.host,
    sourceSecret.port,
    sourceSecret.connectType,
    sourceSecret.connectValue,
  );

  await assertExportUserReady(connectString, migrationId);

  // The Export and the hash both read the whole dataset or dump on the Source,
  // so they share the host's limit with the other databases' Exports there.
  // The SCN is read inside too: a database that waited for room must not be
  // pinned to an SCN from before the wait, which the Source's undo may no
  // longer cover by the time its Export starts.
  const { scn, sha256 } = await context.withSourceHost(async () => {
    // Path B only: read the Source's CURRENT_SCN immediately before Export, so
    // the dump is a consistent snapshot at a known point and the same value can
    // become the DMS CdcStartPosition — CDC then resumes exactly where the
    // Export snapshot left off (§6.4.1 B1/C2).
    // The SCN read and the Export start are bounded: sqlplus has no timeout of
    // its own, and a call that hangs would hold the host's slot and stall every
    // other database queued on it. The SHA-256 below is not: it reads the whole
    // dump and takes as long as the data does.
    let scn: string | null = null;
    if (pathB) {
      let scnResult;
      try {
        scnResult = await runSqlInline(
          connectString,
          buildQueryCurrentScnSql(),
          { timeout: STATUS_QUERY_TIMEOUT_MS },
        );
      } catch (err) {
        if (!isStatusQueryTimeout(err)) throw err;
        throw new Error(
          `The Source did not answer MAT's CURRENT_SCN query within ${STATUS_QUERY_TIMEOUT_MS / 1000}s before Export (migration ${migrationId}). ` +
            `Nothing was started on the Source. Check that the Source database is responsive, then retry.`,
        );
      }
      scn = parseScnFromOutput(scnResult.stdout) ?? null;
      if (!scn) {
        throw new Error(
          `Could not read the Source's CURRENT_SCN before Export (migration ${migrationId})`,
        );
      }
    }

    const exportSql = buildExportSql({
      jobName,
      schemas: resolveMigrationSchemas(record),
      dumpFileName,
      targetVersion: resolveTargetOracleVersion(record),
      flashbackScn: scn ?? undefined,
    });
    let exportResult;
    try {
      exportResult = await runSqlInline(connectString, exportSql, {
        timeout: EXPORT_START_TIMEOUT_MS,
      });
    } catch (err) {
      if (!isStatusQueryTimeout(err)) throw err;
      // Killing sqlplus does not remove a job OPEN already created: it stays
      // on the Source, suspended, and would keep its master table and any
      // partial dump. Stopped here, inside the slot, like a job MAT gives up
      // on while polling.
      const stop = await stopStalledJob(connectString, jobName);
      throw new Error(
        `DataPump Export job ${jobName} did not start within ${EXPORT_START_TIMEOUT_MS / 60_000} minutes. ` +
          `${stopSentence(jobName, stop)} ` +
          `The usual cause is a resumable space or quota wait, which DataPump reports nowhere else: ` +
          `check dba_resumable on the source, fix what it reports (often the export user's tablespace quota), then retry. ` +
          rerunSentence(stop),
      );
    }
    if (exportResult.errors.length > 0) {
      // ORA-31626 gets an explanation appended: it is DataPump's generic wrapper
      // and says nothing about the master table it could not create, so on its own
      // it sends the reader looking at MAT rather than at the export user's
      // grants. assertExportUserReady above catches the usual cause, so reaching
      // here means the probe itself did not report — hence the pointer rather
      // than a verdict.
      const hint = exportResult.errors.some((e) => e.code === 'ORA-31626')
        ? ` ORA-31626 here means DBMS_DATAPUMP.OPEN could not create the job's master table. ` +
          `Check the export user's quota on its default tablespace and its CREATE TABLE ` +
          `privilege (the export-user step of the guidance); Oracle does not report either as the cause.`
        : '';
      throw new Error(
        `DataPump Export${scn ? ' (FLASHBACK_SCN)' : ''} failed to start: ${formatSqlErrors(exportResult.errors)}.${hint}`,
      );
    }

    // The window is sized from the Source's used storage rather than fixed at an
    // hour (I-7) — a production-sized Export overruns a flat window while the job
    // is still making progress server-side.
    await pollExportJob(
      connectString,
      jobName,
      exportPollAttempts(record.storageUsedGb),
    );

    const hashResult = await runSqlInline(
      connectString,
      buildComputeSha256Sql(dumpFileName),
    );
    const hash = parseSha256FromOutput(hashResult.stdout);
    if (!hash) {
      throw new Error(
        `Could not read the SHA-256 manifest for ${dumpFileName} after Export completed`,
      );
    }
    return { scn, sha256: hash };
  });

  // MAT itself writes the canonical manifest to S3 as soon as the Export
  // completes (§6.4.1 B1-B2 hand-off).
  const s3 = new S3Client(awsClientConfig(region, credentials));
  await s3.send(
    new PutObjectCommand({
      Bucket: landingBucketName(projectName, settings.targetAwsAccountId),
      Key: `${dumpFileName}.sha256`,
      Body: sha256,
    }),
  );

  // Path B only: persist the SCN so ab3StartDmsCdc can read it regardless of
  // which mode captured it (§6.4.1 C2's CdcStartPosition).
  if (scn) {
    await saveExportScn(migrationId, record.dbIdentifier, scn);
  }

  return {
    dmpFileName: dumpFileName,
    sha256Manifest: sha256,
    jobName,
    scn,
    completedAt: new Date().toISOString(),
  };
}
