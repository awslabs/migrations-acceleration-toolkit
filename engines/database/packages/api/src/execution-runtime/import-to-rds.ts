/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  buildConnectString,
  runSqlInline,
} from '../oracle-collector/sqlplus-executor.js';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import {
  loadExecutionSettings,
  loadOrCreateExternalId,
} from '../procedures/inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import type { IImportToRdsOutput } from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import { assumeExecutorRole } from './executor-credentials.js';
import { missingTargetAccountError } from './executor-role.js';
import { getOracleSourceDbSecret } from './source-db-secret.js';
import { readCfnStackOutputs } from './cfn-outputs.js';
import { getTargetDbSecret } from './target-db-secret.js';
import { buildTargetConnectString } from './target-connection.js';
import { assertTargetCredentialsUsable } from './target-auth-failure.js';
import { resolveMigrationSchemas } from './resolve-record.js';
import {
  readIdentityColumnStates,
  toIdentityColumn,
} from './identity-columns.js';
import { saveIdentityColumns } from './identity-column-store.js';
import {
  POLL_INTERVAL_MS,
  IDLE_STOP_POLLS,
  MAX_LOST_POLLS,
  STATUS_QUERY_TIMEOUT_MS,
  importPollAttempts,
  isStalledIdle,
  isStatusQueryTimeout,
  lostPollsMessage,
  pollWindowExhaustedMessage,
  s3DownloadPollAttempts,
} from './poll-window.js';
import {
  buildDownloadFromS3Sql,
  buildDumpFileInfoSql,
  buildDumpFileName,
  buildFremoveSql,
  parseFremoveOutcome,
  buildImportSql,
  buildJobName,
  buildRdsTaskStatusSql,
  buildReadImportErrorsSql,
  buildReadImportLogSql,
  buildStatusCheckSql,
  buildTargetSchemaStateSql,
  explainDumpVersionMismatch,
  parseDumpFileInfo,
  parseImportErrors,
  parseJobState,
  parseJobWorkers,
  parseLogOutcome,
  parseRdsTaskId,
  parseRdsTaskState,
  parseTargetSchemaState,
} from './datapump-plsql-templates.js';
import { awsClientConfig } from './aws-client-config.js';
import { stopStalledJob, stopNotConfirmed } from './stop-stalled-job.js';
import { landingBucketName } from './landing-bucket.js';
import { sleep } from '../utils/sleep.js';
import { errorMessage, formatSqlErrors } from '../utils/errors.js';

/**
 * Build the error for an Import that would not start, appending the dump
 * header's own account of why when it has one (§6.4.1 B3).
 *
 * The raw failure is usually `ORA-39001: invalid argument value`, which names
 * neither the argument nor the reason. Reading the header costs one extra
 * round-trip on a path that has already failed, and turns the most common cause
 * — a Source newer than the Target — from a multi-hour investigation into a
 * sentence. Any failure in the diagnostic itself is swallowed: it must never
 * mask the original Oracle error.
 */
async function describeImportStartFailure(
  connectString: string,
  errors: readonly { readonly code: string; readonly message: string }[],
  directoryName: string,
  dumpFileName: string,
): Promise<string> {
  const base = formatSqlErrors(errors);
  try {
    const probe = await runSqlInline(
      connectString,
      buildDumpFileInfoSql({ directoryName, dumpFileName }),
    );
    const explanation = explainDumpVersionMismatch(
      parseDumpFileInfo(probe.stdout),
    );
    if (explanation) return `${base} — ${explanation}`;
  } catch {
    // Diagnostics are best-effort; fall through to the raw Oracle error.
  }
  return base;
}

