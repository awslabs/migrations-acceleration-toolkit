/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  IGenerateUserScriptInput,
  IProvisionUserInput,
  IProvisionResult,
} from '../schema/sqlserver-collector.js';
import {
  runSqlInline,
  quoteSqlIdentifier,
  escapeSqlLiteral,
  type ISqlCmdConnection,
} from './sqlcmd-executor.js';

// ─── Script Generation ──────────────────────────────────────────────────────

/** Server-level permissions the collector login needs for metadata collection. */
const COLLECTOR_GRANTS: ReadonlyArray<string> = [
  'VIEW SERVER STATE',
  'VIEW ANY DEFINITION',
  'VIEW ANY DATABASE',
];

export function generateUserCreationScript(
  input: IGenerateUserScriptInput,
): string {
  const { username, password } = input;
  // Both username and password come from user input. The password goes into a
  // single-quoted literal (escape `'`); the username is a bracket-delimited
  // identifier (escape `]`), so neither can break out and inject SQL.
  const escapedPassword = escapeSqlLiteral(password);
  const quotedUser = quoteSqlIdentifier(username);

  const lines = [
    '-- Create the data collector login',
    `CREATE LOGIN ${quotedUser} WITH PASSWORD = N'${escapedPassword}';`,
    '',
    '-- Grant server-level metadata access',
    ...COLLECTOR_GRANTS.map((grant) => `GRANT ${grant} TO ${quotedUser};`),
    'GO',
  ];

  return lines.join('\n');
}

// ─── Auto Provisioning ──────────────────────────────────────────────────────

function enrichErrorMessages(
  errors: ReadonlyArray<{ readonly code: string; readonly message: string }>,
): Array<{ code: string; message: string }> {
  return errors.map((e) => {
    if (e.code === 'Msg 18456') {
      return {
        code: e.code,
        message:
          'Invalid administrator credentials. Verify the admin login and password are correct.',
      };
    }
    if (e.code === 'Msg 15025') {
      return {
        code: e.code,
        message:
          'The login already exists. Choose a different collector username or drop the existing login.',
      };
    }
    if (e.code === 'Msg 15247' || e.code === 'Msg 300') {
      return {
        code: e.code,
        message:
          'The administrator login lacks permission to create logins or grant server-level permissions. ' +
          'Use a login with the sysadmin or securityadmin role.',
      };
    }
    if (e.code === 'Msg 15118') {
      return {
        code: e.code,
        message:
          'Password does not meet the SQL Server password policy requirements. Choose a stronger password.',
      };
    }
    return { code: e.code, message: e.message };
  });
}

export async function provisionUser(
  input: IProvisionUserInput,
): Promise<IProvisionResult> {
  const connection: ISqlCmdConnection = {
    username: input.adminUsername,
    password: input.adminPassword,
    host: input.host,
    port: input.port,
    instanceName: input.instanceName,
    encrypt: input.encrypt,
    trustServerCertificate: input.trustServerCertificate,
  };

  const sql = generateUserCreationScript({
    username: input.newUsername,
    password: input.newPassword,
  });

  const result = await runSqlInline(connection, sql, { timeout: 30_000 });

  if (result.errors.length === 0) {
    return {
      success: true,
      username: input.newUsername,
      errors: [],
    };
  }

  // Deduplicate errors
  const seen = new Set<string>();
  const uniqueErrors = result.errors.filter((e) => {
    const key = `${e.code}:${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    success: false,
    username: input.newUsername,
    errors: enrichErrorMessages(uniqueErrors),
  };
}
