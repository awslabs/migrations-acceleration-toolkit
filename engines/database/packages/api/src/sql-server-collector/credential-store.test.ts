/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'sqlserver-cred-store-test-'),
  );
  vi.stubEnv('DATA_DIR', tmpDir);
  vi.stubEnv('AWS_DEPLOYMENT', '0');
  vi.resetModules();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function getStore() {
  const mod = await import('./credential-store.js');
  return mod.credentialStore;
}

describe('FileCredentialStore', () => {
  it('saves and retrieves credentials', async () => {
    const store = await getStore();
    await store.saveCredentials('conn-1', 'sa', 'secret123');

    const creds = await store.getCredentials('conn-1');
    expect(creds.username).toBe('sa');
    expect(creds.password).toBe('secret123');
  });

  it('overwrites existing credentials', async () => {
    const store = await getStore();
    await store.saveCredentials('conn-1', 'sa', 'old-pass');
    await store.saveCredentials('conn-1', 'sa', 'new-pass');

    const creds = await store.getCredentials('conn-1');
    expect(creds.password).toBe('new-pass');
  });

  it('deletes credentials', async () => {
    const store = await getStore();
    await store.saveCredentials('conn-1', 'sa', 'secret123');
    await store.deleteCredentials('conn-1');

    await expect(store.getCredentials('conn-1')).rejects.toThrow();
  });

  it('delete is idempotent for missing credentials', async () => {
    const store = await getStore();
    await expect(
      store.deleteCredentials('nonexistent'),
    ).resolves.toBeUndefined();
  });

  it('sets file permission to 0o600', async () => {
    const store = await getStore();
    await store.saveCredentials('conn-1', 'sa', 'secret123');

    const filePath = path.join(
      tmpDir,
      'sqlserver-connections',
      'conn-1.credentials.json',
    );
    const stat = await fs.stat(filePath);
    const mode = stat.mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('sanitizes connection ID in file path', async () => {
    const store = await getStore();
    await store.saveCredentials('../escape-attempt', 'sa', 'secret');

    const sanitizedPath = path.join(
      tmpDir,
      'sqlserver-connections',
      'escape-attempt.credentials.json',
    );
    const exists = await fs
      .stat(sanitizedPath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });

  it('validates returned credentials with Zod', async () => {
    const store = await getStore();
    const filePath = path.join(
      tmpDir,
      'sqlserver-connections',
      'bad-data.credentials.json',
    );
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({ username: '', password: '' }),
    );

    await expect(store.getCredentials('bad-data')).rejects.toThrow();
  });
});
