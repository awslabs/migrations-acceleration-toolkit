/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { clearExportScn, saveExportScn, loadExportScn } from './scn-store.js';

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

describe('scn-store', () => {
  it('returns null when no SCN has been saved', async () => {
    expect(await loadExportScn(MIGRATION_ID, DB)).toBeNull();
  });

  it('round-trips a saved SCN', async () => {
    await saveExportScn(MIGRATION_ID, DB, '123456789');
    expect(await loadExportScn(MIGRATION_ID, DB)).toBe('123456789');
  });

  it('overwrites a previously saved SCN', async () => {
    await saveExportScn(MIGRATION_ID, DB, '111');
    await saveExportScn(MIGRATION_ID, DB, '222');
    expect(await loadExportScn(MIGRATION_ID, DB)).toBe('222');
  });

  it("clears a database's own SCN and no other one", async () => {
    await saveExportScn(MIGRATION_ID, DB, '111');
    await saveExportScn(MIGRATION_ID, 'orcl-db2', '222');
    await saveExportScn(MIGRATION_ID, undefined, '333');

    await clearExportScn(MIGRATION_ID, DB);

    expect(await loadExportScn(MIGRATION_ID, DB)).toBeNull();
    expect(await loadExportScn(MIGRATION_ID, 'orcl-db2')).toBe('222');
    expect(await loadExportScn(MIGRATION_ID, undefined)).toBe('333');
  });

  it('clears nothing, without failing, when nothing was saved or the id cannot name a directory', async () => {
    await clearExportScn(MIGRATION_ID, DB);
    await clearExportScn(MIGRATION_ID, '../bad');
    expect(await loadExportScn(MIGRATION_ID, DB)).toBeNull();
  });
});
