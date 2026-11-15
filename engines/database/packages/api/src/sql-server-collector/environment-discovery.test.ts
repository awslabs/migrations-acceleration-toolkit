/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockGetConnection = vi.fn();
const mockGetCredentials = vi.fn();
const mockRunSqlFile = vi.fn();

vi.mock('./connection-manager.js', () => ({
  getConnection: (...args: unknown[]) => mockGetConnection(...args),
}));

vi.mock('./credential-store.js', () => ({
  credentialStore: {
    getCredentials: (...args: unknown[]) => mockGetCredentials(...args),
  },
}));

vi.mock('./sqlcmd-executor.js', () => ({
  runSqlFile: (...args: unknown[]) => mockRunSqlFile(...args),
}));

// ─── Import module under test ───────────────────────────────────────────────

let parseDiscoveryOutput: (typeof import('./environment-discovery.js'))['parseDiscoveryOutput'];
let discoverEnvironment: (typeof import('./environment-discovery.js'))['discoverEnvironment'];

const CONNECTION_ID = '550e8400-e29b-41d4-a716-446655440000';

function makeConfig() {
  return {
    id: CONNECTION_ID,
    name: 'test',
    host: 'db.example.com',
    port: 1433,
    username: 'sa',
    encrypt: true,
    trustServerCertificate: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./environment-discovery.js');
  parseDiscoveryOutput = mod.parseDiscoveryOutput;
  discoverEnvironment = mod.discoverEnvironment;
});

// ─── parseDiscoveryOutput ───────────────────────────────────────────────────

describe('parseDiscoveryOutput', () => {
  it('parses a full environment with databases', () => {
    const stdout = [
      'VERSION=15.0.2000.5',
      'PRODUCT_LEVEL=RTM',
      'EDITION=Enterprise Edition (64-bit)',
      'ENGINE_EDITION=3',
      'INSTANCE_NAME=MSSQLSERVER',
      'HOST_NAME=DBHOST01',
      'IS_CLUSTERED=0',
      'IS_HADR_ENABLED=1',
      'DB=AppDb|ONLINE|1024',
      'DB=ReportDb|ONLINE|512',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout);

    expect(result.version).toBe('15.0.2000.5');
    expect(result.productLevel).toBe('RTM');
    expect(result.edition).toBe('Enterprise Edition (64-bit)');
    expect(result.engineEdition).toBe(3);
    expect(result.instanceName).toBe('MSSQLSERVER');
    expect(result.hostName).toBe('DBHOST01');
    expect(result.isClustered).toBe(false);
    expect(result.isHadrEnabled).toBe(true);
    expect(result.databaseCount).toBe(2);
    expect(result.databases).toEqual([
      { name: 'AppDb', state: 'ONLINE', sizeMb: 1024 },
      { name: 'ReportDb', state: 'ONLINE', sizeMb: 512 },
    ]);
  });

  it('parses clustered flag as true', () => {
    const result = parseDiscoveryOutput('IS_CLUSTERED=1');
    expect(result.isClustered).toBe(true);
  });

  it('defaults missing keys to empty/false and empty databases', () => {
    const result = parseDiscoveryOutput('');
    expect(result.version).toBe('');
    expect(result.isClustered).toBe(false);
    expect(result.isHadrEnabled).toBe(false);
    expect(result.databaseCount).toBe(0);
    expect(result.databases).toEqual([]);
  });

  it('ignores DB lines with fewer than 3 parts', () => {
    const result = parseDiscoveryOutput('DB=Incomplete|ONLINE');
    expect(result.databases).toEqual([]);
  });
});

// ─── discoverEnvironment ────────────────────────────────────────────────────

describe('discoverEnvironment', () => {
  it('runs the discovery script and returns parsed info', async () => {
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'sa', password: 'x' });
    mockRunSqlFile.mockResolvedValue({
      stdout:
        'VERSION=15.0.2000.5\nEDITION=Standard Edition\nDB=AppDb|ONLINE|100',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await discoverEnvironment({ connectionId: CONNECTION_ID });

    expect(result.version).toBe('15.0.2000.5');
    expect(result.edition).toBe('Standard Edition');
    expect(result.databaseCount).toBe(1);
    expect(mockRunSqlFile).toHaveBeenCalledOnce();
  });

  it('throws on a login-failed (Msg 18456) error', async () => {
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'sa', password: 'x' });
    mockRunSqlFile.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [{ code: 'Msg 18456', message: 'Login failed' }],
    });

    await expect(
      discoverEnvironment({ connectionId: CONNECTION_ID }),
    ).rejects.toThrow('Environment discovery failed');
  });

  it('throws on a Sqlcmd connectivity error', async () => {
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'sa', password: 'x' });
    mockRunSqlFile.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [{ code: 'Sqlcmd', message: 'network failure' }],
    });

    await expect(
      discoverEnvironment({ connectionId: CONNECTION_ID }),
    ).rejects.toThrow('Environment discovery failed');
  });

  it('ignores non-fatal errors from optional views', async () => {
    mockGetConnection.mockResolvedValue(makeConfig());
    mockGetCredentials.mockResolvedValue({ username: 'sa', password: 'x' });
    mockRunSqlFile.mockResolvedValue({
      stdout: 'VERSION=15.0.2000.5',
      stderr: '',
      exitCode: 0,
      errors: [
        { code: 'Msg 300', message: 'permission denied on optional view' },
      ],
    });

    const result = await discoverEnvironment({ connectionId: CONNECTION_ID });
    expect(result.version).toBe('15.0.2000.5');
  });
});
