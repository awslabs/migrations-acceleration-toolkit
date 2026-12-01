/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

vi.mock('../llm/generate-json.js', () => ({
  generateJson: vi.fn(async () => ({
    executiveSummary: ['stub'],
    licensingNote: ['stub'],
    rightSizingNote: ['stub'],
    conclusion: ['stub'],
  })),
}));

vi.mock('./inventory-io.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./inventory-io.js')>()),
  loadRevision: vi.fn(),
}));

const { loadRevision } = await import('./inventory-io.js');
const { generateRecommendationReport, submitReviewAssessment } =
  await import('./review-assessment.js');
const { createTaskStateStore } = await import('./task-state-store.js');
const { t } = await import('../init.js');

import type { IReviewAssessmentTaskState } from '../schema/review-assessment.js';

const store =
  createTaskStateStore<IReviewAssessmentTaskState>('review-assessment');

const MIGRATION_ID = '11111111-1111-4111-8111-111111111111';
const REVISION_ID = '22222222-2222-4222-8222-222222222222';
const EDITED_REVISION_ID = '33333333-3333-4333-8333-333333333333';
const CALLBACK_URL = 'http://localhost:9999/callback';

let tmpDir: string;
let originalDataDir: string | undefined;

/** A promise plus its resolver, used to hold an await open mid-test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function taskState(
  overrides: Partial<IReviewAssessmentTaskState> = {},
): IReviewAssessmentTaskState {
  return {
    migrationId: MIGRATION_ID,
    callback: CALLBACK_URL,
    createdAt: new Date(0).toISOString(),
    status: 'generating_report',
    currentRevisionId: REVISION_ID,
    originalRevisionId: REVISION_ID,
    reportGenerated: false,
    inventoryEdited: false,
    ...overrides,
  };
}

const inventory = {
  migrationId: MIGRATION_ID,
  revisionId: REVISION_ID,
  records: [{ dbIdentifier: 'db-1', included: true }],
};

const submitCaller = t
  .router({ submit: submitReviewAssessment })
  .createCaller({} as never);

async function callSubmit(input: { token: string }) {
  return submitCaller.submit(input as never);
}

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;
  await store.ensureTasksDir();
  vi.mocked(loadRevision).mockResolvedValue(inventory as never);
});

afterEach(async () => {
  if (originalDataDir !== undefined) {
    process.env.DATA_DIR = originalDataDir;
  } else {
    delete process.env.DATA_DIR;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('generateRecommendationReport', () => {
  it('marks the task ready and records that the report was generated', async () => {
    await store.writeTaskState('tok', taskState());

    await generateRecommendationReport('tok');

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportGenerated).toBe(true);
  });

  it('writes the report so it can be served back', async () => {
    await store.writeTaskState('tok', taskState());

    await generateRecommendationReport('tok');

    const report = await fs.readFile(
      join(store.getTaskDir('tok'), 'report.md'),
      'utf-8',
    );
    expect(report).toContain('# Database migration assessment report');
  });

  it('still marks the task ready when report generation fails', async () => {
    vi.mocked(loadRevision).mockRejectedValue(new Error('no revision'));
    await store.writeTaskState('tok', taskState());

    await generateRecommendationReport('tok');

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
  });

  it('preserves an edit made while the report was being generated', async () => {
    await store.writeTaskState('tok', taskState());
    const held = deferred<typeof inventory>();
    vi.mocked(loadRevision).mockReturnValue(held.promise as never);

    const generating = generateRecommendationReport('tok');
    await store.updateTaskState('tok', (state) => {
      state.inventoryEdited = true;
      state.currentRevisionId = EDITED_REVISION_ID;
    });
    held.resolve(inventory);
    await generating;

    const state = await store.readTaskState('tok');
    expect(state.inventoryEdited).toBe(true);
    expect(state.currentRevisionId).toBe(EDITED_REVISION_ID);
    expect(state.status).toBe('ready');
  });

  it('does not reopen a task that was submitted while the report was generating', async () => {
    await store.writeTaskState('tok', taskState());
    const held = deferred<typeof inventory>();
    vi.mocked(loadRevision).mockReturnValue(held.promise as never);

    const generating = generateRecommendationReport('tok');
    await store.updateTaskState('tok', (state) => {
      state.status = 'completed';
      state.submittedRevisionId = REVISION_ID;
    });
    held.resolve(inventory);
    await generating;

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('completed');
    expect(state.submittedRevisionId).toBe(REVISION_ID);
    expect(state.reportGenerated).toBe(true);
  });
});

describe('submitReviewAssessment', () => {
  let callbackBodies: Record<string, unknown>[];

  beforeEach(() => {
    callbackBodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        callbackBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200, statusText: 'OK' };
      }),
    );
  });

  const lastCallbackOutput = () =>
    callbackBodies.at(-1)?.output as Record<string, unknown>;

  it('reports inventoryEdited=true when an edit was recorded', async () => {
    await store.writeTaskState('tok', taskState({ inventoryEdited: true }));

    const result = await callSubmit({ token: 'tok' });

    expect(result.inventoryEdited).toBe(true);
    expect(lastCallbackOutput().inventoryEdited).toBe(true);
  });

  it('reports inventoryEdited=false when no edit was recorded', async () => {
    await store.writeTaskState('tok', taskState());

    const result = await callSubmit({ token: 'tok' });

    expect(result.inventoryEdited).toBe(false);
    expect(lastCallbackOutput().inventoryEdited).toBe(false);
  });

  it('submits the current revision and completes the task', async () => {
    await store.writeTaskState(
      'tok',
      taskState({ currentRevisionId: EDITED_REVISION_ID }),
    );

    const result = await callSubmit({ token: 'tok' });

    expect(result.inventoryRevisionId).toBe(EDITED_REVISION_ID);
    const state = await store.readTaskState('tok');
    expect(state.status).toBe('completed');
    expect(state.submittedRevisionId).toBe(EDITED_REVISION_ID);
  });

  it('reports the inventory entities on the callback', async () => {
    await store.writeTaskState('tok', taskState());

    await callSubmit({ token: 'tok' });

    expect(lastCallbackOutput().entities).toEqual([
      expect.objectContaining({ name: 'db-1' }),
    ]);
  });

  it('fires exactly one callback when the same task is submitted twice', async () => {
    await store.writeTaskState('tok', taskState());

    const results = await Promise.allSettled([
      callSubmit({ token: 'tok' }),
      callSubmit({ token: 'tok' }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(callbackBodies).toHaveLength(1);
  });

  describe('a DataPump + DMS database without migration schemas', () => {
    const dms = (fields: Record<string, unknown>) => ({
      dbIdentifier: 'TESTCDB_PDB1',
      included: true,
      recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
      migrationSchemas: [],
      ...fields,
    });
    const withRecords = (records: Record<string, unknown>[]) =>
      vi.mocked(loadRevision).mockResolvedValue({
        ...inventory,
        records,
      } as never);

    it('refuses to finalize, naming it, and leaves the task open', async () => {
      withRecords([dms({}), { dbIdentifier: 'ORCLCDB_PDB1', included: true }]);
      await store.writeTaskState('tok', taskState());

      await expect(callSubmit({ token: 'tok' })).rejects.toThrow(
        /Set the migration schemas of TESTCDB_PDB1 before finalizing/,
      );

      const state = await store.readTaskState('tok');
      expect(state.status).not.toBe('completed');
      expect(state.submittedRevisionId).toBeUndefined();
      expect(callbackBodies).toHaveLength(0);
    });

    it('still lets an edited inventory go back to the assessment', async () => {
      withRecords([dms({})]);
      await store.writeTaskState('tok', taskState({ inventoryEdited: true }));

      const result = await callSubmit({ token: 'tok' });

      expect(result.inventoryEdited).toBe(true);
      expect(callbackBodies).toHaveLength(1);
    });

    it.each([
      ['its schemas are set', dms({ migrationSchemas: ['HR', 'CO'] })],
      ['it is excluded from the migration', dms({ included: false })],
      [
        'it migrates with DataPump only',
        dms({ recMigrationStrategy: 'oracle-data-pump' }),
      ],
    ])('finalizes once %s', async (_case, record) => {
      withRecords([record]);
      await store.writeTaskState('tok', taskState());

      const result = await callSubmit({ token: 'tok' });

      expect(result.status).toBe('completed');
      expect(callbackBodies).toHaveLength(1);
    });

    it('refuses to finalize when the revision cannot be read to check it', async () => {
      vi.mocked(loadRevision).mockRejectedValue(new Error('disk error'));
      await store.writeTaskState('tok', taskState());

      await expect(callSubmit({ token: 'tok' })).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
      });

      const state = await store.readTaskState('tok');
      expect(state.status).not.toBe('completed');
      expect(callbackBodies).toHaveLength(0);
    });

    it('refuses to finalize a revision that changed while it was checked', async () => {
      // An excluded database passes the check; it is included again, without
      // marking an edit, before the task is claimed.
      await store.writeTaskState('tok', taskState());
      vi.mocked(loadRevision).mockImplementation((async () => {
        await store.updateTaskState('tok', (state) => {
          state.currentRevisionId = EDITED_REVISION_ID;
        });
        return { ...inventory, records: [dms({ included: false })] };
      }) as never);

      await expect(callSubmit({ token: 'tok' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });

      const state = await store.readTaskState('tok');
      expect(state.status).not.toBe('completed');
      expect(state.currentRevisionId).toBe(EDITED_REVISION_ID);
      expect(callbackBodies).toHaveLength(0);
    });

    it('refuses a re-assessment that Undo edits turned into a finalize', async () => {
      // The submit reads an edited inventory, so it skips the check; Undo
      // edits then restores the original revision and clears the mark before
      // the task is claimed.
      withRecords([dms({})]);
      await store.writeTaskState('tok', taskState());
      vi.spyOn(fs, 'readFile').mockResolvedValueOnce(
        JSON.stringify(
          taskState({
            inventoryEdited: true,
            currentRevisionId: EDITED_REVISION_ID,
          }),
        ),
      );

      await expect(callSubmit({ token: 'tok' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });

      const state = await store.readTaskState('tok');
      expect(state.status).not.toBe('completed');
      expect(callbackBodies).toHaveLength(0);
    });

    it('sends an edit made while it was checked back to the assessment', async () => {
      await store.writeTaskState('tok', taskState());
      vi.mocked(loadRevision).mockImplementation((async () => {
        await store.updateTaskState('tok', (state) => {
          state.currentRevisionId = EDITED_REVISION_ID;
          state.inventoryEdited = true;
        });
        return { ...inventory, records: [dms({ migrationSchemas: ['HR'] })] };
      }) as never);

      const result = await callSubmit({ token: 'tok' });

      expect(result.inventoryEdited).toBe(true);
      expect(result.inventoryRevisionId).toBe(EDITED_REVISION_ID);
    });
  });

  it('rejects a token with no task state', async () => {
    await expect(callSubmit({ token: 'missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(callbackBodies).toHaveLength(0);
  });

  it('reports a task state that cannot be read as a server error, not a missing task', async () => {
    await fs.writeFile(store.getTaskFilePath('tok'), '{ not json', 'utf-8');

    await expect(callSubmit({ token: 'tok' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
    expect(callbackBodies).toHaveLength(0);
  });

  it('rejects a task that has no inventory revision yet', async () => {
    await store.writeTaskState(
      'tok',
      taskState({ currentRevisionId: undefined }),
    );

    await expect(callSubmit({ token: 'tok' })).rejects.toThrow();
    expect(callbackBodies).toHaveLength(0);
  });
});
