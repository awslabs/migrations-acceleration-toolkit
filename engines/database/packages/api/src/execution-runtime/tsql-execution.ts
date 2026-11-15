/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildServerTarget,
  runSqlInline,
  type ISqlCmdConnection,
} from '../sql-server-collector/sqlcmd-executor.js';
import { errorMessage, formatSqlErrors } from '../utils/errors.js';

const STATEMENT_TIMEOUT_MS = 60_000;
const CONNECTION_ADVICE =
  'Check that MAT can reach it, and that any VPN to it is connected.';
const CONNECTION_FAILURE_RE =
  /TCP Provider|SSL Provider|establish connection|Login timeout expired|not found or was not accessible/i;
const LOGIN_FAILED_RE = /Login failed/i;

/** The query never ran: MAT could not reach SQL Server, or it refused MAT's login. */
export class ConnectionFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionFailedError';
  }
}

/** SQL Server answered, so only the login is wrong. Callers that know its secret name it. */
export class LoginFailedError extends ConnectionFailedError {
  readonly refusal: string;

  constructor(server: string, reason: string) {
    const refusal = `SQL Server at ${server} refused MAT's login: ${reason}`;
    super(`${refusal} Check the login and password MAT connects to it with.`);
    this.name = 'LoginFailedError';
    this.refusal = refusal;
  }
}

/** Callers waiting longer, for a backup, say themselves what to do. */
export class StatementTimeoutError extends Error {
  readonly waited: string;

  constructor(timeoutMs: number, server: string) {
    const waited =
      timeoutMs < 3_600_000
        ? `${Math.round(timeoutMs / 60_000)} minute(s)`
        : `${(timeoutMs / 3_600_000).toFixed(1)} hours`;
    super(
      `MAT got no answer from SQL Server at ${server} in ${waited}.${timeoutMs <= STATEMENT_TIMEOUT_MS ? ` ${CONNECTION_ADVICE}` : ''}`,
    );
    this.name = 'StatementTimeoutError';
    this.waited = waited;
  }
}

export async function executeTSql(
  connection: ISqlCmdConnection,
  sql: string,
  timeoutMs = STATEMENT_TIMEOUT_MS,
): Promise<string> {
  const server = buildServerTarget(
    connection.host,
    connection.port,
    connection.instanceName,
  );
  const result = await runSqlInline(connection, sql, {
    timeout: timeoutMs,
    untruncatedResults: true,
  }).catch((error: unknown) => {
    // The only error sqlcmd-executor rejects with, other than failing to start.
    throw errorMessage(error).startsWith('sqlcmd timed out')
      ? new StatementTimeoutError(timeoutMs, server)
      : error;
  });
  const failedWith = (re: RegExp) =>
    result.errors.some(({ message }) => re.test(message));
  if (failedWith(LOGIN_FAILED_RE)) {
    throw new LoginFailedError(server, formatSqlErrors(result.errors));
  }
  if (failedWith(CONNECTION_FAILURE_RE)) {
    throw new ConnectionFailedError(
      `MAT could not connect to SQL Server at ${server}: ${formatSqlErrors(result.errors)} ${CONNECTION_ADVICE}`,
    );
  }
  if (result.errors.length > 0) {
    throw new Error(formatSqlErrors(result.errors));
  }
  if (result.exitCode !== 0) {
    throw new Error(
      `sqlcmd exited with ${result.exitCode}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}
