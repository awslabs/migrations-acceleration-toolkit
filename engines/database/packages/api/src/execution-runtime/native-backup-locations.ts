/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  assertCommandRegion,
  LOG_BACKUP_INTERVAL_RULE,
  LogBackupIntervalMinutesSchema,
  SOURCE_BACKUP_FOLDER_RE,
  SOURCE_BACKUP_FOLDER_RULE,
} from '../schema/execution-settings.js';
import {
  FINAL_LOG_BACKUP_SUFFIX,
  FULL_BACKUP_FOLDER,
  LOG_BACKUP_FOLDER,
  LOG_TIMESTAMP_DIGITS,
  MAX_LSN_DIGITS,
} from './native-backup-layout.js';
import {
  BACKUP_FOLDER_PLACEHOLDER,
  BUCKET_PLACEHOLDER,
  PROFILE_NAME_MAX_LENGTH,
  UPLOAD_PROFILE_PLACEHOLDER,
  UPLOAD_ROLE_PLACEHOLDER,
  type IServerBackupPlan,
} from './native-backup-plan.js';
import {
  assertRestorableDatabaseName,
  BACKUP_BLOCK_BYTES,
} from './tsql-literals.js';
import { assertProjectName } from './project-scoped-names.js';

const BACKUP_STRIPE_COUNT = 4;
/** RDS restores from at most 10 files at once. */
const S3_BACKUP_STRIPE_COUNT = 10;
/**
 * The size of the parts SQL Server writes to S3: its default, which it lets a
 * backup change only when compressing. Its 20 MB maximum stalled every upload
 * that filled a part when tested through Docker Desktop.
 */
const S3_MAX_TRANSFER_BYTES = 10 * 1024 * 1024;
const BLOCK_SIZE_OPTION = `BLOCKSIZE = ${BACKUP_BLOCK_BYTES}`;
/** SQL Server writes at most 10,000 parts to each S3 object. */
export const S3_MAX_BACKUP_BYTES =
  S3_BACKUP_STRIPE_COUNT * 10_000 * S3_MAX_TRANSFER_BYTES;

const PROFILE_NAME_RE = new RegExp(
  `^[A-Za-z0-9_-]{1,${PROFILE_NAME_MAX_LENGTH}}$`,
);
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IAM_ROLE_ARN_RE =
  /^arn:aws(-[a-z]+)*:iam::\d{12}:role\/[\w+=,.@-]{1,64}$/;

function assertBucketName(bucketName: string): void {
  if (bucketName !== BUCKET_PLACEHOLDER && !BUCKET_NAME_RE.test(bucketName)) {
    throw new Error(`MAT cannot back up to bucket "${bucketName}".`);
  }
}

/** How many files a full backup is striped across, to the source's disk or to S3. */
export function stripeCount({
  backupTo,
}: Pick<IServerBackupPlan, 'backupTo'>): number {
  return backupTo === 's3' ? S3_BACKUP_STRIPE_COUNT : BACKUP_STRIPE_COUNT;
}

export function stripeFileNames(
  plan: Pick<IServerBackupPlan, 'backupTo'>,
  databaseName: string,
): string[] {
  return Array.from(
    { length: stripeCount(plan) },
    (_, index) => `${databaseName}_${index + 1}.bak`,
  );
}

/** SQL Server's longest backup device: a file path or a URL. */
export const MAX_BACKUP_DEVICE_LENGTH = 259;

/**
 * The longest location a database's backups go to: a stripe of its full
 * backup, or its final log backup at the longest LSN.
 */
export function longestBackupLocation(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  const finalLog = `${backupLocation(plan, databaseName, LOG_BACKUP_FOLDER)}${locationSeparator(plan)}${databaseName}_${'0'.repeat(LOG_TIMESTAMP_DIGITS)}_${'0'.repeat(MAX_LSN_DIGITS)}${FINAL_LOG_BACKUP_SUFFIX}.trn`;
  return [...stripeDevices(plan, databaseName), finalLog].reduce(
    (longest, location) =>
      location.length > longest.length ? location : longest,
  );
}

export function stripeDevices(
  plan: IServerBackupPlan,
  databaseName: string,
): string[] {
  const folder = backupLocation(plan, databaseName, FULL_BACKUP_FOLDER);
  return stripeFileNames(plan, databaseName).map(
    (fileName) => `${folder}${locationSeparator(plan)}${fileName}`,
  );
}

