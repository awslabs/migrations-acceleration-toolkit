/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ILogFile, ILogRestoreAttempt } from './log-restore-plan.js';
import {
  isFullBackupArn,
  listLogBackupObjects,
  logBackupFileName,
  parseLogBackupName,
  type IBackupObject,
} from './native-backup-layout.js';
import {
  buildLogRestoreTasksSql,
  parseRestoreTasks,
  type IRestoreTask,
} from './native-restore-tsql-templates.js';
import type { IRdsTarget } from './rds-target.js';
import { executeTSql } from './tsql-execution.js';

/** A database's logs in S3, and RDS's restores of them since its latest full restore. */
export interface ILogRestoreHistory {
  readonly logs: ILogFile[];
  /** Files in its log folder that are not named like MAT's log backups. */
  readonly unnamed: string[];
  readonly attempts: ILogRestoreAttempt[];
}

export async function readLogRestoreHistory(
  { connection, s3, bucketName }: IRdsTarget,
  databaseName: string,
): Promise<ILogRestoreHistory> {
  const [objects, tasks] = await Promise.all([
    listLogBackupObjects(s3, bucketName, databaseName),
    executeTSql(connection, buildLogRestoreTasksSql(databaseName)),
  ]);
  return {
    ...logFiles(objects),
    attempts: sinceFullRestore(
      parseRestoreTasks(tasks),
      bucketName,
      databaseName,
    ).flatMap((task) => {
      const fileName = logBackupFileName(
        task.s3ObjectArn,
        bucketName,
        databaseName,
      );
      return fileName ? [{ ...task, fileName }] : [];
    }),
  };
}

function logFiles(
  objects: IBackupObject[],
): Pick<ILogRestoreHistory, 'logs' | 'unnamed'> {
  const logs: ILogFile[] = [];
  const unnamed: string[] = [];
  for (const object of objects) {
    const name = parseLogBackupName(object.fileName);
    if (name) {
      logs.push({
        fileName: object.fileName,
        ...name,
        sizeBytes: object.sizeBytes,
        uploadedAt: object.lastModified,
      });
    } else {
      unnamed.push(object.fileName);
    }
  }
  return { logs, unnamed };
}

/** A database started over keeps the history of its earlier restore. */
function sinceFullRestore(
  tasks: IRestoreTask[],
  bucketName: string,
  databaseName: string,
): IRestoreTask[] {
  const fullRestore = tasks.findIndex((task) =>
    isFullBackupArn(task.s3ObjectArn, bucketName, databaseName),
  );
  return fullRestore === -1 ? tasks : tasks.slice(0, fullRestore);
}
