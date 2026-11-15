/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import { sqlcmd, sqlcmdResult } from './sqlserver-fakes.test-support.js';

vi.mock(
  '../sql-server-collector/sqlcmd-executor.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    runSqlInline: (await import('./sqlserver-fakes.test-support.js')).sqlcmd,
  }),
);

import {
  executeTSql,
  LoginFailedError,
  StatementTimeoutError,
} from './tsql-execution.js';

const CONNECTION = {
  host: 'sql1.abc.us-east-1.rds.amazonaws.com',
  port: 1433,
  username: 'admin',
  password: 'secret',
  encrypt: true,
  trustServerCertificate: false,
};
const SERVER = 'sql1.abc.us-east-1.rds.amazonaws.com,1433';

function failureOf(timeoutMs?: number): Promise<Error> {
  return executeTSql(CONNECTION, 'SELECT 1;', timeoutMs).then(
    () => expect.unreachable('executeTSql succeeded'),
    (error: Error) => error,
  );
}

describe('executeTSql', () => {
  it('says how long it waited for a query with no answer, and blames the connection only for a short one', async () => {
    sqlcmd.mockRejectedValueOnce(new Error('sqlcmd timed out after 60000ms'));
    const short = await failureOf();
    sqlcmd.mockRejectedValueOnce(new Error('sqlcmd timed out after 7200000ms'));
    const long = await failureOf(7_200_000);

    expect(short).toBeInstanceOf(StatementTimeoutError);
    expect(short.message).toContain(`${SERVER} in 1 minute(s)`);
    expect(short.message).toContain('VPN');
    expect(sqlcmd).toHaveBeenLastCalledWith(
      CONNECTION,
      'SELECT 1;',
      expect.objectContaining({ timeout: 7_200_000 }),
    );
    expect(long.message).toContain('2.0 hours');
    expect(long.message).not.toContain('VPN');
  });

  it('names the server, and the connection to check, when sqlcmd cannot connect', async () => {
    sqlcmd.mockResolvedValueOnce({
      ...sqlcmdResult('', [
        { code: 'Sqlcmd', message: 'TCP Provider: Error code 0x2746.' },
      ]),
      exitCode: 1,
    });

    const { message } = await failureOf();

    expect(message).toContain(`${SERVER}: Sqlcmd: TCP Provider`);
    expect(message).toContain('VPN');
  });

  // SQL Server answered, so the network to it is fine.
  it('blames the login, not the network, when SQL Server refuses it', async () => {
    sqlcmd.mockResolvedValueOnce({
      ...sqlcmdResult('', [
        { code: 'Msg 18456', message: "Login failed for user 'mat_backup'." },
      ]),
      exitCode: 1,
    });

    const error = await failureOf();

    expect(error).toBeInstanceOf(LoginFailedError);
    expect(error.message).toContain(SERVER);
    expect(error.message).not.toContain('VPN');
  });

  // Without -b, sqlcmd exits 0 even when a statement fails.
  it.each([
    [
      'an error SQL Server reports, though sqlcmd exits 0',
      sqlcmdResult('', [{ code: 'Msg 3013', message: 'BACKUP failed.' }]),
      'Msg 3013',
    ],
    [
      'sqlcmd exiting non-zero',
      { ...sqlcmdResult(''), exitCode: 137, stderr: 'Killed' },
      '137',
    ],
  ])('fails on %s', async (_, result, identifyingPart) => {
    sqlcmd.mockResolvedValueOnce(result);

    expect((await failureOf()).message).toContain(identifyingPart);
  });
});
