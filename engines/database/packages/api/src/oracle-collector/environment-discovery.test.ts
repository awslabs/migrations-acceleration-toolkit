/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockGetConnection = vi.fn();
const mockGetCredentials = vi.fn();
const mockBuildConnectString = vi.fn();
const mockRunSqlFile = vi.fn();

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
  runSqlFile: (...args: unknown[]) => mockRunSqlFile(...args),
}));

// ─── Import module under test ───────────────────────────────────────────────

let parseDiscoveryOutput: (typeof import('./environment-discovery.js'))['parseDiscoveryOutput'];
let discoverEnvironment: (typeof import('./environment-discovery.js'))['discoverEnvironment'];

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();

  const mod = await import('./environment-discovery.js');
  parseDiscoveryOutput = mod.parseDiscoveryOutput;
  discoverEnvironment = mod.discoverEnvironment;
});

// ─── parseDiscoveryOutput ───────────────────────────────────────────────────

describe('parseDiscoveryOutput', () => {
  it('parses 12c+ CDB with PDBs', () => {
    const stdout = [
      'VERSION=19.3.0.0.0',
      'INSTANCE_NAME=ORCL',
      'HOST_NAME=db-host-01',
      'DATABASE_NAME=ORCLDB',
      'CDB=YES',
      'CLUSTER_DATABASE=FALSE',
      'NODE_COUNT=1',
      'DIAGNOSTICS_PACK=TRUE',
      'AWR_RETENTION=8',
      'PDB=PDB1|3|READ WRITE',
      'PDB=PDB2|4|READ WRITE',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);

    expect(result.version).toBe('19.3.0.0.0');
    expect(result.instanceName).toBe('ORCL');
    expect(result.hostName).toBe('db-host-01');
    expect(result.databaseName).toBe('ORCLDB');
    expect(result.isCdb).toBe(true);
    expect(result.isRac).toBe(false);
    expect(result.nodeCount).toBe(1);
    expect(result.hasAwr).toBe(true);
    expect(result.awrRetentionDays).toBe(8);
    expect(result.pdbs).toEqual([
      { name: 'PDB1', conId: 3, openMode: 'READ WRITE' },
      { name: 'PDB2', conId: 4, openMode: 'READ WRITE' },
    ]);
  });

  it('parses 11g non-CDB environment', () => {
    const stdout = [
      'VERSION=11.2.0.4.0',
      'INSTANCE_NAME=XE',
      'HOST_NAME=legacy-host',
      'DATABASE_NAME=XE',
      'CDB=NO',
      'CLUSTER_DATABASE=FALSE',
      'NODE_COUNT=1',
      'DIAGNOSTICS_PACK=FALSE',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);

    expect(result.version).toBe('11.2.0.4.0');
    expect(result.isCdb).toBe(false);
    expect(result.isRac).toBe(false);
    expect(result.hasAwr).toBe(false);
    expect(result.awrRetentionDays).toBeNull();
    expect(result.pdbs).toEqual([]);
  });

  it('parses RAC environment', () => {
    const stdout = [
      'VERSION=19.3.0.0.0',
      'INSTANCE_NAME=ORCL1',
      'HOST_NAME=rac-node-01',
      'DATABASE_NAME=ORCLDB',
      'CDB=YES',
      'CLUSTER_DATABASE=TRUE',
      'NODE_COUNT=4',
      'DIAGNOSTICS_PACK=TRUE',
      'AWR_RETENTION=30',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);

    expect(result.isRac).toBe(true);
    expect(result.nodeCount).toBe(4);
  });

  it('handles AWR off (empty AWR_RETENTION)', () => {
    const stdout = [
      'VERSION=19.3.0.0.0',
      'INSTANCE_NAME=ORCL',
      'HOST_NAME=db-host',
      'DATABASE_NAME=ORCL',
      'CDB=NO',
      'CLUSTER_DATABASE=FALSE',
      'NODE_COUNT=1',
      'DIAGNOSTICS_PACK=FALSE',
      'AWR_RETENTION=',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);

    expect(result.hasAwr).toBe(false);
    expect(result.awrRetentionDays).toBeNull();
  });

  it('handles missing AWR_RETENTION key', () => {
    const stdout = [
      'VERSION=19.3.0.0.0',
      'INSTANCE_NAME=ORCL',
      'HOST_NAME=db-host',
      'DATABASE_NAME=ORCL',
      'CDB=NO',
      'CLUSTER_DATABASE=FALSE',
      'NODE_COUNT=1',
      'DIAGNOSTICS_PACK=TRUE',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);

    expect(result.awrRetentionDays).toBeNull();
  });

  it('handles extra whitespace and blank lines', () => {
    const stdout = [
      '  VERSION=19.3.0.0.0  ',
      '',
      '  INSTANCE_NAME=ORCL  ',
      '  HOST_NAME=db-host',
      '  DATABASE_NAME=ORCL',
      '  CDB=NO',
      '  CLUSTER_DATABASE=FALSE',
      '  NODE_COUNT=1',
      '  DIAGNOSTICS_PACK=TRUE',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, false);
    expect(result.version).toBe('19.3.0.0.0');
  });

  it('skips PDB entries when skipPdbDiscovery is true', () => {
    const stdout = [
      'VERSION=19.3.0.0.0',
      'INSTANCE_NAME=ORCL',
      'HOST_NAME=db-host',
      'DATABASE_NAME=ORCL',
      'CDB=YES',
      'CLUSTER_DATABASE=FALSE',
      'NODE_COUNT=1',
      'DIAGNOSTICS_PACK=TRUE',
      'AWR_RETENTION=8',
      'PDB=PDB1|3|READ WRITE',
      'PDB=PDB2|4|READ WRITE',
    ].join('\n');

    const result = parseDiscoveryOutput(stdout, true);

    expect(result.isCdb).toBe(true);
    expect(result.pdbs).toEqual([]);
  });
});