/**
 * Poll the Import job to a terminal state (§6.4.1 B3), consulting the job's log
 * before failing — the same reasoning as pollExportJob, which this deliberately
 * mirrors.
 *
 * `NOT RUNNING` cannot be read as failure on its own: DBMS_DATAPUMP drops the
 * job and its master table the moment it finishes, so a job that completes
 * inside one poll interval becomes unattachable and reports exactly the state a
 * job that never started reports. A schema-sized Import routinely finishes in
 * under the interval, so treating that as fatal fails the task *after the data
 * has already landed* — the worst possible outcome, since it invites a re-run of
 * a step that is explicitly not idempotent.
 *
 * `COMPLETED_WITH_ERRORS` is a success with a warning, not a failure. DataPump
 * reports it for per-object problems that do not affect the data, and the
 * routine one on an Oracle-to-RDS move is a source-only role in the dump's
 * ROLE_GRANT (`ORA-01924: role 'DB_DEVELOPER_ROLE' ... does not exist` — a 23c
 * role absent on 19c). Failing the task there would block a migration whose
 * rows all arrived; the errors are surfaced in the returned warnings instead so
 * Phase 9's validation stays the arbiter of correctness.
 */
async function pollImportJob(
  connectString: string,
  jobName: string,
  directoryName: string,
  maxAttempts: number,
): Promise<string[]> {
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
        throw new Error(
          lostPollsMessage({
            what: `DataPump Import job ${jobName}`,
            advice:
              `Check SELECT state FROM dba_datapump_jobs WHERE job_name = '${jobName}' and dba_resumable on the Target before touching anything. ` +
              `Do NOT re-run this task while the job is still there: Import is not idempotent.`,
          }),
        );
      }
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    lostPolls = 0;
    const state = parseJobState(result.stdout);
    if (state === 'COMPLETED') return [];
    if (state === 'STOPPED' || state === 'NOT RUNNING') {
      const logResult = await runSqlInline(
        connectString,
        buildReadImportLogSql({
          directoryName,
          logFileName: `${jobName}.log`,
        }),
      );
      const outcome = parseLogOutcome(logResult.stdout);
      if (outcome === 'COMPLETED') return [];
      if (outcome === 'COMPLETED_WITH_ERRORS') {
        const errorsResult = await runSqlInline(
          connectString,
          buildReadImportErrorsSql({
            directoryName,
            logFileName: `${jobName}.log`,
          }),
        );
        return parseImportErrors(errorsResult.stdout);
      }
      throw new Error(
        `DataPump Import job ${jobName} did not complete (state: ${state}, log: ${outcome}): ${result.stdout || result.stderr}`,
      );
    }
    idlePolls = isStalledIdle(state, parseJobWorkers(result.stdout))
      ? idlePolls + 1
      : 0;
    if (idlePolls >= IDLE_STOP_POLLS) {
      const stop = await stopStalledJob(connectString, jobName);
      throw new Error(
        `DataPump Import job ${jobName} stopped working: it sat IDLING with no worker for 5 minutes. ` +
          (stop.outcome === 'stopped'
            ? `MAT stopped it. `
            : `${stopNotConfirmed(jobName, stop)} Do NOT drop the Target schemas or re-run Import while the job is still there. `) +
          `A common cause is the Target running out of storage — check the RDS instance's FreeStorageSpace and extend it. ` +
          `The Target schemas are now partially loaded: ` +
          (stop.outcome === 'stopped' ? '' : 'once the job is gone, ') +
          `drop them (DROP USER … CASCADE) before re-running from Import.`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    pollWindowExhaustedMessage({
      what: `DataPump Import job ${jobName}`,
      attempts: maxAttempts,
      advice:
        `Check the job with ` +
        `SELECT state FROM dba_datapump_jobs WHERE job_name = '${jobName}' ` +
        `and read ${jobName}.log in ${directoryName} before touching anything. ` +
        `Do NOT re-run this task while the job is still there: Import is not idempotent, ` +
        `so a second Import over a partially loaded schema is worse than the wait. ` +
        `If the job really is gone and the schema is incomplete, drop the Target schema ` +
        `(DROP USER … CASCADE) and re-run from Import.`,
    }),
  );
}

