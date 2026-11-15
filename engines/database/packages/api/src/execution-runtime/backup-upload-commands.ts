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
import {
  assertSafePlan,
  backupLocation,
  pathSeparator,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { assertRestorableDatabaseName } from './tsql-literals.js';

/** Nothing a shell reads inside double quotes, which S3's upload IDs never hold. */
const UPLOAD_ID_RE = /^[\w.~+=/-]+$/;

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

/**
 * Each log backup is deleted from the source once its folder's upload has
 * succeeded and it is more than a day old, many uploads after it was written.
 */
export function buildUploadCommands(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  if (plan.backupTo === 's3') {
    throw new Error('SQL Server writes these backups to S3 itself.');
  }
  return plan.databaseNames
    .flatMap((databaseName) => [
      `aws s3 sync "${backupLocation(plan, databaseName, FULL_BACKUP_FOLDER)}" "${fullBackupUri(plan.bucketName, databaseName)}" --delete --profile ${plan.uploadProfile}`,
      `${buildLogUploadCommand(plan, databaseName)} && ${deleteOldLogBackupsCommand(plan, backupLocation(plan, databaseName, LOG_BACKUP_FOLDER))}`,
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

/**
 * How long a log backup can stay in its folder on the source. forfiles counts
 * whole days, so on Windows a log goes once it is from the day before
 * yesterday.
 */
export function localLogBackupDays({
  backupFolder,
}: Pick<IServerBackupPlan, 'backupFolder'>): number {
  return pathSeparator(backupFolder) === '\\' ? 2 : 1;
}

export function localLogBackupPeriod(
  plan: Pick<IServerBackupPlan, 'backupFolder'>,
): string {
  const days = localLogBackupDays(plan);
  return days === 1 ? 'a day' : `${days} days`;
}

/**
 * forfiles fails when no file matches, which here is no error. It takes no UNC
 * path, so it runs in the folder pushd maps to a drive.
 */
function deleteOldLogBackupsCommand(
  plan: IServerBackupPlan,
  folder: string,
): string {
  const days = localLogBackupDays(plan);
  return pathSeparator(plan.backupFolder) === '\\'
    ? `pushd "${folder}" && ((forfiles /m *.trn /d -${days} /c "cmd /c del @path" 2>nul || ver >nul) & popd)`
    : `find "${folder}" -name '*.trn' -type f -mtime +${days - 1} -delete`;
}
