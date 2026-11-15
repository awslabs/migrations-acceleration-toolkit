/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import { loadExecutionSettings } from '../procedures/inventory-io.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  nativeBackupSettings,
  type BackupDestination,
} from '../schema/execution-settings.js';
import { asSqlServerRecord } from '../schema/sqlserver-inventory.js';
import { backupUploadRoleArn, landingBucketName } from './landing-bucket.js';
import { fitProjectName } from './project-scoped-names.js';
import { isRestorableDatabaseName } from './tsql-literals.js';
import { listedMigrationDatabases } from './resolve-record.js';

const EDITIONS_WITHOUT_COMPRESSION = new Set(['express', 'ex', 'web']);
const UPLOAD_PROFILE_PREFIX = 'mat-upload-';
export const PROFILE_NAME_MAX_LENGTH = 64;

function uploadProfileName(projectName: string): string {
  return `${UPLOAD_PROFILE_PREFIX}${fitProjectName(
    projectName,
    PROFILE_NAME_MAX_LENGTH - UPLOAD_PROFILE_PREFIX.length,
    'an AWS CLI profile name',
  )}`;
}

export const BACKUP_FOLDER_PLACEHOLDER = '<backup-folder>';
// What the pages show until the server has a target account.
export const BUCKET_PLACEHOLDER = '<bucket>';
export const UPLOAD_PROFILE_PLACEHOLDER = '<upload-profile>';
export const UPLOAD_ROLE_PLACEHOLDER = '<upload-role-arn>';

export interface IServerBackupPlan {
  readonly projectName: string;
  readonly databaseNames: string[];
  /** Listed for migration, with names MAT cannot restore. */
  readonly manualDatabaseNames: string[];
  readonly backupFolder: string;
  readonly bucketName: string;
  readonly compression: boolean;
  readonly logBackupIntervalMinutes: number;
  readonly backupTo: BackupDestination;
  readonly region: string;
  readonly uploadProfile: string;
  readonly uploadRoleArn: string;
}

export async function loadServerBackupPlan(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IServerBackupPlan> {
  const settings = await loadExecutionSettings(
    migrationId,
    record.dbIdentifier,
  );
  const projectName = sanitizeProjectName(record.dbIdentifier);
  const accountId = settings?.targetAwsAccountId;
  const { backupTo, sourceBackupFolder, logBackupIntervalMinutes } =
    nativeBackupSettings(settings);
  const listed = listedMigrationDatabases(record);
  return {
    projectName,
    databaseNames: listed.filter(isRestorableDatabaseName),
    manualDatabaseNames: listed.filter(
      (databaseName) => !isRestorableDatabaseName(databaseName),
    ),
    backupFolder: sourceBackupFolder ?? BACKUP_FOLDER_PLACEHOLDER,
    bucketName: accountId
      ? landingBucketName(projectName, accountId)
      : BUCKET_PLACEHOLDER,
    uploadProfile: uploadProfileName(projectName),
    uploadRoleArn: accountId
      ? backupUploadRoleArn(projectName, accountId)
      : UPLOAD_ROLE_PLACEHOLDER,
    compression: supportsBackupCompression(
      asSqlServerRecord(record).sqlServerEditionShort ?? '',
    ),
    logBackupIntervalMinutes,
    backupTo,
    region: record.targetAWSRegion,
  };
}

function supportsBackupCompression(editionShort: string): boolean {
  const edition = editionShort.trim().toLowerCase();
  return edition !== '' && !EDITIONS_WITHOUT_COMPRESSION.has(edition);
}