async function pollRdsTask(
  connectString: string,
  taskId: string,
  maxAttempts: number,
): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await runSqlInline(
      connectString,
      buildRdsTaskStatusSql(taskId),
    );
    const state = parseRdsTaskState(result.stdout);
    if (state === 'SUCCESS') return;
    if (state === 'FAILED') {
      throw new Error(
        `S3->EBS download task ${taskId} failed: ${result.stdout || result.stderr}`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    pollWindowExhaustedMessage({
      what: `S3->EBS download task ${taskId}`,
      attempts: maxAttempts,
      advice:
        `Check it with ` +
        `SELECT * FROM TABLE(rdsadmin.rds_file_util.read_text_file('BDUMP', 'dbtask-${taskId}.log')). ` +
        `Unlike Import, this download IS safe to repeat once the task has finished — ` +
        `it overwrites the file in DATA_PUMP_DIR.`,
    }),
  );
}

/**
 * Refuse an Import whose Target already holds tables in the schemas being
 * imported (I-8).
 *
 * Failing here is the point: at `TABLE_EXISTS_ACTION = SKIP` the Import would
 * "succeed" while leaving the pre-existing tables untouched, so the Target ends
 * up a mixture of old and new rows with nothing in MAT's output distinguishing
 * it from a clean load. The error names the exact recovery, because there are
 * only two and both are destructive enough that MAT must not pick one on the
 * operator's behalf.
 *
 * A schema that exists but owns no tables is fine — that is a bare `CREATE USER`,
 * which is what DataPump wants. Any failure in the check itself is fatal rather
 * than swallowed: not knowing the Target's state is not the same as knowing it
 * is empty.
 */
async function assertTargetSchemasImportable(
  connectString: string,
  record: { dbIdentifier: string; migrationSchemas?: string[] },
): Promise<void> {
  const schemas = (record.migrationSchemas ?? [])
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (schemas.length === 0) return;

  const result = await runSqlInline(
    connectString,
    buildTargetSchemaStateSql(schemas),
  );
  const occupied = parseTargetSchemaState(result.stdout).filter(
    (s) => s.tableCount > 0,
  );
  if (occupied.length === 0) return;

  const detail = occupied
    .map((s) => `${s.schema} (${s.tableCount} table(s))`)
    .join(', ');
  throw new Error(
    `Target already has objects in the schema(s) being imported: ${detail}. ` +
      `This Import runs at TABLE_EXISTS_ACTION=SKIP, so it would leave those tables as they are and ` +
      `report success — the Target would end up holding a mix of old and new rows with nothing to show it. ` +
      `Either drop the Target schema(s) (DROP USER … CASCADE) for a clean load, or, if this is a deliberate ` +
      `re-run over a known-partial load, re-run Import with TABLE_EXISTS_ACTION=TRUNCATE. ` +
      `MAT does not choose between those: both destroy Target data.`,
  );
}

/**
 * a2ImportToRds (§6.4.1 B1-B2 manifest hand-off, then B3 Import). The
 * MAT-written manifest is already in S3 by the time this runs
 * (a1DataPumpExport's PutObject), so this step only needs to verify the
 * manifest exists and run the Import (§6.4.1 B3).
 */
/** Best-effort: a dump that cannot be removed costs disk, not the Import. */
async function removeSourceDump(
  projectName: string,
  credentials: ReturnType<typeof assumeExecutorRole>,
  region: string,
  dumpFileName: string,
): Promise<string | undefined> {
  try {
    const sourceSecret = await getOracleSourceDbSecret(
      projectName,
      credentials,
      region,
    );
    const sourceConnectString = buildConnectString(
      sourceSecret.username,
      sourceSecret.password,
      sourceSecret.host,
      sourceSecret.port,
      sourceSecret.connectType,
      sourceSecret.connectValue,
    );
    const result = await runSqlInline(
      sourceConnectString,
      buildFremoveSql(dumpFileName),
      { timeout: STATUS_QUERY_TIMEOUT_MS },
    );
    const removal = parseFremoveOutcome(result.stdout);
    if (removal.outcome !== 'failed') return undefined;
    return `Could not remove ${dumpFileName} from the Source's DATA_PUMP_DIR (${removal.reason}); remove it by hand to free the disk.`;
  } catch (err) {
    return `Could not remove ${dumpFileName} from the Source's DATA_PUMP_DIR (${errorMessage(err)}); remove it by hand to free the disk.`;
  }
}

