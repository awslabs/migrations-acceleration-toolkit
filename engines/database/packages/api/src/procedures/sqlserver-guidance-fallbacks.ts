/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '../assessment-workflows/types.js';
import {
  ACCOUNT_PLACEHOLDER,
  DEFAULT_LOG_BACKUP_INTERVAL_MINUTES,
  REGION_PLACEHOLDER,
} from '../schema/execution-settings.js';
import {
  BACKUP_FOLDER_PLACEHOLDER,
  BUCKET_PLACEHOLDER,
  UPLOAD_PROFILE_PLACEHOLDER,
  UPLOAD_ROLE_PLACEHOLDER,
  type IServerBackupPlan,
} from '../execution-runtime/native-backup-plan.js';
import type { IWaveServer } from './sqlserver-guidance-wave.js';
import { targetConnectionOf } from './execution-settings-rules.js';
import { setUpServerSection } from './sqlserver-set-up-guidance.js';
import {
  deployServerSection,
  rollbackDeploymentSection,
} from './sqlserver-deploy-guidance.js';
import {
  manualFinalLogBackupSection,
  manualFullBackupSection,
} from './sqlserver-backup-guidance.js';
import {
  otherStrategyFinishSection,
  otherStrategyToCutoverSection,
} from './sqlserver-other-strategy-guidance.js';
import {
  prepareRdsSection,
  stopApplicationsSection,
  switchApplicationsSection,
} from './sqlserver-cutover-guidance.js';
import { cleanUpSection } from './sqlserver-clean-up-guidance.js';
import { connectServerSection } from './sqlserver-connect-guidance.js';

const EXAMPLE_PLAN: IServerBackupPlan = {
  projectName: 'sql01',
  databaseNames: ['Sales'],
  manualDatabaseNames: [],
  backupFolder: BACKUP_FOLDER_PLACEHOLDER,
  bucketName: BUCKET_PLACEHOLDER,
  compression: true,
  logBackupIntervalMinutes: DEFAULT_LOG_BACKUP_INTERVAL_MINUTES,
  backupTo: 'source-disk',
  region: REGION_PLACEHOLDER,
  uploadProfile: UPLOAD_PROFILE_PLACEHOLDER,
  uploadRoleArn: UPLOAD_ROLE_PLACEHOLDER,
};

const EXAMPLE_SERVER: IWaveServer = {
  serverName: 'SQL01',
  backedUpByMat: true,
  usesNativeBackup: true,
  migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
  connection: targetConnectionOf({
    sourceEngine: 'sqlserver',
    recMigrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
  }),
  targetPlatform: 'rds',
  targetMajorVersion: 16,
  accountId: ACCOUNT_PLACEHOLDER,
  region: REGION_PLACEHOLDER,
  plan: EXAMPLE_PLAN,
};

const EXAMPLE_MANUAL_SERVER: IWaveServer = {
  ...EXAMPLE_SERVER,
  backedUpByMat: false,
};

const EXAMPLE_OTHER_SERVER: IWaveServer = {
  ...EXAMPLE_SERVER,
  backedUpByMat: false,
  usesNativeBackup: false,
  migrationStrategy: 'native-backup-restore-dms',
  connection: 'none',
};

function exampleFallback(
  section: (server: IWaveServer) => string,
  server = EXAMPLE_SERVER,
): string {
  return `MAT shows each server's steps here once the task knows the wave's servers. They look like:

${section(server)}`;
}

export const DEPLOY_FALLBACK = exampleFallback(deployServerSection);
export const CONNECT_FALLBACK = exampleFallback(connectServerSection);
export const SET_UP_FALLBACK = exampleFallback(setUpServerSection);
export const READY_FALLBACK =
  "MAT lists the servers and databases here once the task knows the wave's servers.";
export const PREPARE_RDS_FALLBACK = exampleFallback(prepareRdsSection);
export const STOP_FALLBACK = exampleFallback(stopApplicationsSection);
export const SWITCH_FALLBACK = exampleFallback(switchApplicationsSection);
export const CLEAN_UP_FALLBACK = exampleFallback(cleanUpSection);
export const MANUAL_FULL_BACKUP_FALLBACK = exampleFallback(
  manualFullBackupSection,
  EXAMPLE_MANUAL_SERVER,
);
export const MANUAL_FINAL_LOG_BACKUP_FALLBACK = exampleFallback(
  manualFinalLogBackupSection,
  EXAMPLE_MANUAL_SERVER,
);
export const OTHER_TO_CUTOVER_FALLBACK = exampleFallback(
  otherStrategyToCutoverSection,
  EXAMPLE_OTHER_SERVER,
);
export const OTHER_FINISH_FALLBACK = exampleFallback(
  otherStrategyFinishSection,
  EXAMPLE_OTHER_SERVER,
);

export const ROLLBACK_FALLBACK = exampleFallback(rollbackDeploymentSection);
