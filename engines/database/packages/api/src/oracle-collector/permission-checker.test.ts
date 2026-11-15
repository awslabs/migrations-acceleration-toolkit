/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockDiscoverEnvironment = vi.fn();
const mockGetConnection = vi.fn();
const mockGetCredentials = vi.fn();
const mockBuildConnectString = vi.fn();
const mockRunSqlInline = vi.fn();

vi.mock('./environment-discovery.js', () => ({
  discoverEnvironment: (...args: unknown[]) => mockDiscoverEnvironment(...args),
}));

vi.mock('./connection-manager.js', () => ({
  getConnection: (...args: unknown[]) => mockGetConnection(...args),
}));

vi.mock('./credential-store.js', () => ({
  credentialStore: {
    getCredentials: (...args: unknown[]) => mockGetCredentials(...args),
  },
}));

vi.mock('./sqlplus-executor.js', () => ({
  buildConnectString: (...args: unknown[]) => mockBuildConnectString(...args),
  runSqlInline: (...args: unknown[]) => mockRunSqlInline(...args),
}));

// ─── Import module under test ───────────────────────────────────────────────

let PERMISSION_TARGETS: (typeof import('./permission-checker.js'))['PERMISSION_TARGETS'];
let buildPermissionCheckSql: (typeof import('./permission-checker.js'))['buildPermissionCheckSql'];
let parsePermissionCheckOutput: (typeof import('./permission-checker.js'))['parsePermissionCheckOutput'];
let buildMissingGrant: (typeof import('./permission-checker.js'))['buildMissingGrant'];
let checkPermissions: (typeof import('./permission-checker.js'))['checkPermissions'];

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./permission-checker.js');
  PERMISSION_TARGETS = mod.PERMISSION_TARGETS;
  buildPermissionCheckSql = mod.buildPermissionCheckSql;
  parsePermissionCheckOutput = mod.parsePermissionCheckOutput;
  buildMissingGrant = mod.buildMissingGrant;
  checkPermissions = mod.checkPermissions;
});

// ─── parsePermissionCheckOutput ─────────────────────────────────────────────

describe('parsePermissionCheckOutput', () => {
  it('detects all granted views', () => {
    const stdout = [
      'CHECK_OK=V$INSTANCE',
      'CHECK_OK=V$DATABASE',
      'CHECK_OK=DBA_TABLES',
    ].join('\n');

    const granted = parsePermissionCheckOutput(stdout);

    expect(granted.has('V$INSTANCE')).toBe(true);
    expect(granted.has('V$DATABASE')).toBe(true);
    expect(granted.has('DBA_TABLES')).toBe(true);
    expect(granted.size).toBe(3);
  });

  it('identifies missing views (not in output)', () => {
    const stdout = [
      'CHECK_OK=V$INSTANCE',
      'ORA-00942: table or view does not exist',
    ].join('\n');

    const granted = parsePermissionCheckOutput(stdout);

    expect(granted.has('V$INSTANCE')).toBe(true);
    expect(granted.has('V$DATABASE')).toBe(false);
    expect(granted.size).toBe(1);
  });

  it('handles empty output', () => {
    const granted = parsePermissionCheckOutput('');
    expect(granted.size).toBe(0);
  });

  it('handles whitespace around CHECK_OK lines', () => {
    const stdout = '  CHECK_OK=V$INSTANCE  \n  CHECK_OK=DBA_TABLES  ';
    const granted = parsePermissionCheckOutput(stdout);
    expect(granted.has('V$INSTANCE')).toBe(true);
    expect(granted.has('DBA_TABLES')).toBe(true);
  });
});

// ─── buildPermissionCheckSql ────────────────────────────────────────────────

describe('buildPermissionCheckSql', () => {
  it('contains WHENEVER SQLERROR CONTINUE', () => {
    const sql = buildPermissionCheckSql();
    expect(sql).toContain('WHENEVER SQLERROR CONTINUE');
  });

  it('contains CHECK markers for all targets', () => {
    const sql = buildPermissionCheckSql();

    for (const target of PERMISSION_TARGETS) {
      expect(sql).toContain(`CHECK_START=${target.view}`);
      expect(sql).toContain(`CHECK_OK=${target.view}`);
    }
  });

  it('uses COUNT(*) with ROWNUM = 1 for each check to handle empty tables', () => {
    const sql = buildPermissionCheckSql();
    const checkCount = (
      sql.match(/SELECT COUNT\(\*\) FROM .+ WHERE ROWNUM = 1/g) ?? []
    ).length;
    expect(checkCount).toBe(PERMISSION_TARGETS.length);
  });

  it('ends with EXIT', () => {
    const sql = buildPermissionCheckSql();
    expect(sql).toMatch(/EXIT;\s*$/);
  });
});

// ─── buildMissingGrant ──────────────────────────────────────────────────────