/**
 * Records each identity column's kind as the Import left it (identity-columns
 * .ts), for "Compare source and target data" to set back after CDC. Right
 * after the Import is the one point where the Target is known to show the
 * Source's kinds: the Import requires empty schemas, so every run recreates
 * the tables.
 *
 * A failure here is a warning, not a failure of the task. The data is already
 * loaded, and a failed Import cannot simply be re-run over it. For DataPump +
 * DMS, "Start syncing changes to the target" records the kinds itself when
 * this record is missing, before it changes them; for DataPump only, the
 * comparison then skips the check against the record.
 */
async function recordIdentityColumns(
  migrationId: string,
  record: IInventoryRecord,
  connectString: string,
): Promise<string | undefined> {
  try {
    const states = await readIdentityColumnStates(
      connectString,
      resolveMigrationSchemas(record),
    );
    await saveIdentityColumns(
      migrationId,
      record.dbIdentifier,
      states.map(toIdentityColumn),
    );
    return undefined;
  } catch (error) {
    return (
      `Could not record the identity columns' kinds after the Import (${errorMessage(error)}). The data is loaded. With DataPump + DMS, "Start syncing changes to the target" records them before it ` +
      'changes them; with DataPump only, "Compare source and target data" does not check them against a record.'
    );
  }
}

