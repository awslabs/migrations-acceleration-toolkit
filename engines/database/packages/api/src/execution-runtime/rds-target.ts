/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { S3Client } from '@aws-sdk/client-s3';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import { landingBucketName } from './landing-bucket.js';
import { awsClientConfig } from './aws-client-config.js';
import {
  loadServerBackupPlan,
  type IServerBackupPlan,
} from './native-backup-plan.js';
import { buildSqlServerTargetConnection } from './sqlserver-connections.js';
import { resolveTargetAccount, type ITargetAccount } from './target-account.js';
import {
  buildDatabaseStateSql,
  parseDatabaseState,
  parseRestoreTask,
  type IRestoreTask,
} from './native-restore-tsql-templates.js';
import { executeTSql } from './tsql-execution.js';

export interface IRdsTarget {
  readonly record: IInventoryRecord;
  readonly connection: ISqlCmdConnection;
  readonly s3: S3Client;
  readonly bucketName: string;
}

/** A server's RDS target and its backup plan, which every restore step works from. */
interface IRestoreServer {
  readonly target: IRdsTarget;
  readonly plan: IServerBackupPlan;
}

async function openRdsTarget(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IRdsTarget> {
  return openRdsTargetOf(
    await resolveTargetAccount(migrationId, record),
    record,
  );
}

export async function openRdsTargetOf(
  account: ITargetAccount,
  record: IInventoryRecord,
): Promise<IRdsTarget> {
  const bucketName = landingBucketName(account.projectName, account.accountId);
  const s3 = new S3Client(awsClientConfig(account.region, account.credentials));
  const connection = await buildSqlServerTargetConnection(account);
  return { record, connection, s3, bucketName };
}

export async function openRestoreServer(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IRestoreServer> {
  const [target, plan] = await Promise.all([
    openRdsTarget(migrationId, record),
    loadServerBackupPlan(migrationId, record),
  ]);
  return { target, plan };
}

/** A database's state on the target, such as RESTORING or ONLINE; nothing when it isn't there. */
export async function readDatabaseState(
  connection: ISqlCmdConnection,
  databaseName: string,
): Promise<string | undefined> {
  return parseDatabaseState(
    await executeTSql(connection, buildDatabaseStateSql(databaseName)),
  );
}

/** The latest of a database's RDS tasks the query selects, if it has any. */
export async function latestRdsTask(
  connection: ISqlCmdConnection,
  tasksSql: string,
): Promise<IRestoreTask | undefined> {
  return parseRestoreTask(await executeTSql(connection, tasksSql));
}
