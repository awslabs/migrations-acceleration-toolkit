/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// ─── Mock credential store ─────────────────────────────────────────────────────

const mockSaveCredentials = vi.fn().mockResolvedValue(undefined);
const mockGetCredentials = vi
  .fn()
  .mockResolvedValue({ username: 'admin', password: 'secret' });
const mockDeleteCredentials = vi.fn().mockResolvedValue(undefined);

vi.mock('./credential-store.js', () => ({
  credentialStore: {
    saveCredentials: (...args: unknown[]) => mockSaveCredentials(...args),
    getCredentials: (...args: unknown[]) => mockGetCredentials(...args),
    deleteCredentials: (...args: unknown[]) => mockDeleteCredentials(...args),
  },
}));

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'conn-mgr-test-'));
  vi.stubEnv('DATA_DIR', tmpDir);
  vi.resetModules();
  vi.clearAllMocks();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function getManager() {
  return await import('./connection-manager.js');
}

function makeCreateInput() {
  return {
    name: 'test-oracle',
    host: 'db.example.com',
    port: 1521,
    connectType: 'SERVICE_NAME' as const,
    connectValue: 'ORCL',
    username: 'admin',
    password: 'secret123',
    oracleVersion: '12c+' as const,
    skipPdbDiscovery: false,
  };
}

// ─── Tests ─────────────────────────────────────────────────────────────────────

describe('createConnection', () => {
  it('returns a config with id and timestamps', async () => {
    const mgr = await getManager();
    const result = await mgr.createConnection(makeCreateInput());

    expect(result.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(result.createdAt).toBeTruthy();
    expect(result.updatedAt).toBeTruthy();
    expect(result.name).toBe('test-oracle');
  });

  it('saves credentials via credential store', async () => {
    const mgr = await getManager();
    await mgr.createConnection(makeCreateInput());

    expect(mockSaveCredentials).toHaveBeenCalledWith(
      expect.any(String),
      'admin',
      'secret123',
    );
  });

  it('does not store password in config file', async () => {
    const mgr = await getManager();
    const result = await mgr.createConnection(makeCreateInput());

    const filePath = path.join(
      tmpDir,
      'oracle-connections',
      `${result.id}.json`,
    );
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    expect(raw).not.toHaveProperty('password');
  });
});

describe('getConnection', () => {
  it('retrieves a created connection', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());
    const fetched = await mgr.getConnection(created.id);

    expect(fetched.id).toBe(created.id);
    expect(fetched.name).toBe('test-oracle');
  });

  it('throws for nonexistent connection', async () => {
    const mgr = await getManager();
    await expect(
      mgr.getConnection('550e8400-e29b-41d4-a716-446655440000'),
    ).rejects.toThrow();
  });
});

describe('listConnections', () => {
  it('returns all connections', async () => {
    const mgr = await getManager();
    await mgr.createConnection(makeCreateInput());
    await mgr.createConnection({ ...makeCreateInput(), name: 'second-oracle' });

    const list = await mgr.listConnections();
    expect(list).toHaveLength(2);
  });

  it('returns empty array when no connections exist', async () => {
    const mgr = await getManager();
    const list = await mgr.listConnections();
    expect(list).toEqual([]);
  });

  it('excludes credential files from listing', async () => {
    const mgr = await getManager();
    await mgr.createConnection(makeCreateInput());

    // Manually create a credentials file to verify exclusion
    const credsFile = path.join(
      tmpDir,
      'oracle-connections',
      'fake.credentials.json',
    );
    await fs.writeFile(credsFile, '{}');

    const list = await mgr.listConnections();
    expect(list).toHaveLength(1);
  });
});

describe('updateConnection', () => {
  it('updates fields immutably', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());

    const updated = await mgr.updateConnection({
      id: created.id,
      name: 'updated-name',
    });

    expect(updated.name).toBe('updated-name');
    expect(updated.id).toBe(created.id);
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.host).toBe(created.host);
  });

  it('updates credentials when password changes', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());
    mockSaveCredentials.mockClear();

    await mgr.updateConnection({
      id: created.id,
      password: 'new-password',
    });

    expect(mockSaveCredentials).toHaveBeenCalledWith(
      created.id,
      'admin',
      'new-password',
    );
  });

  it('updates credentials when username changes', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());
    mockSaveCredentials.mockClear();

    await mgr.updateConnection({
      id: created.id,
      username: 'new-admin',
    });

    expect(mockSaveCredentials).toHaveBeenCalledWith(
      created.id,
      'new-admin',
      'secret',
    );
  });

  it('does not update credentials when unrelated fields change', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());
    mockSaveCredentials.mockClear();

    await mgr.updateConnection({
      id: created.id,
      name: 'renamed',
    });

    expect(mockSaveCredentials).not.toHaveBeenCalled();
  });

  it('advances updatedAt timestamp', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());

    // Small delay to ensure different timestamp
    await new Promise((r) => setTimeout(r, 10));

    const updated = await mgr.updateConnection({
      id: created.id,
      name: 'renamed',
    });

    expect(updated.updatedAt).not.toBe(created.updatedAt);
  });
});

describe('deleteConnection', () => {
  it('removes config and credentials', async () => {
    const mgr = await getManager();
    const created = await mgr.createConnection(makeCreateInput());
    await mgr.deleteConnection(created.id);

    expect(mockDeleteCredentials).toHaveBeenCalledWith(created.id);
    await expect(mgr.getConnection(created.id)).rejects.toThrow();
  });

  it('is idempotent for missing connections', async () => {
    const mgr = await getManager();
    await expect(
      mgr.deleteConnection('550e8400-e29b-41d4-a716-446655440000'),
    ).resolves.toBeUndefined();
  });
});
