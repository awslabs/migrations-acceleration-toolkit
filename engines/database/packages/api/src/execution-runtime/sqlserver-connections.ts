/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { buildConnection } from '../sql-server-collector/connection-helper.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import { readCfnStackOutputs } from './cfn-outputs.js';
import {
  getSqlServerSourceDbSecret,
  sourceDbSecretName,
} from './source-db-secret.js';
import type { ITargetAccount } from './target-account.js';
import { resolveTargetEndpoint } from './target-connection.js';
import { getTargetDbSecret } from './target-db-secret.js';

export async function buildSqlServerTargetConnection(
  account: ITargetAccount,
): Promise<ISqlCmdConnection> {
  const [targetSecret, rdsOutputs] = await Promise.all([
    getTargetDbSecret(account.projectName, account.credentials, account.region),
    readCfnStackOutputs(
      `${account.projectName}-rds`,
      account.credentials,
      account.region,
    ),
  ]);
  const { host, port } = resolveTargetEndpoint(rdsOutputs);
  return buildConnection(
    { host, port, encrypt: true, trustServerCertificate: false },
    targetSecret,
  );
}

async function buildSqlServerSourceConnection(
  account: ITargetAccount,
): Promise<ISqlCmdConnection | undefined> {
  const sourceSecret = await getSqlServerSourceDbSecret(
    account.projectName,
    account.credentials,
    account.region,
  ).catch((error: unknown) => {
    throw sourceSecretError(error, sourceDbSecretName(account.projectName));
  });
  if (!sourceSecret) return undefined;
  return buildConnection(
    {
      host: sourceSecret.host,
      port: sourceSecret.port,
      encrypt: true,
      trustServerCertificate: sourceSecret.trustServerCertificate,
    },
    sourceSecret,
  );
}

/** MAT's login is not in the server's source secret yet. */
export class SourceLoginMissingError extends Error {}

/** Through MAT's login, which the setup script creates on the source. */
export async function connectToSource(
  account: ITargetAccount,
): Promise<ISqlCmdConnection> {
  const connection = await buildSqlServerSourceConnection(account);
  if (!connection) {
    throw new SourceLoginMissingError(
      `MAT's login is not in ${sourceDbSecretName(account.projectName)} yet. Run the setup script on the source, then put the login and password it created in the secret.`,
    );
  }
  return connection;
}

/**
 * The secret is in the stacks only, and readable by MAT's role only, when the
 * IaC was generated with Hybrid data migration = Yes for the server.
 */
function sourceSecretError(error: unknown, secretName: string): Error {
  const name = (error as { name?: string }).name;
  if (
    name === 'ResourceNotFoundException' ||
    name === 'AccessDeniedException'
  ) {
    return new Error(
      `MAT cannot read ${secretName} in the target account (${name}). Generate the IaC again with Hybrid data migration = Yes for this server, and deploy it.`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}
