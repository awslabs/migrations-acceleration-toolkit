/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { t } from '../init.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IInventoryData } from '../schema/discovery.js';
import {
  findLatestRevisionIdInScope,
  getInventoryDir,
  loadRevision,
} from './inventory-io.js';
import { createTaskStateStore } from './task-state-store.js';
import type { IReviewAssessmentTaskState } from '../schema/review-assessment.js';
import { updateReviewAssessmentRecord } from './review-assessment.js';

// generateRecommendationReport calls the model via generateJson; not exercised
// by these tests (they call updateReviewAssessmentRecord directly, not init),
// but the module import chain still needs it mocked to avoid network calls in
// a unit test.
vi.mock('../llm/generate-json.js', () => ({
  generateJson: vi.fn(async () => ({
    executiveSummary: ['stub'],
    licensingNote: ['stub'],
    rightSizingNote: ['stub'],
    conclusion: ['stub'],
  })),
}));

const caller = t.createCallerFactory(
  t.router({ updateRecord: updateReviewAssessmentRecord }),
)({});

const { ensureTasksDir, writeTaskState } =
  createTaskStateStore<IReviewAssessmentTaskState>('review-assessment');

/** Minimal valid IInventoryRecord satisfying the full Zod schema (mirrors
 * schema/inventory.test.ts's makeRecord fixture — the update procedure
 * validates the whole record against InventoryRecordSchema). */
