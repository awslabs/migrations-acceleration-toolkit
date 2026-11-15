/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Tests for cross-scope inventory record lookup used by the execution
 * workflow's IaC generation step.
 *
 * The key invariant: `findRecordsAcrossScopes` returns, for each requested
 * entity id, the record from the newest revision (by uploadedAt) that
 * contains it — regardless of which sub-workflow scope that revision was
 * written in. This is what enables Mixed Oracle + SQL Server migrations to
 * start wave execution from the top-level workflow.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IInventoryData } from '../schema/discovery.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import {
  findRecordsAcrossScopes,
  getInventoryDir,
  getMigrationSettingsDir,
  listMigrationEngines,
  loadExecutionSettings,
  loadExternalId,
  loadOrCreateExternalId,
  saveExecutionSettings,
  updateExecutionSettings,
} from './inventory-io.js';

function stubRecord(
  dbIdentifier: string,
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier,
    assessmentStatus: 'success',
    ...overrides,
  } as unknown as IInventoryRecord;
}

async function writeRevision(
  migrationId: string,
  revision: IInventoryData,
): Promise<void> {
  const dir = getInventoryDir(migrationId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    join(dir, `${revision.revisionId}.json`),
    JSON.stringify(revision),
    'utf-8',
  );
}

describe('findRecordsAcrossScopes', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
  });

  afterEach(async () => {
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('picks records from the scope they were assessed in', async () => {
    const migrationId = randomUUID();

    await writeRevision(migrationId, {
      migrationId,
      revisionId: randomUUID(),
      activityId: 'Activity_oracleAssessment',
      records: [stubRecord('ora-1'), stubRecord('ora-2')],
      uploadedAt: '2026-05-10T10:00:00.000Z',
    });
    await writeRevision(migrationId, {
      migrationId,
      revisionId: randomUUID(),
      activityId: 'Activity_sqlAssessment',
      records: [stubRecord('sql-1')],
      uploadedAt: '2026-05-10T11:00:00.000Z',
    });

    const { records, missingIds } = await findRecordsAcrossScopes(migrationId, [
      'ora-1',
      'sql-1',
    ]);

    expect(missingIds).toEqual([]);
    expect(records.map((r) => r.dbIdentifier)).toEqual(['ora-1', 'sql-1']);
  });

  it('prefers the newest revision when an id appears in multiple scopes', async () => {
    const migrationId = randomUUID();

    await writeRevision(migrationId, {
      migrationId,
      revisionId: randomUUID(),
      activityId: 'Activity_oracleAssessment',
      records: [stubRecord('db-1', { recInstanceType: 'db.r5.large' })],
      uploadedAt: '2026-05-10T09:00:00.000Z',
    });
    await writeRevision(migrationId, {
      migrationId,
      revisionId: randomUUID(),
      activityId: undefined,
      records: [stubRecord('db-1', { recInstanceType: 'db.r5.xlarge' })],
      uploadedAt: '2026-05-10T12:00:00.000Z',
    });

    const { records } = await findRecordsAcrossScopes(migrationId, ['db-1']);

    expect(records).toHaveLength(1);
    expect(records[0].recInstanceType).toBe('db.r5.xlarge');
  });

  it('reports missing ids and preserves requested order for found records', async () => {
    const migrationId = randomUUID();

    await writeRevision(migrationId, {
      migrationId,
      revisionId: randomUUID(),
      activityId: 'Activity_oracleAssessment',
      records: [stubRecord('ora-1'), stubRecord('ora-2')],
      uploadedAt: '2026-05-10T10:00:00.000Z',
    });

    const { records, missingIds } = await findRecordsAcrossScopes(migrationId, [
      'ora-2',
      'ghost',
      'ora-1',
    ]);

    expect(missingIds).toEqual(['ghost']);
    expect(records.map((r) => r.dbIdentifier)).toEqual(['ora-2', 'ora-1']);
  });

  it('returns all-missing when the migration has no revisions yet', async () => {
    const { records, missingIds } = await findRecordsAcrossScopes(
      randomUUID(),
      ['x', 'y'],
    );

    expect(records).toEqual([]);
    expect(missingIds).toEqual(['x', 'y']);
  });

  describe('listMigrationEngines', () => {
    it('returns the single engine present in the inventory', async () => {
      const migrationId = randomUUID();
      await writeRevision(migrationId, {
        migrationId,
        revisionId: randomUUID(),
        records: [stubRecord('sql-1', { sourceEngine: 'sqlserver' })],
        uploadedAt: '2026-05-10T10:00:00.000Z',
      });

      expect(await listMigrationEngines(migrationId)).toEqual(['sqlserver']);
    });

    it('returns both engines for a mixed migration', async () => {
      const migrationId = randomUUID();
      await writeRevision(migrationId, {
        migrationId,
        revisionId: randomUUID(),
        records: [
          stubRecord('ora-1', { sourceEngine: 'oracle' }),
          stubRecord('sql-1', { sourceEngine: 'sqlserver' }),
        ],
        uploadedAt: '2026-05-10T10:00:00.000Z',
      });

      expect(await listMigrationEngines(migrationId)).toEqual(
        expect.arrayContaining(['oracle', 'sqlserver']),
      );
    });

    it('ignores records with an unknown or missing engine', async () => {
      const migrationId = randomUUID();
      await writeRevision(migrationId, {
        migrationId,
        revisionId: randomUUID(),
        records: [
          stubRecord('x', { sourceEngine: 'mysql' as unknown as 'oracle' }),
          stubRecord('y'),
        ],
        uploadedAt: '2026-05-10T10:00:00.000Z',
      });

      expect(await listMigrationEngines(migrationId)).toEqual([]);
    });

    it('returns an empty list when the migration has no inventory', async () => {
      expect(await listMigrationEngines(randomUUID())).toEqual([]);
    });
  });
});

