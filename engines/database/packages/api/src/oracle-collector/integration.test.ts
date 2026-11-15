/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * MR3 Integration Tests
 *
 * Runs against a real Oracle DB via Docker.
 * Prerequisites:
 *   docker start bedrock-db-migration-assistant-oracledb-1
 *
 * Container: Oracle Free 26ai (23c), CDB=YES, PDB=FREEPDB1
 * SYS password: welcome123, SID: FREE, port: 1521
 *
 * Run:
 *   npx vitest run src/oracle-collector/integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildConnectString, parseOracleErrors } from './sqlplus-executor.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDiscoveryOutput } from './environment-discovery.js';
import { generateUserCreationScript } from './user-provisioner.js';
import {
  PERMISSION_TARGETS,
  buildPermissionCheckSql,
  parsePermissionCheckOutput,
  buildMissingGrant,
} from './permission-checker.js';

const execFileAsync = promisify(execFile);

// ─── Docker SQL*Plus Helper ─────────────────────────────────────────────────

const CONTAINER = 'bedrock-db-migration-assistant-oracledb-1';
const DBA_USER = 'sys';
const DBA_PASS = 'welcome123';
const HOST = 'localhost';
const PORT = 1521;
const CDB_SERVICE = 'FREE';
const PDB_SERVICE = 'FREEPDB1';

async function isContainerRunning(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{.State.Running}}',
      CONTAINER,
    ]);
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Execute SQL via docker exec + sqlplus inside the Oracle container.
 * Pipes SQL through stdin to avoid bash escaping issues with complex SQL.
 */
async function dockerSqlplus(
  sql: string,
  options?: {
    readonly username?: string;
    readonly password?: string;
    readonly asSysdba?: boolean;
    readonly service?: string;
  },
): Promise<{ stdout: string; stderr: string }> {
  const user = options?.username ?? DBA_USER;
  const pass = options?.password ?? DBA_PASS;
  const sysdba = options?.asSysdba ?? user === DBA_USER;
  const service = options?.service ?? CDB_SERVICE;

  const connStr = sysdba
    ? `${user}/${pass}@${HOST}:${PORT}/${service} as sysdba`
    : `${user}/${pass}@${HOST}:${PORT}/${service}`;

  return new Promise((resolve, reject) => {
    const proc = execFile(
      'docker',
      ['exec', '-i', CONTAINER, 'sqlplus', '-S', connStr],
      { timeout: 30_000 },
      (error, stdout, stderr) => {
        if (error && !stdout) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    proc.stdin?.write(sql);
    proc.stdin?.write('\n');
    proc.stdin?.end();
  });
}

// ─── Test User Management ───────────────────────────────────────────────────

const TEST_USER = 'MAT_INTTEST';
const TEST_PASS = 'IntTest_2026';

async function dropTestUserIfExists(): Promise<void> {
  await dockerSqlplus(
    `BEGIN EXECUTE IMMEDIATE 'DROP USER ${TEST_USER} CASCADE'; EXCEPTION WHEN OTHERS THEN NULL; END;\n/\nEXIT;`,
    { service: PDB_SERVICE },
  );
}

// ─── Preflight Check ────────────────────────────────────────────────────────

let containerAvailable = false;

async function checkContainer(): Promise<boolean> {
  if (containerAvailable) {
    return true;
  }
  containerAvailable = await isContainerRunning();
  return containerAvailable;
}

// ─── User Provisioner Integration ───────────────────────────────────────────

describe('User Provisioner (integration)', () => {
  beforeAll(async () => {
    if (!(await checkContainer())) {
      return;
    }
    await dropTestUserIfExists();
  }, 60_000);

  afterAll(async () => {
    if (!containerAvailable) {
      return;
    }
    await dropTestUserIfExists();
  }, 30_000);

  it('generateUserCreationScript produces valid SQL that executes without errors', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = generateUserCreationScript({
      username: TEST_USER,
      password: TEST_PASS,
    });

    // Execute in PDB to avoid CDB ORA-65096 (C## prefix requirement)
    const { stdout } = await dockerSqlplus(sql, { service: PDB_SERVICE });
    const errors = parseOracleErrors(stdout);

    // Filter out ORA-65040 (SET CONTAINER harmless on PDB)
    const realErrors = errors.filter((e) => e.code !== 'ORA-65040');

    expect(realErrors).toEqual([]);

    // Verify user was created
    const { stdout: checkStdout } = await dockerSqlplus(
      `SELECT USERNAME FROM DBA_USERS WHERE USERNAME = '${TEST_USER}';\nEXIT;`,
      { service: PDB_SERVICE },
    );
    expect(checkStdout).toContain(TEST_USER);
  }, 30_000);

  it('generated user can connect and has CREATE SESSION', async () => {
    if (!containerAvailable) {
      return;
    }

    const { stdout } = await dockerSqlplus(
      'SELECT 1 AS CONNECTED FROM DUAL;\nEXIT;',
      {
        username: TEST_USER,
        password: TEST_PASS,
        asSysdba: false,
        service: PDB_SERVICE,
      },
    );
    expect(stdout).toContain('1');
  }, 15_000);

  it('running script again produces ORA-01920 (user exists)', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = generateUserCreationScript({
      username: TEST_USER,
      password: TEST_PASS,
    });

    const { stdout } = await dockerSqlplus(sql, { service: PDB_SERVICE });
    const errors = parseOracleErrors(stdout);

    const userExistsError = errors.find((e) => e.code === 'ORA-01920');
    expect(userExistsError).toBeDefined();
  }, 30_000);
});

// ─── Environment Discovery Integration ──────────────────────────────────────