function stubRecord(
  dbIdentifier: string,
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier,
    clusterName: 'cluster-1',
    dbEngineVersion: '19.0',
    dbEngineEdition: 'Enterprise',
    isRacCluster: false,
    nodeCount: 1,
    pdbCount: 1,
    sgaPgaTotalGb: 8,
    storageAllocatedGb: 100,
    storageUsedGb: 50,
    tableCount: 10,
    viewCount: 5,
    indexCount: 20,
    storedProcCount: 3,
    functionCount: 2,
    triggerCount: 1,
    tablesWithoutPk: 0,
    featureUsage: [],
    dbLinkCount: 0,
    saPrivilegeCount: 0,
    jobCount: 0,
    biComponents: [],
    haSetup: 'none',
    eeFeatureUsage: [],
    clusterVcpuCount: 4,
    clusterTotalMemoryGb: 16,
    clusterFreeMemoryGb: 8,
    clusterTotalStorageGb: 200,
    clusterCpuAvgP99: 0.5,
    clusterCpuMaxP90: 0.7,
    clusterIopsAvgP99: 100,
    clusterIopsMaxP50: 80,
    clusterThroughputAvgP99: 50,
    clusterThroughputMaxP50: 40,
    clusterNetThroughputAvg: 10,
    clusterNetThroughputMax: 20,
    dbRedoRateAvgP99: 5,
    dbRedoRateMaxP50: 3,
    targetAWSRegion: 'us-east-1',
    included: true,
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

describe('updateReviewAssessmentRecord', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
    await fs.mkdir(tmpDir, { recursive: true });
    originalDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    await ensureTasksDir();
  });

  afterEach(async () => {
    if (originalDataDir !== undefined) {
      process.env.DATA_DIR = originalDataDir;
    } else {
      delete process.env.DATA_DIR;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function setUpTask(
    migrationId: string,
    record: IInventoryRecord,
    others: IInventoryRecord[] = [],
  ) {
    const token = randomUUID();
    const revisionId = randomUUID();
    await writeRevision(migrationId, {
      migrationId,
      revisionId,
      records: [record, ...others],
      uploadedAt: '2026-07-19T00:00:00.000Z',
    });
    await writeTaskState(token, {
      migrationId,
      callback: 'https://example.test/callback',
      createdAt: '2026-07-19T00:00:00.000Z',
      status: 'ready',
      currentRevisionId: revisionId,
      originalRevisionId: revisionId,
      reportGenerated: true,
      inventoryEdited: false,
    });
    return token;
  }

  describe('Database Identifier', () => {
    async function savedIds(migrationId: string) {
      const revisionId = await findLatestRevisionIdInScope(
        migrationId,
        undefined,
      );
      return (await loadRevision(migrationId, revisionId!)).records.map(
        (r) => r.dbIdentifier,
      );
    }

    it('saves a slash as an underscore', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1');
      const token = await setUpTask(migrationId, original);

      await caller.updateRecord({
        token,
        recordIndex: 0,
        record: { ...original, dbIdentifier: 'ORCLCDB/PDB1' },
        editSection: 'inventory',
        comment: 'rename',
      });

      expect(await savedIds(migrationId)).toEqual(['ORCLCDB_PDB1']);
    });

    it('leaves an identifier saved before the rules as it is when the edit changes something else', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('ORCLCDB/PDB1');
      const token = await setUpTask(migrationId, original, [
        stubRecord('orclcdb.pdb1'),
      ]);

      await caller.updateRecord({
        token,
        recordIndex: 0,
        record: { ...original, tableCount: 11 },
        editSection: 'inventory',
        comment: 'table count',
      });

      expect(await savedIds(migrationId)).toEqual([
        'ORCLCDB/PDB1',
        'orclcdb.pdb1',
      ]);
    });

    it('refuses one a file name cannot hold', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1');
      const token = await setUpTask(migrationId, original);

      await expect(
        caller.updateRecord({
          token,
          recordIndex: 0,
          record: { ...original, dbIdentifier: "O'X" },
          editSection: 'inventory',
          comment: 'rename',
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('refuses one another database already has, slash replaced', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1');
      const token = await setUpTask(migrationId, original, [
        stubRecord('ORCLCDB_PDB1'),
      ]);

      await expect(
        caller.updateRecord({
          token,
          recordIndex: 0,
          record: { ...original, dbIdentifier: 'ORCLCDB/PDB1' },
          editSection: 'inventory',
          comment: 'rename',
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('already used'),
      });
    });
  });

  // Problem A: the keyless-table count is the collector's figure. An edit may
  // correct the list, which then defines the count; junk like "0" is refused.
  describe('tables without PK or UK', () => {
    async function savedRecord(migrationId: string) {
      const revisionId = await findLatestRevisionIdInScope(
        migrationId,
        undefined,
      );
      return (await loadRevision(migrationId, revisionId!)).records[0];
    }

    it('sets the count to the edited list length', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1', {
        tablesWithoutKeyCount: 2,
        tablesWithoutKey: ['APP.T_LOG', 'APP.T_TMP'],
      } as Partial<IInventoryRecord>);
      const token = await setUpTask(migrationId, original);

      await caller.updateRecord({
        token,
        recordIndex: 0,
        record: {
          ...original,
          tablesWithoutKey: ['APP.T_LOG'],
          tablesWithoutKeyCount: 9,
        } as IInventoryRecord,
        editSection: 'inventory',
        comment: 'added a PK to T_TMP',
      });

      const saved = await savedRecord(migrationId);
      expect(saved.tablesWithoutKey).toEqual(['APP.T_LOG']);
      expect(saved.tablesWithoutKeyCount).toBe(1);
    });

    it('keeps the collected count on an unrelated edit', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1', {
        tablesWithoutKeyCount: 5,
        tablesWithoutKey: ['APP.T_LOG'],
      } as Partial<IInventoryRecord>);
      const token = await setUpTask(migrationId, original);

      await caller.updateRecord({
        token,
        recordIndex: 0,
        record: { ...original, tableCount: 11 } as IInventoryRecord,
        editSection: 'inventory',
        comment: 'unrelated edit',
      });

      expect((await savedRecord(migrationId)).tablesWithoutKeyCount).toBe(5);
    });

    it('refuses a count edited without editing the list', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1', {
        tablesWithoutKeyCount: 5,
        tablesWithoutKey: ['APP.T_LOG'],
      } as Partial<IInventoryRecord>);
      const token = await setUpTask(migrationId, original);

      await expect(
        caller.updateRecord({
          token,
          recordIndex: 0,
          record: { ...original, tablesWithoutKeyCount: 0 } as IInventoryRecord,
          editSection: 'inventory',
          comment: 'old cached UI',
        }),
      ).rejects.toThrow(/cannot be changed directly/);
      expect((await savedRecord(migrationId)).tablesWithoutKeyCount).toBe(5);
    });

    it('refuses an entry that is not OWNER.TABLE', async () => {
      const migrationId = randomUUID();
      const original = stubRecord('db-1', {
        tablesWithoutKeyCount: 0,
        tablesWithoutKey: [],
      } as Partial<IInventoryRecord>);
      const token = await setUpTask(migrationId, original);

      await expect(
        caller.updateRecord({
          token,
          recordIndex: 0,
          record: { ...original, tablesWithoutKey: ['0'] } as IInventoryRecord,
          editSection: 'inventory',
          comment: 'typo',
        }),
      ).rejects.toThrow(/OWNER\.TABLE/);
    });
  });
});
