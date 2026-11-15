/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { entityStorePaths } from './entity-store-path.js';
import { saveExportScn, loadExportScn } from './scn-store.js';
import { useTaskTestEnv } from '../procedures/task-state-store.test-support.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

useTaskTestEnv();

describe('entity-store-path', () => {
  it('keeps two databases of one migration apart', async () => {
    await saveExportScn(MIGRATION_ID, 'orcl-a', '111');
    await saveExportScn(MIGRATION_ID, 'orcl-b', '222');
    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBe('111');
    expect(await loadExportScn(MIGRATION_ID, 'orcl-b')).toBe('222');
  });

  it('does not read the migration-wide file for a database', async () => {
    await saveExportScn(MIGRATION_ID, undefined, '333');
    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBeNull();
    expect(await loadExportScn(MIGRATION_ID, undefined)).toBe('333');
  });

  it('throws on a corrupt file instead of reading it as missing', async () => {
    const { write } = entityStorePaths(
      MIGRATION_ID,
      'orcl-a',
      'export-scn.json',
    );
    await fs.mkdir(join(write, '..'), { recursive: true });
    await fs.writeFile(write, '{"scn":', 'utf-8');
    await expect(loadExportScn(MIGRATION_ID, 'orcl-a')).rejects.toThrow();
  });

  it('accepts the $ and # an Oracle DB_NAME may hold', () => {
    expect(() =>
      entityStorePaths(MIGRATION_ID, 'ORCL$1#A', 'f.json'),
    ).not.toThrow();
  });

  it('refuses an entity id that is not a single path segment', () => {
    expect(() => entityStorePaths(MIGRATION_ID, '../x', 'f.json')).toThrow();
    expect(() => entityStorePaths(MIGRATION_ID, 'a/b', 'f.json')).toThrow();
  });
});
