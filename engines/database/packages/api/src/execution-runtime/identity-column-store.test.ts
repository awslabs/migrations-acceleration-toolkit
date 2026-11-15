/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import {
  loadIdentityColumns,
  saveIdentityColumns,
} from './identity-column-store.js';
import type { IdentityColumn } from './identity-columns.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const DB = 'orcl-db1';
const ALWAYS_ID: IdentityColumn = {
  owner: 'SCHEMA1',
  tableName: 'ORDERS',
  columnName: 'ID',
  generationType: 'ALWAYS',
  defaultOnNull: false,
};

let tmpDir: string;

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  process.env.DATA_DIR = tmpDir;
});

afterEach(async () => {
  delete process.env.DATA_DIR;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('identity-column-store', () => {
  it('returns null when nothing has been recorded', async () => {
    expect(await loadIdentityColumns(MIGRATION_ID, DB)).toBeNull();
  });

  it('round-trips the recorded columns', async () => {
    await saveIdentityColumns(MIGRATION_ID, DB, [ALWAYS_ID]);
    expect(await loadIdentityColumns(MIGRATION_ID, DB)).toEqual([ALWAYS_ID]);
  });

  it('tells "no identity columns" apart from "not recorded"', async () => {
    await saveIdentityColumns(MIGRATION_ID, DB, []);
    expect(await loadIdentityColumns(MIGRATION_ID, DB)).toEqual([]);
  });

  it('keeps each database to its own record', async () => {
    await saveIdentityColumns(MIGRATION_ID, DB, [ALWAYS_ID]);
    expect(await loadIdentityColumns(MIGRATION_ID, 'orcl-db2')).toBeNull();
  });

  it('a later Import replaces the record', async () => {
    await saveIdentityColumns(MIGRATION_ID, DB, [ALWAYS_ID]);
    await saveIdentityColumns(MIGRATION_ID, DB, []);
    expect(await loadIdentityColumns(MIGRATION_ID, DB)).toEqual([]);
  });
});