describe('Environment Discovery (integration)', () => {
  beforeAll(async () => {
    await checkContainer();
  }, 30_000);

  it('discovery_12c.sql + parseDiscoveryOutput returns correct environment info', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = await fs.readFile(
      path.join(__dirname, 'scripts', 'discovery_12c.sql'),
      'utf-8',
    );
    const { stdout } = await dockerSqlplus(sql);
    const env = parseDiscoveryOutput(stdout, false);

    expect(env.version).toMatch(/^23\./);
    expect(env.instanceName).toBe('FREE');
    expect(env.databaseName).toBe('FREE');
    expect(env.isCdb).toBe(true);
    expect(env.isRac).toBe(false);
    expect(env.nodeCount).toBe(1);
    expect(env.hostName).toBeTruthy();

    // PDB discovery
    expect(env.pdbs.length).toBeGreaterThanOrEqual(1);
    const freepdb = env.pdbs.find((p) => p.name === 'FREEPDB1');
    expect(freepdb).toBeDefined();
    expect(freepdb?.conId).toBe(3);
    expect(freepdb?.openMode).toContain('READ WRITE');
  }, 30_000);

  it('skipPdbDiscovery=true filters PDB entries from parsed output', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = await fs.readFile(
      path.join(__dirname, 'scripts', 'discovery_12c.sql'),
      'utf-8',
    );
    const { stdout } = await dockerSqlplus(sql);
    const env = parseDiscoveryOutput(stdout, true);

    expect(env.version).toMatch(/^23\./);
    expect(env.pdbs).toEqual([]);
  }, 30_000);

  it('11g SQL variant still works on 23c (fallback paths)', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = await fs.readFile(
      path.join(__dirname, 'scripts', 'discovery_11g.sql'),
      'utf-8',
    );
    const { stdout } = await dockerSqlplus(sql);
    const env = parseDiscoveryOutput(stdout, false);

    // 11g variant uses CDB=NO from DUAL
    expect(env.isCdb).toBe(false);
    expect(env.pdbs).toEqual([]);
    // But version still comes through
    expect(env.version).toMatch(/^23\./);
  }, 30_000);
});

// ─── Permission Checker Integration ─────────────────────────────────────────

describe('Permission Checker (integration)', () => {
  beforeAll(async () => {
    await checkContainer();
  }, 30_000);

  it('SYS user has all permissions', async () => {
    if (!containerAvailable) {
      return;
    }

    const sql = buildPermissionCheckSql();
    const { stdout } = await dockerSqlplus(sql);
    const granted = parsePermissionCheckOutput(stdout);

    for (const target of PERMISSION_TARGETS) {
      expect(
        granted.has(target.view),
        `Expected SYS to have access to ${target.view}`,
      ).toBe(true);
    }
  }, 30_000);

  it('test user has granted permissions', async () => {
    if (!containerAvailable) {
      return;
    }

    // Ensure test user exists with grants in PDB
    await dropTestUserIfExists();
    const createSql = generateUserCreationScript({
      username: TEST_USER,
      password: TEST_PASS,
    });
    await dockerSqlplus(createSql, { service: PDB_SERVICE });

    const sql = buildPermissionCheckSql();
    const { stdout } = await dockerSqlplus(sql, {
      username: TEST_USER,
      password: TEST_PASS,
      asSysdba: false,
      service: PDB_SERVICE,
    });
    const granted = parsePermissionCheckOutput(stdout);

    const requiredTargets = PERMISSION_TARGETS.filter((t) => t.required);
    for (const target of requiredTargets) {
      expect(
        granted.has(target.view),
        `Expected ${target.view} to be granted to ${TEST_USER}`,
      ).toBe(true);
    }
  }, 60_000);

  it('user without grants has missing permissions', async () => {
    if (!containerAvailable) {
      return;
    }

    const bareUser = 'MAT_BARE_TEST';
    const barePass = 'BareTest_2026';

    await dockerSqlplus(
      `BEGIN EXECUTE IMMEDIATE 'DROP USER ${bareUser} CASCADE'; EXCEPTION WHEN OTHERS THEN NULL; END;\n/\nEXIT;`,
      { service: PDB_SERVICE },
    );
    await dockerSqlplus(
      `CREATE USER ${bareUser} IDENTIFIED BY "${barePass}";\nGRANT CREATE SESSION TO ${bareUser};\nEXIT;`,
      { service: PDB_SERVICE },
    );

    try {
      const sql = buildPermissionCheckSql();
      const { stdout } = await dockerSqlplus(sql, {
        username: bareUser,
        password: barePass,
        asSysdba: false,
        service: PDB_SERVICE,
      });
      const granted = parsePermissionCheckOutput(stdout);

      expect(granted.has('DBA_TABLES')).toBe(false);
      expect(granted.has('DBA_HIST_SNAPSHOT')).toBe(false);

      const grant = buildMissingGrant('V$INSTANCE', bareUser);
      expect(grant).toBe(`GRANT SELECT ON SYS.V_$INSTANCE TO ${bareUser};`);
    } finally {
      await dockerSqlplus(`DROP USER ${bareUser} CASCADE;\nEXIT;`, {
        service: PDB_SERVICE,
      });
    }
  }, 30_000);
});

// ─── buildConnectString Integration ─────────────────────────────────────────

describe('buildConnectString (integration)', () => {
  it('SERVICE_NAME format is correct', () => {
    const connStr = buildConnectString(
      DBA_USER,
      DBA_PASS,
      HOST,
      PORT,
      'SERVICE_NAME',
      CDB_SERVICE,
    );
    expect(connStr).toBe(
      `${DBA_USER}/${DBA_PASS}@${HOST}:${PORT}/${CDB_SERVICE}`,
    );
  });
});
