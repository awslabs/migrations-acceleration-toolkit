/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockGetConnection = vi.fn();
const mockGetCredentials = vi.fn();
const mockRunSqlInline = vi.fn();
const mockDiscoverEnvironment = vi.fn();

vi.mock('./connection-manager.js', () => ({
  getConnection: (...args: unknown[]) => mockGetConnection(...args),
}));

vi.mock('./credential-store.js', () => ({
  credentialStore: {
    getCredentials: (...args: unknown[]) => mockGetCredentials(...args),
  },
}));

vi.mock('./sqlcmd-executor.js', () => ({
  runSqlInline: (...args: unknown[]) => mockRunSqlInline(...args),
  // Pure helper — use the real bracket-escaping behaviour in these tests.
  quoteSqlIdentifier: (name: string) => `[${name.replace(/\]/g, ']]')}]`,
  escapeSqlLiteral: (value: string) => value.replace(/'/g, "''"),
}));

vi.mock('./environment-discovery.js', () => ({
  discoverEnvironment: (...args: unknown[]) => mockDiscoverEnvironment(...args),
}));

// ─── Import module under test ───────────────────────────────────────────────

let PERMISSION_TARGETS: (typeof import('./permission-checker.js'))['PERMISSION_TARGETS'];
let buildPermissionCheckSql: (typeof import('./permission-checker.js'))['buildPermissionCheckSql'];
let parsePermissionCheckOutput: (typeof import('./permission-checker.js'))['parsePermissionCheckOutput'];
let buildMissingGrant: (typeof import('./permission-checker.js'))['buildMissingGrant'];
let checkPermissions: (typeof import('./permission-checker.js'))['checkPermissions'];
let assertSafeViewName: (typeof import('./permission-checker.js'))['assertSafeViewName'];

const CONNECTION_ID = '550e8400-e29b-41d4-a716-446655440000';

function makeConfig() {
  return {
    id: CONNECTION_ID,
    name: 'test',
    host: 'db.example.com',
    port: 1433,
    username: 'mat_collector',
    encrypt: true,
    trustServerCertificate: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeEnvironment() {
  return {
    version: '15.0.2000.5',
    productLevel: 'RTM',
    edition: 'Standard Edition',
    engineEdition: 2,
    instanceName: 'MSSQLSERVER',
    hostName: 'DBHOST',
    isClustered: false,
    isHadrEnabled: false,
    databaseCount: 1,
    databases: [{ name: 'AppDb', state: 'ONLINE', sizeMb: 100 }],
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./permission-checker.js');
  PERMISSION_TARGETS = mod.PERMISSION_TARGETS;
  buildPermissionCheckSql = mod.buildPermissionCheckSql;
  assertSafeViewName = mod.assertSafeViewName;
  parsePermissionCheckOutput = mod.parsePermissionCheckOutput;
  buildMissingGrant = mod.buildMissingGrant;
  checkPermissions = mod.checkPermissions;
});

// ─── buildPermissionCheckSql ──────────────────────────────────────────────────

describe('buildPermissionCheckSql', () => {
  it('emits a probe for each distinct view', () => {
    const sql = buildPermissionCheckSql();
    const distinctViews = new Set(PERMISSION_TARGETS.map((t) => t.view));
    for (const view of distinctViews) {
      expect(sql).toContain(`FROM ${view}`);
      expect(sql).toContain(`CHECK_OK=${view}`);
    }
  });

  it('does not probe the same view twice', () => {
    const sql = buildPermissionCheckSql();
    // sys.dm_os_performance_counters appears twice in targets but once in SQL.
    const occurrences =
      sql.split('CHECK_OK=sys.dm_os_performance_counters').length - 1;
    expect(occurrences).toBe(1);
  });

  it('wraps probes in TRY/CATCH', () => {
    const sql = buildPermissionCheckSql();
    expect(sql).toContain('BEGIN TRY');
    expect(sql).toContain('BEGIN CATCH');
  });

  it('passes arguments to the table-valued function DMV probe', () => {
    // sys.dm_io_virtual_file_stats is a TVF; probing it without arguments
    // raises Msg 216 (compile-time), which TRY/CATCH cannot trap.
    const sql = buildPermissionCheckSql();
    expect(sql).toContain(
      'SELECT COUNT(*) FROM sys.dm_io_virtual_file_stats(NULL, NULL)',
    );
    // The bare, argument-less form must NOT appear.
    expect(sql).not.toMatch(/FROM sys\.dm_io_virtual_file_stats\)/);
  });

  it('separates each probe into its own GO batch', () => {
    // Per-batch isolation ensures a compile error in one probe cannot abort
    // the remaining probes.
    const sql = buildPermissionCheckSql();
    const distinctViews = new Set(PERMISSION_TARGETS.map((t) => t.view));
    const goCount = sql.split('\n').filter((l) => l.trim() === 'GO').length;
    // One GO after the SET NOCOUNT preamble + one per distinct view.
    expect(goCount).toBe(distinctViews.size + 1);
  });

  it('only contains safe, hardcoded view names', () => {
    // Every shipped target must be a plain dotted identifier, so the default
    // probe's `FROM <view>` interpolation is injection-safe by construction.
    for (const target of PERMISSION_TARGETS) {
      expect(() => assertSafeViewName(target.view)).not.toThrow();
    }
  });
});

// ─── assertSafeViewName (SQL-injection guard) ─────────────────────────────────

describe('assertSafeViewName', () => {
  it('accepts plain dotted identifiers', () => {
    for (const ok of ['sys.databases', 'dbo.MyView', 'master_files', 'a.b.c']) {
      expect(() => assertSafeViewName(ok)).not.toThrow();
    }
  });

  it('rejects names that could break out of the FROM clause', () => {
    for (const bad of [
      'sys.databases; DROP TABLE users',
      'sys.databases--',
      "sys.databases WHERE 1=1 OR ''='",
      '[sys].[databases]',
      'sys.databases ',
      '1bad',
      'sys..databases',
      "sys.databases'",
    ]) {
      expect(() => assertSafeViewName(bad)).toThrow(/Unsafe permission target/);
    }
  });
});

// ─── parsePermissionCheckOutput ───────────────────────────────────────────────

describe('parsePermissionCheckOutput', () => {
  it('collects CHECK_OK lines into a set', () => {
    const stdout = [
      'CHECK_OK=sys.databases',
      'CHECK_FAIL=sys.dm_os_sys_info',
      'CHECK_OK=sys.master_files',
    ].join('\n');
    const granted = parsePermissionCheckOutput(stdout);
    expect(granted.has('sys.databases')).toBe(true);
    expect(granted.has('sys.master_files')).toBe(true);
    expect(granted.has('sys.dm_os_sys_info')).toBe(false);
  });

  it('returns an empty set for no matches', () => {
    expect(parsePermissionCheckOutput('nothing here').size).toBe(0);
  });
});

// ─── buildMissingGrant ────────────────────────────────────────────────────────

describe('buildMissingGrant', () => {
  it('builds a server-level GRANT for a target', () => {
    const target = {
      view: 'sys.dm_os_sys_info',
      purpose: 'x',
      required: true,
      grant: 'VIEW SERVER STATE',
    };
    expect(buildMissingGrant(target, 'mat_collector')).toBe(
      'GRANT VIEW SERVER STATE TO [mat_collector];',
    );
  });

  it('escapes closing brackets in the username (SQL injection)', () => {
    const target = {
      view: 'sys.dm_os_sys_info',
      purpose: 'x',
      required: true,
      grant: 'VIEW SERVER STATE',
    };
    expect(buildMissingGrant(target, 'user]; DROP LOGIN [sa]--')).toBe(
      'GRANT VIEW SERVER STATE TO [user]]; DROP LOGIN [sa]]--];',
    );
  });
});

// ─── checkPermissions ─────────────────────────────────────────────────────────

describe('checkPermissions', () => {
  it('marks all granted when every view probe succeeds', async () => {
    mockDiscoverEnvironment.mockResolvedValue(makeEnvironment());
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'x', password: 'y' });

    const okLines = [...new Set(PERMISSION_TARGETS.map((t) => t.view))]
      .map((v) => `CHECK_OK=${v}`)
      .join('\n');
    mockRunSqlInline.mockResolvedValue({
      stdout: okLines,
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId: CONNECTION_ID });
    expect(result.allRequiredGranted).toBe(true);
    expect(result.missingGrants).toEqual([]);
    expect(result.environment.version).toBe('15.0.2000.5');
  });

  it('reports required-missing and emits dedup GRANT statements', async () => {
    mockDiscoverEnvironment.mockResolvedValue(makeEnvironment());
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'x', password: 'y' });

    // Only sys.databases granted; everything else fails.
    mockRunSqlInline.mockResolvedValue({
      stdout: 'CHECK_OK=sys.databases',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await checkPermissions({ connectionId: CONNECTION_ID });
    expect(result.allRequiredGranted).toBe(false);

    // GRANT statements should be de-duplicated by permission.
    const unique = new Set(result.missingGrants);
    expect(unique.size).toBe(result.missingGrants.length);
    expect(result.missingGrants).toContain(
      'GRANT VIEW SERVER STATE TO [mat_collector];',
    );
  });
});
