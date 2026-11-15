/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string;

/**
 * `matDataPath` resolves MAT_DATA_DIR at module load, so the module under test is
 * imported fresh per test with the env var pointed at a temp directory — the
 * pattern `engine-data-dir.test.ts` established.
 */
async function loadModule() {
  vi.resetModules();
  return import('./service-token.js');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-token-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
  vi.stubEnv('MAT_SERVICE_TOKEN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const tokenFile = () => path.join(tmpDir, 'service-token');

describe('serviceToken', () => {
  it('prefers MAT_SERVICE_TOKEN, so a deployment can inject it', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'injected-by-the-deployment');
    const { serviceToken } = await loadModule();

    expect(serviceToken()).toBe('injected-by-the-deployment');
    // Nothing is written when the environment supplies it: the kiro-agent
    // container has no writable data dir of its own.
    expect(fs.existsSync(tokenFile())).toBe(false);
  });

  it('generates and persists a token when there is none', async () => {
    const { serviceToken } = await loadModule();

    const token = serviceToken();

    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(tokenFile(), 'utf-8').trim()).toBe(token);
  });

  it('creates the file readable only by its owner', async () => {
    const { serviceToken } = await loadModule();
    serviceToken();

    const mode = fs.statSync(tokenFile()).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('reuses the persisted token across processes', async () => {
    const first = await loadModule();
    const token = first.serviceToken();

    // A second process (fresh module registry, same data dir) must agree, or the
    // issuer and the validator would never match.
    const second = await loadModule();
    expect(second.serviceToken()).toBe(token);
  });

  it('reads a token written by another process rather than replacing it', async () => {
    fs.writeFileSync(tokenFile(), 'written-by-the-backend\n');
    const { serviceToken } = await loadModule();

    expect(serviceToken()).toBe('written-by-the-backend');
  });

  it('caches within a process, and re-resolves after a reset', async () => {
    const { serviceToken, resetServiceTokenCache } = await loadModule();
    const token = serviceToken();

    fs.writeFileSync(tokenFile(), 'changed-underneath\n');
    expect(serviceToken()).toBe(token);

    resetServiceTokenCache();
    expect(serviceToken()).toBe('changed-underneath');
  });
});

describe('isValidServiceToken', () => {
  it('accepts the current token and rejects anything else', async () => {
    const { isValidServiceToken, serviceToken } = await loadModule();
    const token = serviceToken();

    expect(isValidServiceToken(token)).toBe(true);
    expect(isValidServiceToken(`${token}x`)).toBe(false);
    expect(isValidServiceToken(token.slice(0, -1))).toBe(false);
    expect(isValidServiceToken('')).toBe(false);
    expect(isValidServiceToken(undefined)).toBe(false);
  });

  it('rejects a token of the same length but different content', async () => {
    const { isValidServiceToken, serviceToken } = await loadModule();
    const token = serviceToken();
    const sameLength = 'f'.repeat(token.length);

    expect(sameLength).toHaveLength(token.length);
    expect(isValidServiceToken(sameLength)).toBe(false);
  });
});

describe('serviceTokenHeaders', () => {
  it('carries the token and the component name', async () => {
    const {
      SERVICE_NAME_HEADER,
      SERVICE_TOKEN_HEADER,
      serviceToken,
      serviceTokenHeaders,
    } = await loadModule();

    expect(serviceTokenHeaders('mcp-server')).toStrictEqual({
      [SERVICE_TOKEN_HEADER]: serviceToken(),
      [SERVICE_NAME_HEADER]: 'mcp-server',
    });
  });
});
