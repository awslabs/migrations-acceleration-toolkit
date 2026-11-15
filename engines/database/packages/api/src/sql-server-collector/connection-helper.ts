/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ISqlServerConnectionConfig } from '../schema/sqlserver-collector.js';
import type { ICredentials } from '../schema/sqlserver-collector.js';
import type { ISqlCmdConnection } from './sqlcmd-executor.js';

/**
 * Builds an ISqlCmdConnection from a stored connection config and its
 * credentials. Keeps the sqlcmd flags (encrypt/trust) alongside the login.
 */
export function buildConnection(
  config: Pick<
    ISqlServerConnectionConfig,
    'host' | 'port' | 'instanceName' | 'encrypt' | 'trustServerCertificate'
  >,
  creds: ICredentials,
): ISqlCmdConnection {
  return {
    username: creds.username,
    password: creds.password,
    host: config.host,
    port: config.port,
    instanceName: config.instanceName,
    encrypt: config.encrypt,
    trustServerCertificate: config.trustServerCertificate,
  };
}
