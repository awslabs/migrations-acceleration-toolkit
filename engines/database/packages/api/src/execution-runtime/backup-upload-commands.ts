/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  FULL_BACKUP_FOLDER,
  fullBackupUri,
  LOG_BACKUP_FOLDER,
  logBackupUri,
} from './native-backup-layout.js';
import { assertSafePlan, backupLocation } from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { assertRestorableDatabaseName } from './tsql-literals.js';

/** Nothing a shell reads inside double quotes, which S3's upload IDs never hold. */
const UPLOAD_ID_RE = /^[\w.~+=/-]+$/;
/** What bash and zsh still read inside double quotes. */
const UNQUOTABLE_RE = /["$`\\!\p{Cc}]/u;

/**
 * How often the scheduled upload copies a source's backups to S3: as often as
 * its logs are taken, which costs little, but at least hourly, the longest a
 * log should wait to reach S3.
 */
export function uploadIntervalMinutes({
  logBackupIntervalMinutes,
}: Pick<IServerBackupPlan, 'logBackupIntervalMinutes'>): number {
  return Math.min(logBackupIntervalMinutes, 60);
}

/** Only copies: deletes nothing on the source or in S3. */
export function buildUploadCommands(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  if (plan.backupTo === 's3') {
    throw new Error('SQL Server writes these backups to S3 itself.');
  }
  return plan.databaseNames
    .flatMap((databaseName) => [
      `aws s3 sync "${backupLocation(plan, databaseName, FULL_BACKUP_FOLDER)}" "${fullBackupUri(plan.bucketName, databaseName)}" --profile ${plan.uploadProfile}`,
      buildLogUploadCommand(plan, databaseName),
    ])
    .join('\n');
}

export function buildLogUploadCommand(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  assertSafePlan(plan);
  assertRestorableDatabaseName(databaseName);
  return `aws s3 sync "${backupLocation(plan, databaseName, LOG_BACKUP_FOLDER)}" "${logBackupUri(plan.bucketName, databaseName)}" --profile ${plan.uploadProfile}`;
}

/** Aborts S3's upload of one of the stripes of a database's full backup. */
export function buildAbortUploadCommand(
  plan: IServerBackupPlan,
  databaseName: string,
  stripe: string,
  uploadId: string,
): string {
  assertSafePlan({ ...plan, databaseNames: [databaseName] });
  if (!UPLOAD_ID_RE.test(uploadId)) {
    throw new Error(
      `MAT cannot put the ID S3 gives the upload of ${stripe} into a command.`,
    );
  }
  return `aws s3api abort-multipart-upload --bucket ${plan.bucketName} --key "${databaseName}/${FULL_BACKUP_FOLDER}/${stripe}" --upload-id "${uploadId}" --profile ${plan.uploadProfile}`;
}

export function fitsInQuotes(fileName: string): boolean {
  return !UNQUOTABLE_RE.test(fileName);
}

/** Run with credentials for the target account: the upload's role cannot delete. */
export function buildFullFolderFileRemovalCommand(
  plan: IServerBackupPlan,
  databaseName: string,
  fileName: string,
): string {
  assertSafePlan({ ...plan, databaseNames: [databaseName] });
  const fullFolder = fullBackupUri(plan.bucketName, databaseName);
  if (fileName === '' || fileName.includes('/')) {
    throw new Error(
      `"${fileName}" is not the name of a file in ${fullFolder}, so MAT will not delete it.`,
    );
  }
  if (!fitsInQuotes(fileName)) {
    throw new Error(
      `MAT cannot put the name of ${fileName}, in S3, into a command.`,
    );
  }
  return `aws s3 rm "${fullFolder}${fileName}" --region ${plan.region}`;
}
