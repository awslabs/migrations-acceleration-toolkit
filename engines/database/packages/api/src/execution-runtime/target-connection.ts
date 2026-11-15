/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { buildConnectString } from '../oracle-collector/sqlplus-executor.js';
import type { ITargetDbSecret } from '../schema/execution-tasks.js';

/**
 * The service name RDS for Oracle creates when the CDK stack doesn't set
 * `databaseName` — rds-stack.ts.template deliberately leaves it unset (DBName
 * is replace-on-change), so RDS applies its own default. Used only as the
 * fallback for stacks deployed before the `DatabaseName` Output existed.
 */
export const DEFAULT_TARGET_SERVICE_NAME = 'ORCL';

/**
 * The Target RDS service name for a SQL*Plus connect string (§6.4.1 B3
 * Import, §5.5 F3 validation).
 *
 * NOT `record.dbIdentifier`: that's the Source database/PDB name (e.g.
 * `FREEPDB1`) and names nothing on the Target — connecting to it yields
 * `ORA-12514: listener does not currently know of service requested`, so
 * every Target-side task fails at connect time. The real value is the RDS
 * instance's DBName, published as the RDS stack's `DatabaseName` Output
 * (§6.7.3's "deploy-time values MAT can't derive" rule).
 */
export function resolveTargetServiceName(
  rdsOutputs: Record<string, string>,
): string {
  return rdsOutputs.DatabaseName?.trim() || DEFAULT_TARGET_SERVICE_NAME;
}

/**
 * Target RDS connect string, shared by a2ImportToRds and af3DataValidation
 * so the service-name resolution above can't drift between them.
 */
export function resolveTargetEndpoint(rdsOutputs: Record<string, string>): {
  host: string;
  port: number;
} {
  if (!rdsOutputs.EndpointAddress || !rdsOutputs.EndpointPort) {
    throw new Error(
      'EndpointAddress/EndpointPort Outputs missing from the Target RDS stack — cannot build a Target connect string.',
    );
  }
  return {
    host: rdsOutputs.EndpointAddress,
    port: Number(rdsOutputs.EndpointPort),
  };
}

export function buildTargetConnectString(
  targetSecret: ITargetDbSecret,
  rdsOutputs: Record<string, string>,
): string {
  const { host, port } = resolveTargetEndpoint(rdsOutputs);
  return buildConnectString(
    targetSecret.username,
    targetSecret.password,
    host,
    port,
    'SERVICE_NAME',
    resolveTargetServiceName(rdsOutputs),
  );
}
