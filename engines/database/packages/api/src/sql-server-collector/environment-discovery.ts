/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import path from 'node:path';
import type {
  IEnvironmentInfo,
  IDatabaseInfo,
} from '../schema/sqlserver-collector.js';
import { getConnection } from './connection-manager.js';
import { credentialStore } from './credential-store.js';
import { buildConnection } from './connection-helper.js';
import { runSqlFile } from './sqlcmd-executor.js';
import { formatSqlErrors } from '../utils/errors.js';

// ─── SQL File Selection ─────────────────────────────────────────────────────

function getDiscoveryScriptPath(): string {
  return path.join(__dirname, 'scripts', 'discovery.sql');
}

// ─── Output Parsing ─────────────────────────────────────────────────────────

function parseBool(value: string | undefined): boolean {
  if (value == null) {
    return false;
  }
  const v = value.trim().toUpperCase();
  return v === '1' || v === 'TRUE' || v === 'YES';
}

export function parseDiscoveryOutput(stdout: string): IEnvironmentInfo {
  const kvMap = new Map<string, string>();
  const databases: IDatabaseInfo[] = [];

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();

    if (line.startsWith('DB=')) {
      const dbValue = line.slice(3);
      const parts = dbValue.split('|');
      if (parts.length >= 3) {
        databases.push({
          name: parts[0],
          state: parts[1],
          sizeMb: parseInt(parts[2], 10) || 0,
        });
      }
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx);
      const value = line.slice(eqIdx + 1);
      kvMap.set(key, value);
    }
  }

  const version = kvMap.get('VERSION') ?? '';
  const productLevel = kvMap.get('PRODUCT_LEVEL') ?? '';
  const edition = kvMap.get('EDITION') ?? '';
  const engineEdition = parseInt(kvMap.get('ENGINE_EDITION') ?? '0', 10) || 0;
  const instanceName = kvMap.get('INSTANCE_NAME') ?? '';
  const hostName = kvMap.get('HOST_NAME') ?? '';
  const isClustered = parseBool(kvMap.get('IS_CLUSTERED'));
  const isHadrEnabled = parseBool(kvMap.get('IS_HADR_ENABLED'));

  return {
    version,
    productLevel,
    edition,
    engineEdition,
    instanceName,
    hostName,
    isClustered,
    isHadrEnabled,
    databaseCount: databases.length,
    databases,
  };
}

// ─── Public API ─────────────────────────────────────────────────────────────

export async function discoverEnvironment(input: {
  readonly connectionId: string;
  readonly timeout?: number;
}): Promise<IEnvironmentInfo> {
  const config = await getConnection(input.connectionId);
  const creds = await credentialStore.getCredentials(input.connectionId);
  const connection = buildConnection(config, creds);

  const scriptPath = getDiscoveryScriptPath();
  const result = await runSqlFile(connection, scriptPath, {
    timeout: input.timeout ?? 30_000,
  });

  // Login/connection failures (Msg 18456 = login failed, Msg 4060 = cannot open
  // database, Sqlcmd errors = network/TLS) are fatal. Errors from optional views
  // do not stop discovery because the script uses defensive ISNULL wrapping.
  const fatalErrors = result.errors.filter(
    (e) =>
      e.code === 'Msg 18456' ||
      e.code === 'Msg 4060' ||
      e.code === 'Msg 4064' ||
      e.code === 'Sqlcmd',
  );

  if (fatalErrors.length > 0) {
    throw new Error(
      `Environment discovery failed: ${formatSqlErrors(fatalErrors)}`,
    );
  }

  return parseDiscoveryOutput(result.stdout);
}
