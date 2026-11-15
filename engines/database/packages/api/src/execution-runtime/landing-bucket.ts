/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  assertProjectName,
  BACKUP_UPLOAD_ROLE_PREFIX,
  fitProjectName,
  PROJECT_PLACEHOLDER,
  scopedRoleName,
} from './project-scoped-names.js';

const BUCKET_NAME_MAX_LENGTH = 63;
const BUCKET_SUFFIX = '-landing-';
const ACCOUNT_ID_LENGTH = 12;

export function backupUploadRoleArn(
  projectName: string,
  targetAwsAccountId: string,
): string {
  return `arn:aws:iam::${targetAwsAccountId}:role/${scopedRoleName(BACKUP_UPLOAD_ROLE_PREFIX, projectName)}`;
}

export function landingBucketName(
  projectName: string,
  targetAwsAccountId: string,
): string {
  const project = fitProjectName(
    projectName,
    BUCKET_NAME_MAX_LENGTH - BUCKET_SUFFIX.length - ACCOUNT_ID_LENGTH,
    'a bucket name',
  );
  return `${project}${BUCKET_SUFFIX}${targetAwsAccountId}`;
}

/** The alias of the KMS key the landing bucket is encrypted with. */
export function landingBucketKeyAlias(projectName: string): string {
  if (projectName !== PROJECT_PLACEHOLDER) {
    assertProjectName(projectName, 'the landing bucket key alias');
  }
  return `alias/${projectName}-landing`;
}

/** The access key SQL Server backs up straight to S3 with. */
export function s3BackupKeySecretName(projectName: string): string {
  assertProjectName(projectName, 'the S3 backup key secret name');
  return `${projectName}-s3-backup-key`;
}
