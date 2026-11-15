/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IServerBackupPlan } from './native-backup-plan.js';

/** sql1 backing up Sales to D:\Backups, uploaded to its bucket in us-east-1. */
export const BACKUP_PLAN: IServerBackupPlan = {
  projectName: 'sql1',
  databaseNames: ['Sales'],
  manualDatabaseNames: [],
  backupFolder: 'D:\\Backups',
  bucketName: 'sql1-landing-123456789012',
  compression: true,
  logBackupIntervalMinutes: 5,
  backupTo: 'source-disk',
  region: 'us-east-1',
  uploadProfile: 'mat-upload-sql1',
  uploadRoleArn: 'arn:aws:iam::123456789012:role/mat-backup-upload-sql1',
};

/** The same server backing up straight to its bucket, in ap-southeast-2. */
export const S3_BACKUP_PLAN: IServerBackupPlan = {
  ...BACKUP_PLAN,
  backupTo: 's3',
  region: 'ap-southeast-2',
};

export const S3_ENDPOINT =
  's3://sql1-landing-123456789012.s3.ap-southeast-2.amazonaws.com';
