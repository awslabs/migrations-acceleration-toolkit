/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  DatabaseMigrationServiceClient,
  DescribeConnectionsCommand,
  DescribeEndpointsCommand,
  DescribeReplicationInstancesCommand,
  DescribeReplicationTasksCommand,
  ModifyEndpointCommand,
  StartReplicationTaskCommand,
  StopReplicationTaskCommand,
  type ReplicationTask,
} from '@aws-sdk/client-database-migration-service';
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import {
  loadExecutionSettings,
  loadOrCreateExternalId,
} from '../procedures/inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import type { IDmsCdcOutput } from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { assumeExecutorRole } from './executor-credentials.js';
import { missingTargetAccountError } from './executor-role.js';
import { readCfnStackOutputs } from './cfn-outputs.js';
import {
  migrationStackName,
  migrationSyncStackName,
} from './project-scoped-names.js';
import { loadExportScn } from './scn-store.js';
import { awsClientConfig } from './aws-client-config.js';
import { getOracleSourceDbSecret } from './source-db-secret.js';
import { getTargetDbSecret } from './target-db-secret.js';
import { buildTargetConnectString } from './target-connection.js';
import { assertTargetCredentialsUsable } from './target-auth-failure.js';
import { resolveMigrationSchemas } from './resolve-record.js';
import {
  openIdentityColumns,
  readIdentityColumnStates,
  toIdentityColumn,
} from './identity-columns.js';
import {
  loadIdentityColumns,
  saveIdentityColumns,
} from './identity-column-store.js';
import { sleep } from '../utils/sleep.js';

const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_ATTEMPTS = 360; // 1 hour at the default interval

/** Single-task DescribeReplicationTasks — the ARN filter is the only way to
 * address one task, since the API takes filters rather than an ARN argument. */