describe('execution settings file', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
  });

  afterEach(async () => {
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const settingsPath = (migrationId: string) =>
    join(getMigrationSettingsDir(migrationId), 'execution-settings.json');

  const addDatabase =
    (dbIdentifier: string) =>
    (
      current: ReturnType<typeof MigrationExecutionSettingsSchema.parse> | null,
    ) => ({
      ...current!,
      databases: {
        ...current!.databases,
        [dbIdentifier]: { executionMode: 'dba' as const },
      },
    });

  it('returns null when nothing has been saved', async () => {
    expect(await loadExecutionSettings(randomUUID())).toBeNull();
  });

  it('throws on a file that is not valid JSON instead of returning null', async () => {
    const migrationId = randomUUID();
    await fs.mkdir(getMigrationSettingsDir(migrationId), { recursive: true });
    await fs.writeFile(settingsPath(migrationId), '{"migrationId":', 'utf-8');

    await expect(loadExecutionSettings(migrationId)).rejects.toThrow(
      /not valid JSON/,
    );
  });

  it('leaves no temp file behind after a save', async () => {
    const migrationId = randomUUID();
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({ migrationId }),
    );

    expect(await fs.readdir(getMigrationSettingsDir(migrationId))).toEqual([
      'execution-settings.json',
    ]);
  });

  it('keeps every change when updates of one migration overlap', async () => {
    const migrationId = randomUUID();
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({ migrationId }),
    );

    const ids = ['db-a', 'db-b', 'db-c', 'db-d', 'db-e'];
    await Promise.all(
      ids.map((id) => updateExecutionSettings(migrationId, addDatabase(id))),
    );

    const saved = await loadExecutionSettings(migrationId);
    expect(Object.keys(saved?.databases ?? {}).sort()).toEqual(ids);
  });

  it('runs the next update after one that failed', async () => {
    const migrationId = randomUUID();
    await saveExecutionSettings(
      migrationId,
      MigrationExecutionSettingsSchema.parse({ migrationId }),
    );

    const failed = updateExecutionSettings(migrationId, () => {
      throw new Error('boom');
    });
    const next = updateExecutionSettings(migrationId, addDatabase('db-a'));

    await expect(failed).rejects.toThrow('boom');
    expect((await next).databases).toHaveProperty('db-a');
  });
});

describe('loadExternalId', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
  });

  afterEach(async () => {
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const projectPath = (projectName: string) =>
    join(tmpDir, 'projects', projectName, 'phase8-external-id.json');
  const legacyPath = (migrationId: string) =>
    join(getMigrationSettingsDir(migrationId), 'phase8-external-id.json');
  async function put(path: string, content: string): Promise<void> {
    await fs.mkdir(join(path, '..'), { recursive: true });
    await fs.writeFile(path, content, 'utf-8');
  }
  const exists = (path: string) =>
    fs.access(path).then(
      () => true,
      () => false,
    );

  it('reads the value loadOrCreateExternalId stored for the project', async () => {
    const migrationId = randomUUID();
    const stored = await loadOrCreateExternalId(migrationId, 'db1');

    expect(await loadExternalId(migrationId, 'db1')).toBe(stored);
  });

  it('falls back to the pre-MR1 per-migration file without copying it forward', async () => {
    const migrationId = randomUUID();
    await put(legacyPath(migrationId), JSON.stringify({ externalId: 'old' }));

    expect(await loadExternalId(migrationId, 'db1')).toBe('old');
    expect(await exists(projectPath('db1'))).toBe(false);
  });

  it('returns null, and writes nothing, when neither file exists', async () => {
    expect(await loadExternalId(randomUUID(), 'db1')).toBeNull();
    expect(await exists(join(tmpDir, 'projects'))).toBe(false);
  });

  it('throws on a damaged file rather than reading it as missing, and leaves it alone', async () => {
    const migrationId = randomUUID();
    await put(projectPath('db1'), '{"externalId":');

    await expect(loadExternalId(migrationId, 'db1')).rejects.toThrow(
      /not valid JSON/,
    );
    expect(await fs.readFile(projectPath('db1'), 'utf-8')).toBe(
      '{"externalId":',
    );

    await put(projectPath('db1'), JSON.stringify({ other: 1 }));
    await expect(loadExternalId(migrationId, 'db1')).rejects.toThrow(
      /holds no externalId/,
    );
  });

  it('refuses an empty projectName', async () => {
    await expect(loadExternalId(randomUUID(), '')).rejects.toThrow(
      /without a projectName/,
    );
  });
});
