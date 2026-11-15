/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { s3BackupKeySecretName } from './landing-bucket.js';
import { buildRemoveLogBackupJobSql } from './log-backup-tsql-templates.js';
import {
  FULL_BACKUP_FOLDER,
  LOG_BACKUP_FOLDER,
} from './native-backup-layout.js';
import {
  assertSafePlan,
  backupLocation,
  s3Endpoint,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { assertCommandRegion } from '../schema/execution-settings.js';
import {
  databaseIdentifier,
  databaseNameLiteral,
  safeSqlString,
} from './tsql-literals.js';

export const BACKUP_LOGIN = 'mat_backup';
/** The only certificates SQL Server on Linux trusts, read when it starts. */
export const LINUX_CA_FOLDER = '/var/opt/mssql/security/ca-certificates';
export const MSDB_HISTORY_TABLES = [
  'backupset',
  'backupmediaset',
  'backupmediafamily',
  'sysjobhistory',
];

/** The setup script keeps the password of a login already there; this changes it. */
export const RESET_BACKUP_LOGIN_PASSWORD_SQL = `ALTER LOGIN [${BACKUP_LOGIN}] WITH PASSWORD = N'<password>';`;

const DROP_BACKUP_USER = `IF DATABASE_PRINCIPAL_ID(N'${BACKUP_LOGIN}') IS NOT NULL DROP USER [${BACKUP_LOGIN}];`;

/**
 * Safe to run again: an existing login keeps its password, and an existing
 * user is mapped back to the login in case the login was recreated.
 */
function buildBackupLoginSql(databaseNames: string[]): string {
  const login = `[${BACKUP_LOGIN}]`;
  const userForLogin = [
    `IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${BACKUP_LOGIN}')`,
    `  CREATE USER ${login} FOR LOGIN ${login};`,
    'ELSE',
    `  ALTER USER ${login} WITH LOGIN = ${login};`,
  ];
  return [
    // Server-level permissions are granted in master only.
    'USE master;',
    `IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${BACKUP_LOGIN}')`,
    `  CREATE LOGIN ${login} WITH PASSWORD = N'<password>';`,
    `GRANT VIEW SERVER STATE TO ${login};`,
    'USE msdb;',
    ...userForLogin,
    `ALTER ROLE SQLAgentUserRole ADD MEMBER ${login};`,
    ...MSDB_HISTORY_TABLES.map(
      (table) => `GRANT SELECT ON dbo.${table} TO ${login};`,
    ),
    ...databaseNames.flatMap((databaseName) => [
      `USE ${databaseIdentifier(databaseName)};`,
      ...userForLogin,
      `ALTER ROLE db_backupoperator ADD MEMBER ${login};`,
    ]),
  ].join('\n');
}

export function buildServerSetupSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    buildBackupLoginSql(plan.databaseNames),
    buildBackupDestinationSql(plan),
  ].join('\n');
}

/** Where the backups go, and the recovery model log backups need. */
export function buildBackupDestinationSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    'USE master;',
    ...(plan.backupTo === 's3' ? s3CredentialSql(plan) : []),
    ...plan.databaseNames.flatMap((databaseName) => [
      ...(plan.backupTo !== 's3'
        ? [FULL_BACKUP_FOLDER, LOG_BACKUP_FOLDER].map(
            (folder) =>
              `EXECUTE master.dbo.xp_create_subdir ${safeSqlString(backupLocation(plan, databaseName, folder))};`,
          )
        : []),
      `IF (SELECT recovery_model_desc FROM sys.databases WHERE name = ${databaseNameLiteral(databaseName)}) = N'SIMPLE'`,
      `  ALTER DATABASE ${databaseIdentifier(databaseName)} SET RECOVERY FULL;`,
    ]),
  ].join('\n');
}

/** Prints the access key the IaC created for SQL Server to write to S3 with. */
export function readS3BackupKeyCommand({
  projectName,
  region,
}: Pick<IServerBackupPlan, 'projectName' | 'region'>): string {
  assertCommandRegion(region);
  return `aws secretsmanager get-secret-value --secret-id ${s3BackupKeySecretName(projectName)} --region ${region} --query SecretString --output text`;
}

/**
 * Created by whoever runs the setup script, from the key the IaC created, so
 * MAT's login only uses it. A key already there is replaced.
 */
function s3CredentialSql(plan: IServerBackupPlan): string[] {
  const name = s3Endpoint(plan);
  const credential = `[${name}] WITH IDENTITY = 'S3 Access Key', SECRET = '<access key id>:<secret access key>';`;
  return [
    `IF EXISTS (SELECT 1 FROM sys.credentials WHERE name = ${safeSqlString(name)})`,
    `  ALTER CREDENTIAL ${credential}`,
    'ELSE',
    `  CREATE CREDENTIAL ${credential}`,
  ];
}

/** For the DBA, once the migration is over: what MAT left on the source. */
export function buildRemoveBackupLoginSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    buildRemoveLogBackupJobSql(plan),
    DROP_BACKUP_USER,
    ...plan.databaseNames.flatMap((databaseName) => [
      `USE ${databaseIdentifier(databaseName)};`,
      DROP_BACKUP_USER,
    ]),
    'USE master;',
    `IF SUSER_ID(N'${BACKUP_LOGIN}') IS NOT NULL DROP LOGIN [${BACKUP_LOGIN}];`,
    ...dropS3CredentialSql(plan),
  ].join('\n');
}

/** For the DBA who backed up a server themselves: the job, and the credential for S3. */
export function buildRemoveBackupSetupSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    buildRemoveLogBackupJobSql(plan),
    'USE master;',
    ...dropS3CredentialSql(plan),
  ].join('\n');
}

function dropS3CredentialSql(plan: IServerBackupPlan): string[] {
  const credential = s3Endpoint(plan);
  return plan.backupTo === 's3'
    ? [
        `IF EXISTS (SELECT 1 FROM sys.credentials WHERE name = ${safeSqlString(credential)}) DROP CREDENTIAL [${credential}];`,
      ]
    : [];
}

/** For the DBA on RDS: the user MAT's login had in each database, which the backups brought. */
export function buildDropBackupUserSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return plan.databaseNames
    .flatMap((databaseName) => [
      `USE ${databaseIdentifier(databaseName)};`,
      DROP_BACKUP_USER,
    ])
    .join('\n');
}
