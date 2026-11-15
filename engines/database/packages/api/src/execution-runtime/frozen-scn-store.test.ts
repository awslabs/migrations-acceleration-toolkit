/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { saveFrozenScn, loadFrozenScn } from './frozen-scn-store.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const DB = 'orcl-db1';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  process.env.DATA_DIR = tmpDir;
});

afterEach(async () => {
  delete process.env.DATA_DIR;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('frozen-scn-store', () => {
  it('returns null when no frozen SCN has been saved', async () => {
    expect(await loadFrozenScn(MIGRATION_ID, DB)).toBeNull();
  });

  it('round-trips a saved frozen SCN', async () => {
    await saveFrozenScn(MIGRATION_ID, DB, '987654321');
    expect(await loadFrozenScn(MIGRATION_ID, DB)).toBe('987654321');
  });

  it('is stored independently from scn-store.ts (no shared file)', async () => {
    const { saveExportScn, loadExportScn } = await import('./scn-store.js');
    await saveExportScn(MIGRATION_ID, DB, 'export-scn-value');
    await saveFrozenScn(MIGRATION_ID, DB, 'frozen-scn-value');

    expect(await loadExportScn(MIGRATION_ID, DB)).toBe('export-scn-value');
    expect(await loadFrozenScn(MIGRATION_ID, DB)).toBe('frozen-scn-value');
  });
});
