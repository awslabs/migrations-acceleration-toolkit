/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { escapeSqlLiteral } from '../sql-server-collector/sqlcmd-executor.js';

export const MAJOR_VERSION_SQL =
  "ISNULL(CONVERT(varchar(10), SERVERPROPERTY('ProductMajorVersion')), PARSENAME(CONVERT(varchar(32), SERVERPROPERTY('ProductVersion')), 4))";
const UNSAFE_FOR_SQLCMD_RE = /[\u0000-\u001f]|\$\(/;
export const DATABASE_NAME_CHARACTERS = 'A-Za-z0-9 _.-';
// Not all dots, nor ending in one: such a name's folder would be another's.
const DATABASE_NAME_RE = new RegExp(
  `^(?!\\.+$)(?!.*\\.$)[${DATABASE_NAME_CHARACTERS}]{1,128}$`,
);
export const RESTORABLE_DATABASE_NAME_RULE =
  'database names can only contain ASCII letters, digits, spaces, "_", "-" and "." (1-128 characters).';

/**
 * The block size MAT writes every backup with, and tells RDS when it
 * restores one: RDS guesses it otherwise, and guesses wrong for small backups.
 */
export const BACKUP_BLOCK_BYTES = 65536;

export function safeSqlString(value: string): string {
  if (UNSAFE_FOR_SQLCMD_RE.test(value)) {
    throw new Error(
      `"${value}" contains a control character or a sqlcmd variable reference "$(" and cannot be sent to sqlcmd.`,
    );
  }
  return `N'${escapeSqlLiteral(value)}'`;
}

export function isRestorableDatabaseName(databaseName: string): boolean {
  return DATABASE_NAME_RE.test(databaseName);
}

export function assertRestorableDatabaseName(databaseName: string): void {
  if (!isRestorableDatabaseName(databaseName)) {
    throw new Error(
      `Cannot use database name "${databaseName}": ${RESTORABLE_DATABASE_NAME_RULE} Migrate this database manually.`,
    );
  }
}

export function databaseNameLiteral(databaseName: string): string {
  assertRestorableDatabaseName(databaseName);
  return safeSqlString(databaseName);
}

export function databaseIdentifier(databaseName: string): string {
  assertRestorableDatabaseName(databaseName);
  return `[${databaseName}]`;
}
