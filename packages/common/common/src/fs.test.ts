/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { atomicWriteFile, atomicWriteFileSync } from './fs.js';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('atomicWriteFile', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mat-fs-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the file contents', async () => {
    const target = join(dir, 'out.json');
    await atomicWriteFile(target, '{"a":1}');
    expect(readFileSync(target, 'utf-8')).toBe('{"a":1}');
  });

  // Temp paths must be unique per call: writers landing in the same millisecond
  // must not race for one temp file (ENOENT on the losing rename).
  it('survives concurrent writes to the same target', async () => {
    const target = join(dir, 'concurrent.json');
    const writes = Array.from({ length: 50 }, (_, i) =>
      atomicWriteFile(target, JSON.stringify({ n: i })),
    );

    await expect(Promise.all(writes)).resolves.toBeDefined();

    // A complete write from one of the racers, never a partial file.
    expect(() => JSON.parse(readFileSync(target, 'utf-8'))).not.toThrow();
  });

  it('leaves no temp files behind', async () => {
    const target = join(dir, 'clean.json');
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        atomicWriteFile(target, JSON.stringify({ n: i })),
      ),
    );
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('removes the temp file when the write fails', async () => {
    // A directory that does not exist makes the initial write fail.
    await expect(
      atomicWriteFile(join(dir, 'missing', 'out.json'), 'x'),
    ).rejects.toThrow();
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe('atomicWriteFileSync', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mat-fs-sync-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the file contents', () => {
    const target = join(dir, 'out.json');
    atomicWriteFileSync(target, '{"a":1}');
    expect(readFileSync(target, 'utf-8')).toBe('{"a":1}');
  });

  it('removes the temp file when the write fails', () => {
    expect(() =>
      atomicWriteFileSync(join(dir, 'missing', 'out.json'), 'x'),
    ).toThrow();
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