// ─── discoverEnvironment ────────────────────────────────────────────────────

describe('discoverEnvironment', () => {
  const connectionId = '550e8400-e29b-41d4-a716-446655440000';

  function setupMocks() {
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

  it('returns parsed environment info on success', async () => {
    setupMocks();
    mockRunSqlFile.mockResolvedValue({
      stdout: [
        'VERSION=19.3.0.0.0',
        'INSTANCE_NAME=ORCL',
        'HOST_NAME=db-host',
        'DATABASE_NAME=ORCL',
        'CDB=YES',
        'CLUSTER_DATABASE=FALSE',
        'NODE_COUNT=1',
        'DIAGNOSTICS_PACK=TRUE',
        'AWR_RETENTION=8',
        'PDB=PDB1|3|READ WRITE',
      ].join('\n'),
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    const result = await discoverEnvironment({ connectionId });

    expect(result.version).toBe('19.3.0.0.0');
    expect(result.isCdb).toBe(true);
    expect(result.pdbs).toHaveLength(1);
    expect(mockGetConnection).toHaveBeenCalledWith(connectionId);
    expect(mockGetCredentials).toHaveBeenCalledWith(connectionId);
  });

  it('throws on fatal ORA connection errors', async () => {
    setupMocks();
    mockRunSqlFile.mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 1,
      errors: [
        {
          code: 'ORA-01017',
          message: 'invalid username/password; logon denied',
        },
      ],
    });

    await expect(discoverEnvironment({ connectionId })).rejects.toThrow(
      'Environment discovery failed',
    );
  });

  it('does not throw on non-fatal ORA errors (e.g. ORA-00942)', async () => {
    setupMocks();
    mockRunSqlFile.mockResolvedValue({
      stdout: [
        'VERSION=19.3.0.0.0',
        'INSTANCE_NAME=ORCL',
        'HOST_NAME=db-host',
        'DATABASE_NAME=ORCL',
        'CDB=NO',
        'CLUSTER_DATABASE=FALSE',
        'NODE_COUNT=1',
        'DIAGNOSTICS_PACK=FALSE',
      ].join('\n'),
      stderr: '',
      exitCode: 0,
      errors: [{ code: 'ORA-00942', message: 'table or view does not exist' }],
    });

    const result = await discoverEnvironment({ connectionId });
    expect(result.version).toBe('19.3.0.0.0');
  });

  it('uses custom timeout when provided', async () => {
    setupMocks();
    mockRunSqlFile.mockResolvedValue({
      stdout:
        'VERSION=19.3.0.0.0\nINSTANCE_NAME=ORCL\nHOST_NAME=h\nDATABASE_NAME=D\nCDB=NO\nCLUSTER_DATABASE=FALSE\nNODE_COUNT=1\nDIAGNOSTICS_PACK=FALSE',
      stderr: '',
      exitCode: 0,
      errors: [],
    });

    await discoverEnvironment({ connectionId, timeout: 60_000 });

    expect(mockRunSqlFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('discovery_12c.sql'),
      { timeout: 60_000 },
    );
  });
});