/** Where a database's backups of one kind go: its folder on the source, or in S3. */
export function backupLocation(
  plan: IServerBackupPlan,
  databaseName: string,
  folder: string,
): string {
  return plan.backupTo === 's3'
    ? `${s3Endpoint(plan)}/${databaseName}/${folder}`
    : localBackupFolder(plan.backupFolder, databaseName, folder);
}

export function locationSeparator(plan: IServerBackupPlan): string {
  return plan.backupTo === 's3' ? '/' : pathSeparator(plan.backupFolder);
}

export function deviceType(plan: IServerBackupPlan): 'DISK' | 'URL' {
  return plan.backupTo === 's3' ? 'URL' : 'DISK';
}

/** Also the name of the SQL Server credential for the bucket. */
export function s3Endpoint(
  plan: Pick<IServerBackupPlan, 'bucketName' | 'region'>,
): string {
  return `s3://${s3Host(plan)}`;
}

export function s3Host({
  bucketName,
  region,
}: Pick<IServerBackupPlan, 'bucketName' | 'region'>): string {
  assertBucketName(bucketName);
  assertCommandRegion(region);
  return `${bucketName}.s3.${region}.amazonaws.com`;
}

/** SQL Server takes MAXTRANSFERSIZE only with COMPRESSION. */
export function transferOptions(plan: IServerBackupPlan): string[] {
  return [
    ...(plan.compression ? ['COMPRESSION'] : []),
    BLOCK_SIZE_OPTION,
    ...s3Options(plan),
  ];
}

function s3Options(plan: IServerBackupPlan): string[] {
  if (plan.backupTo !== 's3') return [];
  assertCommandRegion(plan.region);
  return [
    ...(plan.compression ? [`MAXTRANSFERSIZE = ${S3_MAX_TRANSFER_BYTES}`] : []),
    `BACKUP_OPTIONS = '{"s3": {"region": "${plan.region}"}}'`,
  ];
}

export function localBackupFolder(
  backupFolder: string,
  databaseName: string,
  folder: string,
): string {
  const separator = pathSeparator(backupFolder);
  const base = backupFolder.endsWith(separator)
    ? backupFolder.slice(0, -1)
    : backupFolder;
  return [base, databaseName, folder].join(separator);
}

export function assertSafePlan({
  projectName,
  backupFolder,
  bucketName,
  region,
  backupTo,
  databaseNames,
  logBackupIntervalMinutes,
  uploadProfile,
  uploadRoleArn,
}: IServerBackupPlan): void {
  assertProjectName(projectName, "a server's backup commands");
  // Both go into the upload commands too, not only into a backup to S3.
  assertBucketName(bucketName);
  assertCommandRegion(region);
  if (
    !LogBackupIntervalMinutesSchema.safeParse(logBackupIntervalMinutes).success
  ) {
    throw new Error(
      `${LOG_BACKUP_INTERVAL_RULE}, not ${logBackupIntervalMinutes}.`,
    );
  }
  if (
    uploadProfile !== UPLOAD_PROFILE_PLACEHOLDER &&
    !PROFILE_NAME_RE.test(uploadProfile)
  ) {
    throw new Error(`AWS CLI profile name "${uploadProfile}" is not allowed.`);
  }
  if (
    uploadRoleArn !== UPLOAD_ROLE_PLACEHOLDER &&
    !IAM_ROLE_ARN_RE.test(uploadRoleArn)
  ) {
    throw new Error(`MAT cannot use the upload role "${uploadRoleArn}".`);
  }
  if (
    backupFolder !== BACKUP_FOLDER_PLACEHOLDER &&
    !SOURCE_BACKUP_FOLDER_RE.test(backupFolder)
  ) {
    throw new Error(`${SOURCE_BACKUP_FOLDER_RULE}: "${backupFolder}".`);
  }
  databaseNames.forEach(assertRestorableDatabaseName);
}

/** SOURCE_BACKUP_FOLDER_RE keeps "/" out of a folder on Windows, and "\" out of one on Linux. */
export function pathSeparator(backupFolder: string): string {
  return backupFolder.includes('/') && !backupFolder.includes('\\')
    ? '/'
    : '\\';
}