describe('buildMissingGrant', () => {
  it('converts V$INSTANCE to SYS.V_$INSTANCE', () => {
    const grant = buildMissingGrant('V$INSTANCE', 'mat_collector');
    expect(grant).toBe('GRANT SELECT ON SYS.V_$INSTANCE TO mat_collector;');
  });

  it('converts GV$INSTANCE to SYS.GV_$INSTANCE', () => {
    const grant = buildMissingGrant('GV$INSTANCE', 'mat_collector');
    expect(grant).toBe('GRANT SELECT ON SYS.GV_$INSTANCE TO mat_collector;');
  });

  it('keeps DBA_ views as-is', () => {
    const grant = buildMissingGrant('DBA_TABLES', 'mat_collector');
    expect(grant).toBe('GRANT SELECT ON DBA_TABLES TO mat_collector;');
  });

  it('keeps DBA_HIST views as-is', () => {
    const grant = buildMissingGrant('DBA_HIST_SNAPSHOT', 'mat_collector');
    expect(grant).toBe('GRANT SELECT ON DBA_HIST_SNAPSHOT TO mat_collector;');
  });

  it('uses specified username', () => {
    const grant = buildMissingGrant('V$DATABASE', 'custom_user');
    expect(grant).toBe('GRANT SELECT ON SYS.V_$DATABASE TO custom_user;');
  });
});

// ─── checkPermissions ───────────────────────────────────────────────────────

describe('checkPermissions', () => {
  const connectionId = '550e8400-e29b-41d4-a716-446655440000';

  const mockEnvInfo = {
    version: '19.3.0.0.0',
    instanceName: 'ORCL',
    hostName: 'db-host',
    databaseName: 'ORCL',
    isCdb: false,
    isRac: false,
    nodeCount: 1,
    hasAwr: true,
    awrRetentionDays: 8,
    pdbs: [],
  };

  function setupMocks() {
    mockDiscoverEnvironment.mockResolvedValue(mockEnvInfo);

    mockGetConnection.mockResolvedValue({
      id: connectionId,
      name: 'test-conn',
      host: 'db.example.com',
      port: 1521,
      connectType: 'SERVICE_NAME',
      connectValue: 'ORCL',
      username: 'mat_collector',
      oracleVersion: '12c+',
      skipPdbDiscovery: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    mockGetCredentials.mockResolvedValue({
      username: 'mat_collector',
      password: 'secret',
    });

    mockBuildConnectString.mockReturnValue(
      'mat_collector/secret@db.example.com:1521/ORCL',
    );
  }

  it('returns allRequiredGranted=true when all views are accessible', async () => {
    setupMocks();

    const allCheckOk = PERMISSION_TARGETS.map((t) => `CHECK_OK=${t.view}`).join(
      '\n',
    );

    mockRunSqlInline.mockResolvedValue({
      stdout: allCheckOk,
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId });

    expect(result.allRequiredGranted).toBe(true);
    expect(result.missingGrants).toEqual([]);
    expect(result.environment).toEqual(mockEnvInfo);
    expect(result.permissions).toHaveLength(PERMISSION_TARGETS.length);
    expect(result.permissions.every((p) => p.granted)).toBe(true);
  });

  it('returns allRequiredGranted=false when required views are missing', async () => {
    setupMocks();

    // Only grant some non-required (AWR) views, miss V$INSTANCE
    const partialCheckOk = PERMISSION_TARGETS.filter(
      (t) => t.view !== 'V$INSTANCE',
    )
      .map((t) => `CHECK_OK=${t.view}`)
      .join('\n');

    mockRunSqlInline.mockResolvedValue({
      stdout: partialCheckOk,
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId });

    expect(result.allRequiredGranted).toBe(false);
    expect(result.missingGrants).toContain(
      'GRANT SELECT ON SYS.V_$INSTANCE TO mat_collector;',
    );

    const instancePerm = result.permissions.find(
      (p) => p.view === 'V$INSTANCE',
    );
    expect(instancePerm?.granted).toBe(false);
  });

  it('returns allRequiredGranted=true when only recommended views are missing', async () => {
    setupMocks();

    // Grant all required, skip AWR recommended views
    const requiredOnly = PERMISSION_TARGETS.filter((t) => t.required)
      .map((t) => `CHECK_OK=${t.view}`)
      .join('\n');

    mockRunSqlInline.mockResolvedValue({
      stdout: requiredOnly,
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId });

    expect(result.allRequiredGranted).toBe(true);
    expect(result.missingGrants.length).toBeGreaterThan(0);

    // All missing should be recommended (not required)
    const missingViews = result.permissions.filter((p) => !p.granted);
    expect(missingViews.every((p) => !p.required)).toBe(true);
  });

  it('calls discoverEnvironment first', async () => {
    setupMocks();

    const allCheckOk = PERMISSION_TARGETS.map((t) => `CHECK_OK=${t.view}`).join(
      '\n',
    );

    mockRunSqlInline.mockResolvedValue({
      stdout: allCheckOk,
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId });

    expect(mockDiscoverEnvironment).toHaveBeenCalledWith({
      connectionId,
    });
    expect(result.environment).toEqual(mockEnvInfo);
  });

  it('embeds environment in output', async () => {
    setupMocks();

    mockRunSqlInline.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId });

    expect(result.environment.version).toBe('19.3.0.0.0');
    expect(result.environment.instanceName).toBe('ORCL');
  });
});