export async function runImportToRds(
  migrationId: string,
  record: IInventoryRecord,
  context: Pick<ExecutionRunContext, 'markImportStarted'> = {
    markImportStarted: async () => {},
  },
): Promise<IImportToRdsOutput> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const projectName = sanitizeProjectName(record.dbIdentifier);

  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }
  const region = record.targetAWSRegion;
  const jobName = buildJobName('import', projectName, migrationId);
  const dumpFileName = buildDumpFileName(record.dbIdentifier, migrationId);
  const bucketName = landingBucketName(
    projectName,
    settings.targetAwsAccountId,
  );

  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  const credentials = assumeExecutorRole(
    settings.targetAwsAccountId,
    projectName,
    externalId,
  );

  // Manifest verification (§6.4.1 B1-B2 hand-off): a1DataPumpExport's
  // PutObject leaves a `<dmpFileName>.sha256` object in S3 before this task
  // runs. The hash itself is always computed
  // in-session on the Source/Target (DBMS_CRYPTO.HASH) — MAT only confirms
  // the manifest and the .dmp both exist before spending time on Import.
  const s3 = new S3Client(awsClientConfig(region, credentials));
  // A HEAD response has no body, so the SDK cannot read S3's error code and a
  // missing object surfaces as `NotFound: UnknownError`. Say what is missing.
  const dumpHead = await s3
    .send(new HeadObjectCommand({ Bucket: bucketName, Key: dumpFileName }))
    .catch((error: unknown) => {
      const { name, $metadata } = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (name === 'NotFound' || $metadata?.httpStatusCode === 404) {
        throw new Error(
          `No dump file at s3://${bucketName}/${dumpFileName}. The Export must leave it there under exactly ` +
            `this name: check that "Copy the source data to a file" completed.`,
        );
      }
      throw error;
    });
  // The .dmp's real size, used to size the polling windows below (I-7). Taken
  // from the object rather than the inventory's storageUsedGb because by this
  // point the artifact itself exists, and storageUsedGb is operator-editable
  // discovery data.
  const dumpSizeBytes = dumpHead.ContentLength;
  const manifestResponse = await s3.send(
    new GetObjectCommand({ Bucket: bucketName, Key: `${dumpFileName}.sha256` }),
  );
  const manifestBody = await manifestResponse.Body?.transformToString();
  if (!manifestBody) {
    throw new Error(
      `Manifest ${dumpFileName}.sha256 is missing or empty in s3://${bucketName} — cannot verify the uploaded .dmp before Import.`,
    );
  }

  const targetSecret = await getTargetDbSecret(
    projectName,
    credentials,
    region,
  );
  const rdsOutputs = await readCfnStackOutputs(
    `${projectName}-rds`,
    credentials,
    region,
  );
  const connectString = buildTargetConnectString(targetSecret, rdsOutputs);

  // I-23: the secret and the instance's master password are kept in step by
  // nothing after the stack's first deploy, and a split between them is only
  // observable at connect time. Checked here so it is reported as a credential
  // problem, rather than as an ORA-01017 emitted by whichever DataPump or
  // rdsadmin call happens to run first.
  await assertTargetCredentialsUsable({
    connectString,
    projectName,
    endpointAddress: rdsOutputs.EndpointAddress,
    credentials,
    region,
  });

  // I-8: this Import runs at DataPump's default TABLE_EXISTS_ACTION (SKIP),
  // which assumes an empty Target. That assumption was previously nowhere in
  // the code, and violating it does not fail the task — DataPump reports the
  // collisions as per-object ORA-39151 and exits COMPLETED_WITH_ERRORS, which
  // MAT treats as success because that same status is routinely benign. So the
  // check has to happen before the job starts.
  await assertTargetSchemasImportable(connectString, record);

  const downloadResult = await runSqlInline(
    connectString,
    buildDownloadFromS3Sql({
      bucketName,
      s3Prefix: dumpFileName,
      directoryName: 'DATA_PUMP_DIR',
    }),
  );
  const taskId = parseRdsTaskId(downloadResult.stdout);
  if (!taskId) {
    throw new Error(
      `Could not read the rdsadmin_s3_tasks task id from: ${downloadResult.stdout}`,
    );
  }
  await pollRdsTask(
    connectString,
    taskId,
    s3DownloadPollAttempts(dumpSizeBytes),
  );

  // From here a failure may leave the Target partly loaded.
  await context.markImportStarted();
  const importResult = await runSqlInline(
    connectString,
    buildImportSql({
      jobName,
      directoryName: 'DATA_PUMP_DIR',
      dumpFileName,
    }),
  );
  if (importResult.errors.length > 0) {
    throw new Error(
      `DataPump Import failed to start: ${await describeImportStartFailure(
        connectString,
        importResult.errors,
        'DATA_PUMP_DIR',
        dumpFileName,
      )}`,
    );
  }
  // Per-object Import errors that did not stop the job (see pollImportJob).
  const warnings = await pollImportJob(
    connectString,
    jobName,
    'DATA_PUMP_DIR',
    importPollAttempts(dumpSizeBytes),
  );
  // download_from_s3 copies every object under the dump's key as prefix, so the
  // manifest arrives alongside the .dmp. The Import's own log is left for
  // anyone looking into the run afterwards.
  await runSqlInline(connectString, buildFremoveSql(dumpFileName));
  await runSqlInline(connectString, buildFremoveSql(`${dumpFileName}.sha256`));

  const allWarnings = [...warnings];
  const identityWarning = await recordIdentityColumns(
    migrationId,
    record,
    connectString,
  );
  if (identityWarning) allWarnings.push(identityWarning);
  // Once imported, the Source dump just holds disk that the next Export on
  // the same host needs.
  const warning = await removeSourceDump(
    projectName,
    credentials,
    region,
    dumpFileName,
  );
  if (warning) allWarnings.push(warning);
  return {
    jobName,
    s3DownloadTaskId: taskId,
    importedAt: new Date().toISOString(),
    ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
  };
}
