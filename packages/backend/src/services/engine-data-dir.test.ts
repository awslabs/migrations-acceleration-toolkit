/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO = 'mat-engines-database';

let tmpDir: string;

/**
 * `matDataPath` resolves MAT_DATA_DIR at module load, so the module under test
 * is imported fresh per test with the env var pointed at a temp directory.
 */
async function loadModule() {
  vi.resetModules();
  return import('./engine-data-dir.js');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-data-dir-'));
  vi.stubEnv('MAT_DATA_DIR', tmpDir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('engineDataDirName', () => {
  it('is identical across tags of the same repository', async () => {
    const { engineDataDirName } = await loadModule();

    expect(engineDataDirName(`${REPO}:0.9.0`)).toBe(
      engineDataDirName(`${REPO}:0.10.0`),
    );
    expect(engineDataDirName(`${REPO}:latest`)).toBe(
      engineDataDirName(`${REPO}:0.10.0`),
    );
    // A bare repository reference is the same engine as its tagged forms.
    expect(engineDataDirName(REPO)).toBe(engineDataDirName(`${REPO}:latest`));
  });

  it('differs between distinct repositories', async () => {
    const { engineDataDirName } = await loadModule();

    expect(engineDataDirName(`${REPO}:latest`)).not.toBe(
      engineDataDirName('mat-engines-core:latest'),
    );
  });

  it('does not mistake a registry host port for a tag', async () => {
    const { engineDataDirName } = await loadModule();

    expect(engineDataDirName(`registry.example.com:5000/${REPO}:1.0.0`)).toBe(
      engineDataDirName(`registry.example.com:5000/${REPO}:2.0.0`),
    );
    expect(
      engineDataDirName(`registry.example.com:5000/${REPO}:1.0.0`),
    ).not.toBe(engineDataDirName(`${REPO}:1.0.0`));
  });

  it('produces a path-safe directory name', async () => {
    const { engineDataDirName } = await loadModule();

    const name = engineDataDirName(`registry.example.com:5000/${REPO}:1.0.0`);
    expect(name).toMatch(/^repo-[A-Za-z0-9_-]+$/);
  });
});

describe('resolveEngineDataDir', () => {
  it('reuses one directory across a version change, preserving task state', async () => {
    const { resolveEngineDataDir } = await loadModule();

    // An in-flight task writes its state while the old version is running.
    const before = resolveEngineDataDir(`${REPO}:0.9.0`, 'mat-old-engine-id');
    fs.mkdirSync(path.join(before, 'tasks'), { recursive: true });
    fs.writeFileSync(
      path.join(before, 'tasks', 'discovery-tok.json'),
      '{"status":"pending"}',
    );

    // The engine is re-registered at a newer version, so both the image tag and
    // the derived container name change.
    const after = resolveEngineDataDir(`${REPO}:0.10.0`, 'mat-new-engine-id');

    expect(after).toBe(before);
    expect(
      fs.readFileSync(path.join(after, 'tasks', 'discovery-tok.json'), 'utf-8'),
    ).toBe('{"status":"pending"}');
  });

  it('keeps distinct engines isolated', async () => {
    const { resolveEngineDataDir } = await loadModule();

    const database = resolveEngineDataDir(`${REPO}:1.0.0`, 'mat-db');
    const core = resolveEngineDataDir('mat-engines-core:1.0.0', 'mat-core');

    expect(database).not.toBe(core);
  });

  it('creates the directory so Docker does not create it root-owned', async () => {
    const { resolveEngineDataDir } = await loadModule();

    const dir = resolveEngineDataDir(`${REPO}:1.0.0`, 'mat-db');

    expect(fs.existsSync(dir)).toBe(true);
  });

  it('adopts state from a legacy container-keyed directory', async () => {
    const { legacyEngineDataDir, resolveEngineDataDir } = await loadModule();

    // Simulate an engine registered before the volume became repo-keyed.
    const legacyDir = legacyEngineDataDir('mat-legacy-engine-id');
    fs.mkdirSync(path.join(legacyDir, 'tasks'), { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'tasks', 'discovery-tok.json'),
      '{"status":"pending"}',
    );

    const dir = resolveEngineDataDir(`${REPO}:1.0.0`, 'mat-legacy-engine-id');

    expect(
      fs.readFileSync(path.join(dir, 'tasks', 'discovery-tok.json'), 'utf-8'),
    ).toBe('{"status":"pending"}');
    expect(fs.existsSync(legacyDir)).toBe(false);
  });

  it('prefers existing repo-keyed state over a legacy directory', async () => {
    const { engineDataDir, legacyEngineDataDir, resolveEngineDataDir } =
      await loadModule();

    const legacyDir = legacyEngineDataDir('mat-legacy-engine-id');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'marker'), 'legacy');

    const currentDir = engineDataDir(`${REPO}:1.0.0`);
    fs.mkdirSync(currentDir, { recursive: true });
    fs.writeFileSync(path.join(currentDir, 'marker'), 'current');

    const dir = resolveEngineDataDir(`${REPO}:1.0.0`, 'mat-legacy-engine-id');

    expect(fs.readFileSync(path.join(dir, 'marker'), 'utf-8')).toBe('current');
  });
});