async function describeReplicationTask(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<ReplicationTask | undefined> {
  const result = await client.send(
    new DescribeReplicationTasksCommand({
      Filters: [{ Name: 'replication-task-arn', Values: [taskArn] }],
    }),
  );
  return result.ReplicationTasks?.[0];
}

/**
 * True when `scn` is a strictly later Oracle SCN than the position DMS was
 * last asked to start from.
 *
 * `CdcStartPosition` is a polymorphic field — DMS accepts an SCN/LSN, a
 * timestamp, or an opaque `checkpoint:V1#…` string in it — so the comparison
 * is only meaningful when both sides are plain decimal integers. Anything
 * else (absent, timestamp, checkpoint) returns false, which keeps the
 * caller on the conservative branch rather than guessing an ordering.
 *
 * BigInt rather than Number because these are database counters, not
 * measurements: an SCN that exceeded 2^53 would compare wrong rather than
 * imprecisely, and the cost of being exact here is nil.
 */
function isScnNewerThan(
  scn: string,
  lastStartPosition: string | undefined,
): boolean {
  if (!lastStartPosition) return false;
  if (!/^\d+$/.test(scn) || !/^\d+$/.test(lastStartPosition)) return false;
  return BigInt(scn) > BigInt(lastStartPosition);
}

async function pollReplicationTaskRunning(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<void> {
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const status = (await describeReplicationTask(client, taskArn))?.Status;
    if (status === 'running') return;
    if (status === 'failed' || status === 'stopped') {
      throw new Error(
        `DMS replication task ${taskArn} did not reach 'running' (status: ${status})`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `DMS replication task ${taskArn} did not reach 'running' within the polling window`,
  );
}

/** Poll until the task reaches 'stopped' — AF1's stop at cutover. */
export async function pollReplicationTaskStopped(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<void> {
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const status = (await describeReplicationTask(client, taskArn))?.Status;
    if (status === 'stopped') return;
    if (status === 'failed') {
      throw new Error(
        `DMS replication task ${taskArn} did not reach 'stopped' (status: ${status})`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `DMS replication task ${taskArn} did not reach 'stopped' within the polling window`,
  );
}

/** The DMS task the project's migration-sync stack created. */
async function readReplicationTaskArn(
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<string> {
  const stackName = migrationSyncStackName(projectName);
  const { ReplicationTaskArn } = await readCfnStackOutputs(
    stackName,
    credentials,
    region,
  );
  if (!ReplicationTaskArn) {
    throw new Error(
      `ReplicationTaskArn output missing from the ${stackName} stack`,
    );
  }
  return ReplicationTaskArn;
}

/**
 * Resolves the AssumeRole credentials, target region, and DMS
 * ReplicationTaskArn for a migration's DMS operations — the setup
 * every DMS-touching Async Task (ab3StartDmsCdc, aq7ReadinessEval, af1FinalCdcWait)
 * needs before it can call the DMS API.
 */
export async function resolveDmsTaskContext(
  migrationId: string,
  record: IInventoryRecord,
): Promise<{
  record: IInventoryRecord;
  region: string;
  credentials: AwsCredentialIdentityProvider;
  taskArn: string;
}> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const projectName = sanitizeProjectName(record.dbIdentifier);

  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }
  const region = record.targetAWSRegion;

  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  const credentials = assumeExecutorRole(
    settings.targetAwsAccountId,
    projectName,
    externalId,
  );

  const taskArn = await readReplicationTaskArn(
    projectName,
    credentials,
    region,
  );

  return { record, region, credentials, taskArn };
}

/** The DMS task statuses in which it may still write to the Target. */
const LIVE_TASK_STATUSES = new Set(['running', 'starting', 'stopping']);

/**
 * The database's DMS task when it may still be writing to the Target, or
 * undefined when it is not: stopped, failed, never started, or gone with its
 * `-migration-sync` stack. Read from DMS, not the roster, so a task stopped by hand
 * reads as stopped and one AB3 started before it failed reads as running.
 * Any other failure to read it is thrown: the caller cannot tell either way.
 */
export async function readLiveDmsTask(
  migrationId: string,
  record: IInventoryRecord,
): Promise<{ taskArn: string; status: string } | undefined> {
  let context: Awaited<ReturnType<typeof resolveDmsTaskContext>>;
  try {
    context = await resolveDmsTaskContext(migrationId, record);
  } catch (error) {
    // DescribeStacks answers a stack that is not there with a ValidationError.
    if (
      error instanceof Error &&
      error.name === 'ValidationError' &&
      /does not exist/.test(error.message)
    ) {
      return undefined;
    }
    throw error;
  }
  const client = new DatabaseMigrationServiceClient(
    awsClientConfig(context.region, context.credentials),
  );
  const status = (await describeReplicationTask(client, context.taskArn))
    ?.Status;
  return status && LIVE_TASK_STATUSES.has(status)
    ? { taskArn: context.taskArn, status }
    : undefined;
}

/**
 * The CloudWatch dimension values for ab3's output, so an operator can query
 * AWS/DMS without knowing that `ReplicationTaskIdentifier` there is the ARN's
 * last segment and not the task name `describe-replication-tasks` shows.
 *
 * Undefined when they cannot be resolved: by this point CDC is running, and a
 * value shown for convenience is no reason to fail the task.
 */
async function cloudWatchDimensionsFor(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
  task: Awaited<ReturnType<typeof describeReplicationTask>>,
): Promise<IDmsCdcOutput['cloudWatchDimensions']> {
  try {
    const ids = await resolveDmsTaskIdentifiers(client, taskArn, task);
    return {
      ReplicationInstanceIdentifier: ids.replicationInstanceIdentifier,
      ReplicationTaskIdentifier: ids.replicationTaskIdentifier,
    };
  } catch {
    return undefined;
  }
}

/**
 * Resolves the values of the two CloudWatch dimensions AWS/DMS task metrics
 * are published under (§6.5.1/§6.5.2), `ReplicationInstanceIdentifier` and
 * `ReplicationTaskIdentifier`, for a task ARN.
 *
 * Despite its name, the `ReplicationTaskIdentifier` dimension does NOT hold
 * the task's ReplicationTaskIdentifier (its name) — it holds the task's
 * resource ID, the last segment of its ARN. The two only coincide by
 * accident: the generated migration-sync stack sets `resourceIdentifier` but not
 * `replicationTaskIdentifier`, so CloudFormation names the task
 * `rt-replicationtask-…` while its ARN ends in `<project>-cdc-only`.
 * Querying with the name returns no data points at all, which reads as
 * "no lag data yet" and leaves F1's gate permanently shut.
 *
 * The instance dimension, by contrast, IS the instance's
 * ReplicationInstanceIdentifier — that needs a second call against the
 * task's ReplicationInstanceArn, since ReplicationTask carries the instance
 * ARN but not its identifier.
 */
export async function getDmsTaskIdentifiers(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<{
  replicationTaskIdentifier: string;
  replicationInstanceIdentifier: string;
}> {
  const task = await describeReplicationTask(client, taskArn);
  return resolveDmsTaskIdentifiers(client, taskArn, task);
}

/** getDmsTaskIdentifiers for a task the caller has already described, so
 * only the instance lookup costs a call. */
async function resolveDmsTaskIdentifiers(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
  task: Awaited<ReturnType<typeof describeReplicationTask>>,
): Promise<{
  replicationTaskIdentifier: string;
  replicationInstanceIdentifier: string;
}> {
  const replicationTaskIdentifier = taskResourceIdFromArn(taskArn);
  const replicationInstanceArn = task?.ReplicationInstanceArn;
  if (!task || !replicationTaskIdentifier || !replicationInstanceArn) {
    throw new Error(
      `Could not resolve identifiers for replication task ${taskArn}`,
    );
  }

  const instanceResult = await client.send(
    new DescribeReplicationInstancesCommand({
      Filters: [
        { Name: 'replication-instance-arn', Values: [replicationInstanceArn] },
      ],
    }),
  );
  const replicationInstanceIdentifier =
    instanceResult.ReplicationInstances?.[0]?.ReplicationInstanceIdentifier;
  if (!replicationInstanceIdentifier) {
    throw new Error(
      `Could not resolve replication instance identifier for ${replicationInstanceArn}`,
    );
  }

  return { replicationTaskIdentifier, replicationInstanceIdentifier };
}

/**
 * `arn:<partition>:dms:<region>:<account>:task:<resource-id>` → `<resource-id>`.
 * Null for anything that is not a DMS task ARN.
 */
function taskResourceIdFromArn(taskArn: string): string | null {
  const parts = taskArn.split(':');
  if (parts.length !== 7 || parts[2] !== 'dms' || parts[5] !== 'task') {
    return null;
  }
  return parts[6] || null;
}

/**
 * Make sure the CDC task is applying, for af1FinalCdcWait: its gate waits for
 * the applied SCN to reach the frozen SCN, which cannot happen on a stopped
 * task. A stopped task is resumed; anything else that is not running is left
 * alone and reported.
 *
 * The case this is for is an AF1 retry. A first AF1 can clear its gate, stop
 * the task, and still fail (the wait for `stopped` times out, say). Back at
 * UQ7Q the frozen SCN is taken again, higher than where the stopped task's
 * position sits, so the next AF1 would wait out its whole window. Resuming is
 * safe: `resume-processing` continues from DMS's own checkpoint, which is
 * where it had applied up to, so nothing is skipped. And if the application
 * was let back on between the two quiesces, resuming is also what carries
 * those writes to the Target before the gate can clear.
 *
 * A `failed` task is not resumed: its cause is unknown, and starting it again
 * would only hide it. Nor is a `stopped` one unless DMS says it stopped
 * normally: DMS also leaves a task `stopped` on an error, with a StopReason
 * such as "Last Error … Stop Reason FATAL_ERROR". A stop by MAT (AF1) or by
 * hand reads "Stop Reason NORMAL" (measured on an AF1-stopped task).
 */
export async function ensureDmsCdcRunning(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<{ resumed: boolean }> {
  let before = await describeReplicationTask(client, taskArn);
  const status = before?.Status;
  switch (status) {
    case 'running':
      return { resumed: false };
    case 'starting':
      await pollReplicationTaskRunning(client, taskArn);
      return { resumed: false };
    case 'stopping':
      await pollReplicationTaskStopped(client, taskArn);
      // The StopReason is the one this stop leaves, not the one from before.
      before = await describeReplicationTask(client, taskArn);
      break;
    case 'stopped':
      break;
    default:
      throw new Error(
        `DMS replication task ${taskArn} is '${status ?? 'missing'}', so it cannot apply the last changes and the cutover gate cannot clear. ` +
          (status === 'failed'
            ? `MAT does not restart a failed task: check its CloudWatch log group, fix the cause, resume it (aws dms start-replication-task --start-replication-task-type resume-processing), then re-run.`
            : `Wait for it to settle, or check it in the DMS console, then re-run.`),
      );
  }

  if (!before?.StopReason?.includes('Stop Reason NORMAL')) {
    throw new Error(
      `DMS replication task ${taskArn} is stopped, but not by a normal stop ` +
        `(stop reason: ${before?.StopReason || 'none recorded'}` +
        `${before?.LastFailureMessage ? `; last failure: ${before.LastFailureMessage}` : ''}), ` +
        `so MAT does not resume it and the cutover gate cannot clear. ` +
        `Check its CloudWatch log group, fix the cause, resume it (aws dms start-replication-task --start-replication-task-type resume-processing), then re-run.`,
    );
  }

  await client.send(
    new StartReplicationTaskCommand({
      ReplicationTaskArn: taskArn,
      StartReplicationTaskType: 'resume-processing',
    }),
  );
  await pollReplicationTaskRunning(client, taskArn);
  // A task that failed once and was recovered by hand keeps that failure
  // message; it is no reason to fail this resume.
  await confirmCdcStartedCleanly(
    client,
    taskArn,
    before?.LastFailureMessage ?? undefined,
  );
  return { resumed: true };
}

/**
 * What DMS reports about the replication task, for AF1's message when its gate
 * did not clear, or undefined when there is nothing to add (the task is
 * `running` with no failure recorded).
 *
 * ensureDmsCdcRunning tells a new failure from an old one by the message text,
 * since DMS keeps a task's last failure message after it recovers and gives it
 * no timestamp. A resume that fails with the very same text as before passes
 * that check, and a task that cannot read the redo (1022318) can stay `running`
 * while applying nothing. The gate then never clears, and without this the
 * message would put it down to the Source having had no commit.
 */
export async function describeCdcTaskForGate(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
): Promise<string | undefined> {
  const task = await describeReplicationTask(client, taskArn);
  const status = task?.Status ?? 'missing';
  const failure = task?.LastFailureMessage;
  if (status === 'running' && !failure) return undefined;
  return (
    `DMS reports the replication task as '${status}'` +
    `${task?.StopReason ? ` (stop reason: ${task.StopReason})` : ''}` +
    `${failure ? `, with this failure recorded (it may be from before this run): ${failure}` : ''}. ` +
    `A task that cannot read the redo it needs (error 1022318) can stay 'running' while applying nothing, ` +
    `so check the task's CloudWatch log group before waiting longer.`
  );
}

/**
 * Stop the DMS replication task — AF1, once the final-CDC gate clears.
 * Idempotent — a task already 'stopped' is treated as success.
 */
export async function stopDmsCdc(
  migrationId: string,
  record: IInventoryRecord,
): Promise<{ taskArn: string; stoppedAt: string }> {
  const { region, credentials, taskArn } = await resolveDmsTaskContext(
    migrationId,
    record,
  );
  const client = new DatabaseMigrationServiceClient(
    awsClientConfig(region, credentials),
  );

  const status = (await describeReplicationTask(client, taskArn))?.Status;
  if (status === 'stopped') {
    return { taskArn, stoppedAt: new Date().toISOString() };
  }

  // A task someone (or DMS itself) is already stopping is waited for, not
  // stopped again: DMS refuses a second stop with InvalidResourceStateFault
  // ("… is currently not running.") until the first one finishes. Before
  // this, that refusal failed AF1 after its gate had cleared.
  if (status !== 'stopping') {
    try {
      await client.send(
        new StopReplicationTaskCommand({ ReplicationTaskArn: taskArn }),
      );
    } catch (error) {
      if ((error as { name?: string }).name !== 'InvalidResourceStateFault') {
        throw error;
      }
      // The task left 'running' between the describe and the stop. Only a task
      // on its way down, or already down, counts as stopped.
      const now = (await describeReplicationTask(client, taskArn))?.Status;
      if (now !== 'stopping' && now !== 'stopped') throw error;
    }
  }
  await pollReplicationTaskStopped(client, taskArn);

  return { taskArn, stoppedAt: new Date().toISOString() };
}

/**
 * Number of confirmation polls after the task first reports `running`.
 *
 * Reaching `running` is not evidence that CDC works. A task whose start
 * position has aged out of the Source's archived logs answers
 * StartReplicationTask with success, transitions to `running`, and only then
 * discovers it cannot read the redo it was asked for:
 *
 *   Failed to add the REDO sequence 'xxxx' ... [1022318]
 *
 * Measured on a real Path B run: the workflow went green, `Status` stayed
 * `running`, and not one change was ever replayed. Three extra polls (~30s)
 * catch the task falling back out of `running` and surface any
 * LastFailureMessage/StopReason DMS has recorded by then, which is the
 * difference between a task that failed and a task MAT reported as started.
 */
const POST_START_CONFIRM_ATTEMPTS = 3;

/**
 * Re-checks a just-started task for the failure modes that only appear after
 * StartReplicationTask has already returned success. Throws rather than
 * warning: a CDC task that is not replaying is a failed migration step, and
 * reporting it as success is what let the measured run proceed to cutover
 * readiness on a dead task.
 */
async function confirmCdcStartedCleanly(
  client: DatabaseMigrationServiceClient,
  taskArn: string,
  /** LastFailureMessage as it stood before this start. DMS keeps a task's
   * last failure message after the task recovers, so only a message that is
   * new since then means this start failed. */
  failureBeforeStart?: string,
): Promise<void> {
  for (let attempt = 0; attempt < POST_START_CONFIRM_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);
    const task = await describeReplicationTask(client, taskArn);

    if (
      task?.LastFailureMessage &&
      task.LastFailureMessage !== failureBeforeStart
    ) {
      throw new Error(
        `DMS replication task ${taskArn} reported a failure immediately after starting: ${task.LastFailureMessage}. ` +
          `If this mentions a REDO sequence (error 1022318), the start position is no longer in the Source's archived logs — ` +
          `export and load the data again ("Export and import again") to move the CDC start point forward, and raise the archived-log retention set in "Keep the app up and log source changes".`,
      );
    }
    if (task?.Status !== 'running') {
      throw new Error(
        `DMS replication task ${taskArn} left 'running' right after starting (status: ${task?.Status}` +
          `${task?.StopReason ? `, stop reason: ${task.StopReason}` : ''}). ` +
          `Check the task's CloudWatch log group before re-running.`,
      );
    }
  }
}

/**
 * Points the DMS source endpoint at the database MAT's own Export connects to:
 * the Source DB secret's `connectValue` (Hybrid mode, Stage 3-8).
 *
 * The migration-sync stack creates the endpoint with `databaseName` set to the
 * inventory's `dbIdentifier`, which names the database uniquely but is not
 * always a service name — `ORCLCDB_PDB1` is the template's own example — and
 * DMS connects to it as one. The secret's `connectValue` is the PDB the
 * operator granted the export user in, which is the one DMS must read too, so
 * the operator enters nothing new. Written only when it differs, so a stack
 * whose role predates dms:ModifyEndpoint keeps working when the two agree.
 *
 * CloudFormation leaves the property alone afterwards: it only updates what the
 * template changes, and `dbIdentifier` does not. Drift detection does report
 * it.
 *
 * Returns the database name it wrote, or undefined when it left the endpoint
 * alone.
 */
async function pointSourceEndpointAtExportDatabase(
  client: DatabaseMigrationServiceClient,
  endpointArn: string,
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<string | undefined> {
  const { connectValue } = await getOracleSourceDbSecret(
    projectName,
    credentials,
    region,
  );
  const result = await client.send(
    new DescribeEndpointsCommand({
      Filters: [{ Name: 'endpoint-arn', Values: [endpointArn] }],
    }),
  );
  const current = result.Endpoints?.[0]?.DatabaseName;
  if (current === connectValue) return undefined;

  try {
    await client.send(
      new ModifyEndpointCommand({
        EndpointArn: endpointArn,
        DatabaseName: connectValue,
      }),
    );
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === 'AccessDeniedFault' || name === 'AccessDeniedException') {
      throw new Error(
        `MAT could not point the DMS source endpoint ${endpointArn} at '${connectValue}', the connectValue of ` +
          `${projectName}-source-db-credentials (it is '${current ?? ''}' now): MAT's role lacks dms:ModifyEndpoint. ` +
          `Regenerate the IaC and update the ${migrationStackName(projectName)} stack, or set it yourself with ` +
          `'aws dms modify-endpoint --endpoint-arn ${endpointArn} --database-name ${connectValue}', then retry.`,
      );
    }
    throw error;
  }
  return connectValue;
}

const CONNECTION_TEST_POLL_INTERVAL_MS = 5_000;
const CONNECTION_TEST_MAX_POLL_ATTEMPTS = 60; // 5 minutes

/**
 * Waits for the connection test DMS runs on its own after ModifyEndpoint.
 *
 * StartReplicationTask refuses to start while that test is still `testing`
 * (InvalidResourceStateFault, "Test connection … should be successful for
 * starting the replication task"), whether or not the test would pass —
 * measured with a Binary Reader PDB source: the start issued two
 * seconds after the modify was refused, and the test reached `successful` 28-32
 * seconds after it. A wrong service name took 60-66 seconds to reach `failed`
 * (ORA-12514). DescribeConnections already read `testing` 1.8 seconds after
 * the modify, never the previous result; the first read here waits one full
 * interval anyway.
 */
async function waitForSourceConnectionTest(
  client: DatabaseMigrationServiceClient,
  endpointArn: string,
  replicationInstanceArn: string | undefined,
  databaseName: string,
  projectName: string,
): Promise<void> {
  const filters = [{ Name: 'endpoint-arn', Values: [endpointArn] }];
  if (replicationInstanceArn) {
    filters.push({
      Name: 'replication-instance-arn',
      Values: [replicationInstanceArn],
    });
  }
  for (
    let attempt = 0;
    attempt < CONNECTION_TEST_MAX_POLL_ATTEMPTS;
    attempt++
  ) {
    await sleep(CONNECTION_TEST_POLL_INTERVAL_MS);
    let connection;
    try {
      const result = await client.send(
        new DescribeConnectionsCommand({ Filters: filters }),
      );
      connection = result.Connections?.[0];
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === 'AccessDeniedFault' || name === 'AccessDeniedException') {
        throw new Error(
          `MAT pointed the DMS source endpoint ${endpointArn} at '${databaseName}' but cannot tell when DMS has ` +
            `finished testing it: MAT's role lacks dms:DescribeConnections. Regenerate the IaC and update the ` +
            `${migrationStackName(projectName)} stack, then retry. The endpoint keeps the new name, so the retry starts CDC directly.`,
        );
      }
      throw error;
    }
    if (connection?.Status === 'successful') return;
    if (connection?.Status === 'failed') {
      throw new Error(
        `DMS could not connect to the source as '${databaseName}' (endpoint ${endpointArn}), the connectValue of ` +
          `${projectName}-source-db-credentials: ${connection.LastFailureMessage ?? 'no failure message'}`,
      );
    }
  }
  throw new Error(
    `DMS had not finished testing the source endpoint ${endpointArn} as '${databaseName}' within the polling ` +
      `window; CDC was not started.`,
  );
}

/**
 * Adds the connection test's own result to a StartReplicationTask refusal.
 *
 * DMS refuses to start a task whose endpoints have not passed a connection
 * test with InvalidResourceStateFault, "Test connection for replication
 * instance … and endpoint … should be successful for starting the replication
 * task" — which names neither the cause nor whether the test is still running.
 * One such cause is `Log Miner is not supported in Oracle PDB environment`,
 * readable only in DescribeConnections. Any other error, or a
 * DescribeConnections that itself fails, returns the original error.
 */
async function explainRefusedStart(
  client: DatabaseMigrationServiceClient,
  task: ReplicationTask | undefined,
  error: unknown,
): Promise<unknown> {
  if ((error as { name?: string }).name !== 'InvalidResourceStateFault') {
    return error;
  }
  const endpointArns = [
    task?.SourceEndpointArn,
    task?.TargetEndpointArn,
  ].filter((arn): arn is string => arn !== undefined);
  if (!task?.ReplicationInstanceArn || endpointArns.length === 0) return error;

  let connections;
  try {
    const result = await client.send(
      new DescribeConnectionsCommand({
        Filters: [
          {
            Name: 'replication-instance-arn',
            Values: [task.ReplicationInstanceArn],
          },
        ],
      }),
    );
    connections = result.Connections ?? [];
  } catch {
    return error;
  }
  const notPassed = connections.filter(
    (connection) =>
      connection.EndpointArn !== undefined &&
      endpointArns.includes(connection.EndpointArn) &&
      connection.Status !== 'successful',
  );
  if (notPassed.length === 0) return error;

  const details = notPassed.map((connection) => {
    const endpoint = connection.EndpointIdentifier ?? connection.EndpointArn;
    if (connection.Status === 'testing') {
      return `the connection test of ${endpoint} is still running; retry once it has finished`;
    }
    return (
      `the connection test of ${endpoint} is ${connection.Status ?? 'unknown'}: ` +
      (connection.LastFailureMessage ?? 'no failure message')
    );
  });
  return new Error(
    `DMS refused to start the replication task: ${details.join('; ')}. ` +
      `(${(error as Error).message})`,
  );
}

/**
 * ab3StartDmsCdc (§6.4.1 C2). Starts (or confirms) the DMS replication task
 * at the SCN captured during Export (a1DataPumpExport, through
 * scn-store.ts). Idempotent per design doc §6.4.1: a task already `running` is
 * treated as success without re-issuing StartReplicationTask (a running task
 * cannot be restarted at a different position without stopping it first, and
 * Stage 9's F1 cutover gate independently verifies CDC has caught up
 * regardless of start point) — but the output now says which position that
 * running task is actually replaying from, rather than echoing the requested
 * SCN as if it had been applied.
 */
/**
 * Sets every identity column on the Target to `GENERATED BY DEFAULT ON NULL`
 * before CDC starts (identity-columns.ts): CDC inserts the Source's ids, and a
 * `GENERATED ALWAYS` column refuses them with ORA-32795. Returns how many
 * columns were set.
 *
 * The columns' kinds must be on record before they change, because from then
 * on the Target no longer shows them, and "Compare source and target data"
 * sets them back from the record. a2ImportToRds records them; when it could
 * not, they are recorded here first — still the kinds the Import left, since
 * nothing before this step changes them. A record that exists is never
 * rewritten here: on a second run the Target already shows BY DEFAULT ON NULL.
 */
async function openIdentityColumnsForCdc(
  migrationId: string,
  record: IInventoryRecord,
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<number> {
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
  await assertTargetCredentialsUsable({
    connectString,
    projectName,
    endpointAddress: rdsOutputs.EndpointAddress,
    credentials,
    region,
  });

  let columns = await loadIdentityColumns(migrationId, record.dbIdentifier);
  if (columns === null) {
    columns = (
      await readIdentityColumnStates(
        connectString,
        resolveMigrationSchemas(record),
      )
    ).map(toIdentityColumn);
    await saveIdentityColumns(migrationId, record.dbIdentifier, columns);
  }
  await openIdentityColumns(connectString, columns);
  return columns.length;
}

export async function runStartDmsCdc(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IDmsCdcOutput> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const projectName = sanitizeProjectName(record.dbIdentifier);

  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }
  const region = record.targetAWSRegion;

  const scn = await loadExportScn(migrationId, record.dbIdentifier);
  if (!scn) {
    throw new Error(
      `No SCN recorded for migration ${migrationId} — cannot start DMS CDC at the correct position.`,
    );
  }

  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  const credentials = assumeExecutorRole(
    settings.targetAwsAccountId,
    projectName,
    externalId,
  );

  const taskArn = await readReplicationTaskArn(
    projectName,
    credentials,
    region,
  );

  const client = new DatabaseMigrationServiceClient(
    awsClientConfig(region, credentials),
  );

  // Ahead of the running check as well as the start: setting a column that is
  // already BY DEFAULT ON NULL changes nothing, and a task found running from
  // an earlier attempt still needs its ALWAYS columns open.
  const identityColumnsOpened = await openIdentityColumnsForCdc(
    migrationId,
    record,
    projectName,
    credentials,
    region,
  );

  const task = await describeReplicationTask(client, taskArn);

  if (task?.Status === 'running') {
    // Already running: nothing to start, and nothing MAT can do about where
    // it started from. Report the position DMS is actually replaying rather
    // than the SCN this task was asked for — they diverge whenever the task
    // was started before this Export (I-34), and a caller that cannot see the
    // divergence has no way to know the dump/CDC boundary is not joined up.
    const cloudWatchDimensions = await cloudWatchDimensionsFor(
      client,
      taskArn,
      task,
    );
    return {
      taskArn,
      status: 'running',
      requestedScn: scn,
      effectiveStartPosition: task.CdcStartPosition ?? null,
      startType: 'already-running',
      scnApplied: false,
      identityColumnsOpened,
      ...(cloudWatchDimensions ? { cloudWatchDimensions } : {}),
      startedAt: new Date().toISOString(),
    };
  }

  // Before the start: DMS cannot modify an endpoint a running task uses, and
  // the task is not running here.
  if (task?.SourceEndpointArn) {
    const written = await pointSourceEndpointAtExportDatabase(
      client,
      task.SourceEndpointArn,
      projectName,
      credentials,
      region,
    );
    if (written !== undefined) {
      await waitForSourceConnectionTest(
        client,
        task.SourceEndpointArn,
        task.ReplicationInstanceArn,
        written,
        projectName,
      );
    }
  }

  {
    // `resume-processing` is only valid for a task that has ALREADY executed;
    // the first start of a task must be `start-replication`, whatever its
    // migration type. The AWS reference is explicit and warns about the
    // consequence rather than an error:
    //   "start-replication is the only valid action that can be used for the
    //    first time a task with the migration type of full-load,
    //    full-load-and-cdc or cdc is run. Any other action used for the first
    //    time on a given task, such as resume-processing and reload-target,
    //    will result in DATA ERRORS." … "resume-processing is only available
    //    for previously executed tasks."
    //
    // Presence of a task RECORD is the wrong discriminator: DescribeReplication
    // Tasks returns a full record for a freshly CDK-created task that has never
    // run (measured — Status 'ready', no ReplicationTaskStartDate, all
    // ReplicationTaskStats zero), so `task ? 'resume-processing' : ...` picked
    // resume-processing on exactly the first start it was meant to exclude. The
    // empty-array case it tested for only happens when the ARN doesn't resolve
    // at all. Because DMS accepts the call and corrupts CDC positioning instead
    // of rejecting it, the failure is silent: CDC appears to start, then deltas
    // go missing.
    //
    // `ReplicationTaskStartDate` is the durable "has run at least once" signal —
    // absent until the first start, and retained across later stops (which is
    // what makes T3's genuine resume still take resume-processing).
    const hasRunBefore = task?.ReplicationTaskStartDate !== undefined;

    // …but `hasRunBefore` alone is not enough to pick the start type, because
    // `resume-processing` IGNORES `CdcStartPosition` and continues from DMS's
    // own checkpoint. On a task that has run before AND is being pointed at a
    // NEWER SCN than it last started from, resuming is wrong twice over
    // (I-34, measured on a real Path B run):
    //
    //   * the newer SCN is silently discarded, so the boundary between this
    //     dump and the replay is not the one A1 captured; and
    //   * if the task sat `stopped` past the Source's archived-log retention
    //     (RDS default 24h), the checkpoint's redo is gone and the resume can
    //     never succeed — `Failed to add the REDO sequence 'xxxx' … [1022318]`
    //     — even though a `start-replication` at the fresh SCN would work.
    //
    // A newer SCN in the store means a new Export/Import cycle has happened
    // since the last start, which is exactly the case where the old checkpoint
    // is the wrong place to continue from: the Target was reloaded underneath
    // it. Restarting at the fresh SCN is both what the operator asked for and
    // the only recovery path out of an aged-out checkpoint.
    //
    // The equal/older/unparseable cases still resume: those are T1/T3's
    // snapshot pause and plain re-runs of this task, where DMS's checkpoint is
    // ahead of the recorded SCN and re-reading redo already applied would
    // duplicate work.
    const startAtRequestedScn = isScnNewerThan(scn, task?.CdcStartPosition);
    const startType: 'start-replication' | 'resume-processing' =
      hasRunBefore && !startAtRequestedScn
        ? 'resume-processing'
        : 'start-replication';

    try {
      await client.send(
        new StartReplicationTaskCommand({
          ReplicationTaskArn: taskArn,
          StartReplicationTaskType: startType,
          // Sent on both branches: DMS ignores it on resume-processing, and
          // omitting it there would change nothing except to hide, from the
          // API call log, which position MAT believed it was asking for.
          CdcStartPosition: scn,
        }),
      );
    } catch (error) {
      throw await explainRefusedStart(client, task, error);
    }
    await pollReplicationTaskRunning(client, taskArn);
    await confirmCdcStartedCleanly(client, taskArn);

    // Read the position back rather than assuming the request took effect —
    // this is the field that showed the divergence in the first place.
    const startedTask = await describeReplicationTask(client, taskArn);
    const cloudWatchDimensions = await cloudWatchDimensionsFor(
      client,
      taskArn,
      startedTask,
    );

    return {
      taskArn,
      status: 'running',
      requestedScn: scn,
      effectiveStartPosition: startedTask?.CdcStartPosition ?? null,
      startType,
      scnApplied: startType === 'start-replication',
      identityColumnsOpened,
      ...(cloudWatchDimensions ? { cloudWatchDimensions } : {}),
      startedAt: new Date().toISOString(),
    };
  }
}
