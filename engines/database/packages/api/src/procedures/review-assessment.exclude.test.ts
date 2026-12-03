/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Excluding a successfully-assessed database on the "Review recommended
 * migration" screen.
 *
 * The switch writes `included: false` onto the record and nothing else, so what
 * is under test here is everything the engine must do *around* that write:
 *   - regenerate the recommendation report, because its figures are scoped to
 *     the included set;
 *   - leave `inventoryEdited` alone, so Finalize stays available and the
 *     workflow does not loop back through a whole re-assessment;
 *   - serialize back-to-back flips, so the report on disk is always the one for
 *     the latest revision;
 *   - refuse the change once the assessment has been finalized.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

vi.mock('../llm/generate-json.js', () => ({
  // Deterministic prose, so assertions can target the computed figures.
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
  findLatestRevisionIdInScope: vi.fn(),
  saveRevisionInScope: vi.fn(),
  appendScopedRevisionMetadata: vi.fn(),
  loadExecutionSettings: vi.fn(),
}));

const {
  loadRevision,
  saveRevisionInScope,
  appendScopedRevisionMetadata,
  loadExecutionSettings,
} = await import('./inventory-io.js');
const { updateReviewAssessmentRecord, queueReportGeneration } =
  await import('./review-assessment.js');
const { generateJson } = await import('../llm/generate-json.js');
const { createTaskStateStore } = await import('./task-state-store.js');
const { t } = await import('../init.js');

import type { IInventoryRecord } from '../schema/inventory.js';
import type { IReviewAssessmentTaskState } from '../schema/review-assessment.js';

const store =
  createTaskStateStore<IReviewAssessmentTaskState>('review-assessment');

const MIGRATION_ID = '11111111-1111-4111-8111-111111111111';
const REVISION_ID = '22222222-2222-4222-8222-222222222222';

const updateCaller = t
  .router({ updateRecord: updateReviewAssessmentRecord })
  .createCaller({} as never);

/** Every field `InventoryRecordSchema` requires, plus a real recommendation. */
function assessedRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'db-1',
    clusterName: 'cluster-1',
    dbEngineVersion: '19.0',
    dbEngineEdition: 'Enterprise',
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
    recTargetPlatform: 'rds',
    recInstanceType: 'db.r7i.large',
    recEdition: 'Standard',
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    recPricingYearlyUSD: 1000,
    ...overrides,
  } as IInventoryRecord;
}

function taskState(
  overrides: Partial<IReviewAssessmentTaskState> = {},
): IReviewAssessmentTaskState {
  return {
    migrationId: MIGRATION_ID,
    callback: 'http://localhost:9999/callback',
    createdAt: new Date(0).toISOString(),
    // The state the screen is in when the user reaches it: report already built.
    status: 'ready',
    currentRevisionId: REVISION_ID,
    originalRevisionId: REVISION_ID,
    reportGenerated: true,
    inventoryEdited: false,
    ...overrides,
  };
}

/**
 * A minimal revision store standing in for `inventory-io`: `saveRevisionInScope`
 * files the records under a fresh id and `loadRevision` reads them back. The
 * serialization test needs this — it has to observe which revision each queued
 * report generation actually rendered.
 */
let revisions: Map<string, IInventoryRecord[]>;

function seedRevision(records: IInventoryRecord[]): void {
  revisions.set(REVISION_ID, records);
}

/** A promise plus its resolver, used to hold a generation open mid-test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Wait for the fire-and-forget report generation to settle. */
async function waitForReport(token: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const state = await store.readTaskState(token);
      expect(state.reportGenerated).toBe(true);
      expect(state.status).not.toBe('generating_report');
      // The file too, not just the flag. `reportGenerated` is set in the task
      // state, and the callers here immediately `readReport()` — so waiting on
      // the flag alone is a race: on a loaded runner the state write is visible
      // before `report.md` is, and the read fails with ENOENT rather than
      // waiting a moment longer. Observed on CI; the local window is small
      // enough that it effectively never lost.
      await fs.access(reportPath(token));
    },
    { timeout: 5_000, interval: 10 },
  );
}

function reportPath(token: string): string {
  return join(store.getTaskDir(token), 'report.md');
}

async function readReport(token: string): Promise<string> {
  return fs.readFile(reportPath(token), 'utf-8');
}

/** The "Databases" row of the report's object-count table. */
function reportedDatabaseCount(markdown: string): number {
  const row = markdown.match(/\|\s*Databases\s*\|\s*([\d,]+)\s*\|/);
  if (!row) throw new Error('report has no Databases object-count row');
  return Number(row[1].replace(/,/g, ''));
}

/** Flip a row's include switch, exactly as the pilet's toggle does. */
async function setIncluded(
  token: string,
  recordIndex: number,
  record: IInventoryRecord,
  included: boolean,
) {
  return updateCaller.updateRecord({
    token,
    recordIndex,
    record: { ...record, included },
    editSection: 'assessment_output',
    comment: included
      ? 'Included record in migration'
      : 'Excluded record from migration',
  } as never);
}

let tmpDir: string;
let originalDataDir: string | undefined;

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;
  await store.ensureTasksDir();

  // Call history has to be cleared explicitly. On Vitest 4 `restoreAllMocks()`
  // is narrowed to `vi.spyOn` spies, so it no longer clears the call history or
  // the implementations of `vi.fn()` module mocks; without this an assertion
  // like "never saved a revision" would silently read an earlier test's calls.
  // `afterEach` also calls `vi.resetAllMocks()` so per-test
  // `mockImplementation` overrides fall back to the module factory's default.
  vi.clearAllMocks();

  revisions = new Map();
  vi.mocked(loadRevision).mockImplementation((async (
    _migrationId: string,
    revisionId: string,
  ) => ({
    migrationId: MIGRATION_ID,
    revisionId,
    fileName: 'inventory.csv',
    records: revisions.get(revisionId) ?? [],
  })) as never);
  vi.mocked(saveRevisionInScope).mockImplementation((async (
    _migrationId: string,
    records: IInventoryRecord[],
  ) => {
    const revisionId = randomUUID();
    revisions.set(revisionId, records);
    return { revisionId };
  }) as never);
  vi.mocked(appendScopedRevisionMetadata).mockResolvedValue(undefined as never);
  vi.mocked(loadExecutionSettings).mockResolvedValue(undefined as never);
});

afterEach(async () => {
  if (originalDataDir !== undefined) {
    process.env.DATA_DIR = originalDataDir;
  } else {
    delete process.env.DATA_DIR;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
  // `resetAllMocks` returns each `vi.fn()` to the implementation its module
  // factory supplied, which is what `restoreAllMocks` used to do on Vitest 3.
  // Tests that override `generateJson` would otherwise leak into later ones.
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe('excluding a database on review', () => {
  it('regenerates the recommendation report', async () => {
    const records = [
      assessedRecord({ dbIdentifier: 'keep-me' }),
      assessedRecord({ dbIdentifier: 'drop-me' }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    const result = await setIncluded('tok', 1, records[1], false);

    expect(result.reportRegenerating).toBe(true);
    await waitForReport('tok');
    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportGenerated).toBe(true);
  });

  it('writes a report that covers only the databases still included', async () => {
    const records = [
      assessedRecord({ dbIdentifier: 'keep-me' }),
      assessedRecord({ dbIdentifier: 'drop-me' }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    await setIncluded('tok', 1, records[1], false);
    await waitForReport('tok');

    const report = await readReport('tok');
    expect(reportedDatabaseCount(report)).toBe(1);
    expect(report).toContain(
      '1 database(s) were excluded from this migration on review',
    );
  });

  it('drops an excluded database from the specialist table', async () => {
    // A specialist row is named in the report, so its disappearance is directly
    // observable — the portfolio counts alone could not show *which* row went.
    const records = [
      assessedRecord({ dbIdentifier: 'keep-me' }),
      assessedRecord({
        dbIdentifier: 'needs-specialist',
        assessmentStatus: 'failure',
        assessmentStatusReason: 'Contact AWS DB Specialist SA',
      }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    await setIncluded('tok', 1, records[1], false);
    await waitForReport('tok');

    expect(await readReport('tok')).not.toContain('needs-specialist');
  });

  it('does not mark the inventory as edited, so Finalize stays available', async () => {
    // An `inventoryEdited` task disables Finalize and makes the workflow loop
    // back through a full re-assessment. Excluding a database must do neither.
    const records = [assessedRecord()];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    const result = await setIncluded('tok', 0, records[0], false);

    expect(result.inventoryEdited).toBe(false);
    await waitForReport('tok');
    expect((await store.readTaskState('tok')).inventoryEdited).toBe(false);
  });

  it('regenerates again when the database is put back', async () => {
    const records = [
      assessedRecord({ dbIdentifier: 'keep-me' }),
      assessedRecord({ dbIdentifier: 'drop-me' }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    await setIncluded('tok', 1, records[1], false);
    await waitForReport('tok');
    expect(reportedDatabaseCount(await readReport('tok'))).toBe(1);

    const back = await setIncluded(
      'tok',
      1,
      { ...records[1], included: false },
      true,
    );
    expect(back.reportRegenerating).toBe(true);
    await waitForReport('tok');

    const report = await readReport('tok');
    expect(reportedDatabaseCount(report)).toBe(2);
    expect(report).not.toContain('were excluded from this migration on review');
  });

  it('leaves the report alone for an edit that changes no inclusion', async () => {
    const records = [assessedRecord()];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    const result = await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: assessedRecord({ recEdition: 'Enterprise' }),
      editSection: 'assessment_output',
      comment: 'unrelated edit',
    } as never);

    expect(result.reportRegenerating).toBe(false);
    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportGenerated).toBe(true);
    await expect(readReport('tok')).rejects.toThrow();
  });

  it('serializes back-to-back flips so the report matches the final revision', async () => {
    // Fired in parallel these would race to write report.md, and the surviving
    // file could be the one rendered before the second exclusion landed.
    const records = [
      assessedRecord({ dbIdentifier: 'a' }),
      assessedRecord({ dbIdentifier: 'b' }),
      assessedRecord({ dbIdentifier: 'c' }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    await setIncluded('tok', 1, records[1], false);
    await setIncluded('tok', 2, records[2], false);
    await waitForReport('tok');

    const report = await readReport('tok');
    expect(reportedDatabaseCount(report)).toBe(1);
    expect(report).toContain(
      '2 database(s) were excluded from this migration on review',
    );
  });

  it('re-renders when the inventory moves while a report is being generated', async () => {
    // The revision can change without anything queueing a run — a lever/field
    // edit saves a new revision but deliberately does not regenerate. A run
    // that simply abandoned itself on a revision mismatch would then leave the
    // task in `generating_report` with nobody coming to finish it. It has to
    // render the new revision instead.
    const records = [
      assessedRecord({ dbIdentifier: 'a' }),
      assessedRecord({ dbIdentifier: 'b', included: false }),
    ];
    seedRevision(records);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'generating_report', reportGenerated: false }),
    );

    const base = vi.mocked(loadRevision).getMockImplementation()!;
    const started = deferred<void>();
    const held = deferred<void>();
    let loads = 0;
    vi.mocked(loadRevision).mockImplementation((async (
      migrationId: string,
      revisionId: string,
    ) => {
      loads += 1;
      if (loads === 1) {
        started.resolve();
        await held.promise;
      }
      return base(migrationId, revisionId);
    }) as never);

    const running = queueReportGeneration('tok');
    await started.promise;

    // An edit that saves a new revision and queues NOTHING.
    const edit = await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: assessedRecord({ dbIdentifier: 'a', recEdition: 'Enterprise' }),
      editSection: 'assessment_output',
      comment: 'unrelated edit mid-generation',
    } as never);
    expect(edit.reportRegenerating).toBe(false);

    held.resolve();
    await running;

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportGenerated).toBe(true);
    // Settled on the revision the edit produced, not the one it started from.
    expect(state.reportRevisionId).toBe(state.currentRevisionId);
    expect(state.reportRevisionId).toBe(edit.revisionId);
  });

  it('settles on a report that covers the task current revision', async () => {
    // The invariant the whole scheme exists for: whenever the task reads
    // `ready`, the report on disk is the one for the revision the table is
    // showing. Here a flip lands while a generation is mid-render.
    const records = [
      assessedRecord({ dbIdentifier: 'a' }),
      assessedRecord({ dbIdentifier: 'b' }),
    ];
    seedRevision(records);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'generating_report', reportGenerated: false }),
    );

    const base = vi.mocked(loadRevision).getMockImplementation()!;
    const started = deferred<void>();
    const held = deferred<void>();
    let loads = 0;
    vi.mocked(loadRevision).mockImplementation((async (
      migrationId: string,
      revisionId: string,
    ) => {
      loads += 1;
      if (loads === 1) {
        started.resolve();
        await held.promise;
      }
      return base(migrationId, revisionId);
    }) as never);

    const running = queueReportGeneration('tok');
    await started.promise;
    await setIncluded('tok', 1, records[1], false);
    held.resolve();
    await running;
    await waitForReport('tok');

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportRevisionId).toBe(state.currentRevisionId);
    // And the report really is the post-exclusion one.
    const report = await readReport('tok');
    expect(reportedDatabaseCount(report)).toBe(1);
    expect(report).toContain(
      '1 database(s) were excluded from this migration on review',
    );
  });

  it('skips a queued run whose revision is already covered', async () => {
    // Queued runs can pile up behind one another; once the first has rendered
    // the current revision the rest have nothing to do, and re-rendering would
    // spend a prose call per redundant run.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'generating_report', reportGenerated: false }),
    );

    await queueReportGeneration('tok');
    const loadsAfterFirst = vi.mocked(loadRevision).mock.calls.length;
    const settled = await store.readTaskState('tok');

    await queueReportGeneration('tok');

    expect(vi.mocked(loadRevision).mock.calls.length).toBe(loadsAfterFirst);
    expect(await store.readTaskState('tok')).toEqual(settled);
  });

  it('keeps the report it already has when a regeneration fails', async () => {
    // A failed render must not erase the knowledge of a report sitting on disk
    // from an earlier revision: the task would go `ready` with
    // reportGenerated=false, the pilet would stop loading report.md, and the
    // user would be left with no report at all even though a good one exists.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({ reportGenerated: true, reportRevisionId: 'older-revision' }),
    );
    // Rendering fails: a plain file sits where the task directory has to be.
    await fs.writeFile(store.getTaskDir('tok'), 'not a directory', 'utf-8');

    await queueReportGeneration('tok');

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.reportGenerated).toBe(true);
    expect(state.reportRevisionId).toBe('older-revision');
  });

  it('settles on the last render when the revision keeps moving', async () => {
    // Every record edit moves the revision, not just an inclusion change, so a
    // user editing other fields during a render can outrun it. Giving up has to
    // leave the task showing the last completed report, not stuck generating
    // and not `ready` with no report.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'generating_report', reportGenerated: false }),
    );

    // The revision moves during every single render.
    let renders = 0;
    vi.mocked(generateJson).mockImplementation((async () => {
      renders += 1;
      await store.updateTaskState('tok', (state) => {
        state.currentRevisionId = `moved-${renders}`;
      });
      return {
        executiveSummary: ['stub'],
        licensingNote: ['stub'],
        rightSizingNote: ['stub'],
        conclusion: ['stub'],
      };
    }) as never);

    await queueReportGeneration('tok');

    expect(renders).toBeGreaterThan(1);
    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    // A report exists and the state says which revision it covers — behind the
    // current one, but present and honestly labelled.
    expect(state.reportGenerated).toBe(true);
    expect(state.reportRevisionId).not.toBe(state.currentRevisionId);
    await expect(readReport('tok')).resolves.toContain(
      '# Database migration assessment report',
    );
  });

  it('keeps the existing report when the render after a toggle fails', async () => {
    // The toggle itself used to clear `reportGenerated`, so this path still
    // ended with no report even after the failure path stopped clearing it —
    // the earlier test set the state up directly and so never caught it.
    // Whether a render is running is `status`; whether the report is current is
    // the revision comparison. Neither needs to destroy the record of a report
    // that is sitting on disk.
    const records = [
      assessedRecord({ dbIdentifier: 'a' }),
      assessedRecord({ dbIdentifier: 'b' }),
    ];
    seedRevision(records);
    await store.writeTaskState(
      'tok',
      taskState({ reportGenerated: true, reportRevisionId: REVISION_ID }),
    );
    // Rendering will fail: a plain file sits where the task directory must be.
    await fs.writeFile(store.getTaskDir('tok'), 'not a directory', 'utf-8');

    const result = await setIncluded('tok', 1, records[1], false);
    expect(result.reportRegenerating).toBe(true);
    await vi.waitFor(
      async () => {
        expect((await store.readTaskState('tok')).status).toBe('ready');
      },
      { timeout: 5_000, interval: 10 },
    );

    const state = await store.readTaskState('tok');
    // The report from the previous revision is still known and still named.
    expect(state.reportGenerated).toBe(true);
    expect(state.reportRevisionId).toBe(REVISION_ID);
  });

  it('settles the status even when there is nothing to render', async () => {
    // A run that finds its revision already covered takes an early exit. If an
    // earlier run had recorded its render but failed to write the status, that
    // exit would leave the task generating with nobody left to clear it.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({
        status: 'generating_report',
        reportGenerated: true,
        reportRevisionId: REVISION_ID,
      }),
    );
    const loadsBefore = vi.mocked(loadRevision).mock.calls.length;

    await queueReportGeneration('tok');

    // Nothing was re-rendered…
    expect(vi.mocked(loadRevision).mock.calls.length).toBe(loadsBefore);
    // …but the spinner is no longer left running.
    expect((await store.readTaskState('tok')).status).toBe('ready');
  });

  it('does not pass off an unloadable revision as a generated report', async () => {
    // A revision that cannot be loaded is a failed render, not an empty
    // successful one. Recording it would overwrite a good report from an
    // earlier revision AND claim to cover the new one, so every later queued
    // run would take the "already covered" exit and the task would settle
    // `ready` on an empty report the user could finalize.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({ reportGenerated: true, reportRevisionId: 'older-revision' }),
    );
    // A report from that earlier revision is already on disk.
    await fs.mkdir(store.getTaskDir('tok'), { recursive: true });
    await fs.writeFile(reportPath('tok'), 'EARLIER REPORT', 'utf-8');

    vi.mocked(loadRevision).mockRejectedValue(
      new Error('revision is missing') as never,
    );

    await queueReportGeneration('tok');

    const state = await store.readTaskState('tok');
    // Not stuck…
    expect(state.status).toBe('ready');
    // …the earlier report is still the one recorded, untouched on disk…
    expect(state.reportGenerated).toBe(true);
    expect(state.reportRevisionId).toBe('older-revision');
    expect(await readReport('tok')).toBe('EARLIER REPORT');
    // …and the current revision is NOT claimed as covered, so a later run
    // will try again rather than short-circuiting.
    expect(state.reportRevisionId).not.toBe(state.currentRevisionId);
  });

  it('does not overwrite a status another flow set while a run was queued', async () => {
    // Queued runs can land long after they were queued. Clearing "generating"
    // must not mean "set anything that isn't completed to ready" — that would
    // stomp a status some other flow owns, such as a re-assessment in
    // progress.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({
        status: 'pending',
        reportGenerated: true,
        reportRevisionId: REVISION_ID,
      }),
    );

    await queueReportGeneration('tok');

    expect((await store.readTaskState('tok')).status).toBe('pending');
  });

  it('leaves the task generating when a failed render has a successor queued', async () => {
    // Settling after a failed render would advertise `ready` before the queued
    // run had even started — and nothing puts the status back — so the user
    // could finalize mid-render and that run would rewrite report.md
    // underneath them. The last run settles; the others leave it alone.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'generating_report', reportGenerated: false }),
    );

    const base = vi.mocked(loadRevision).getMockImplementation()!;
    const started = deferred<void>();
    const held = deferred<void>();
    let loads = 0;
    vi.mocked(loadRevision).mockImplementation((async (
      migrationId: string,
      revisionId: string,
    ) => {
      loads += 1;
      if (loads === 1) {
        started.resolve();
        await held.promise;
        throw new Error('revision vanished mid-render');
      }
      return base(migrationId, revisionId);
    }) as never);

    const first = queueReportGeneration('tok');
    await started.promise;
    const second = queueReportGeneration('tok');

    held.resolve();
    await first;

    // The first run failed, but the second is queued — still generating.
    expect((await store.readTaskState('tok')).status).toBe('generating_report');

    await second;

    const settled = await store.readTaskState('tok');
    expect(settled.status).toBe('ready');
    expect(settled.reportGenerated).toBe(true);
    expect(settled.reportRevisionId).toBe(settled.currentRevisionId);
  });

  it('records which databases the report covered', async () => {
    // The review screen compares this with the inventory on screen, because
    // every edit moves the revision while only an inclusion change regenerates
    // — so revisions alone would flag edits that cannot have changed the
    // report, with nothing able to clear the warning.
    const records = [
      assessedRecord({ dbIdentifier: 'keep' }),
      assessedRecord({ dbIdentifier: 'drop' }),
    ];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    await setIncluded('tok', 1, records[1], false);
    await waitForReport('tok');

    const state = await store.readTaskState('tok');
    expect(state.reportExcludedDbIdentifiers).toEqual(['drop']);

    // An edit that changes no inclusion leaves the recorded set alone, so the
    // screen does not call the report out of date.
    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: assessedRecord({
        dbIdentifier: 'keep',
        recEdition: 'Enterprise',
      }),
      editSection: 'assessment_output',
      comment: 'unrelated edit',
    } as never);

    expect(
      (await store.readTaskState('tok')).reportExcludedDbIdentifiers,
    ).toEqual(['drop']);
  });

  it('does not replace the report it has with a render it knows is stale', async () => {
    // Rendering waits on a model prose call, so the inventory can move in that
    // window. Writing the finished markdown anyway would replace a report with
    // a staler one — and on a task finalized meanwhile, with a report for a
    // revision the user never submitted.
    seedRevision([assessedRecord({ dbIdentifier: 'a' })]);
    await store.writeTaskState(
      'tok',
      taskState({
        status: 'generating_report',
        reportGenerated: true,
        reportRevisionId: 'older-revision',
      }),
    );
    await fs.mkdir(store.getTaskDir('tok'), { recursive: true });
    await fs.writeFile(reportPath('tok'), 'EARLIER REPORT', 'utf-8');

    // The first render's revision moves out from under it; the revision it
    // moves to cannot be loaded, so the follow-up attempt fails.
    let proseCalls = 0;
    vi.mocked(generateJson).mockImplementation((async () => {
      proseCalls += 1;
      if (proseCalls === 1) {
        await store.updateTaskState('tok', (state) => {
          state.currentRevisionId = 'vanished-revision';
        });
      }
      return {
        executiveSummary: ['stub'],
        licensingNote: ['stub'],
        rightSizingNote: ['stub'],
        conclusion: ['stub'],
      };
    }) as never);
    const base = vi.mocked(loadRevision).getMockImplementation()!;
    vi.mocked(loadRevision).mockImplementation((async (
      migrationId: string,
      revisionId: string,
    ) => {
      if (revisionId === 'vanished-revision') throw new Error('gone');
      return base(migrationId, revisionId);
    }) as never);

    await queueReportGeneration('tok');

    const state = await store.readTaskState('tok');
    // Not stuck…
    expect(state.status).toBe('ready');
    // …and the report it already had is untouched, on disk and in the state,
    // rather than overwritten by a render that was already out of date.
    expect(await readReport('tok')).toBe('EARLIER REPORT');
    expect(state.reportRevisionId).toBe('older-revision');
  });

  it('refuses an edit that finishes after the task was finalized', async () => {
    // The completion check at the top of the procedure runs before several
    // awaits, so a task can be finalized while an edit is being saved. Moving
    // `currentRevisionId` afterwards would unfreeze a submitted task's
    // revision — which submit relies on staying put, and which decides whether
    // a late render is accepted.
    const records = [assessedRecord({ dbIdentifier: 'a' })];
    seedRevision(records);
    await store.writeTaskState('tok', taskState());

    // Finalize while the edit is mid-save.
    vi.mocked(appendScopedRevisionMetadata).mockImplementation((async () => {
      await store.updateTaskState('tok', (state) => {
        state.status = 'completed';
        state.submittedRevisionId = state.currentRevisionId;
      });
    }) as never);

    await expect(setIncluded('tok', 0, records[0], false)).rejects.toThrow(
      /already been completed/,
    );

    const state = await store.readTaskState('tok');
    // The submitted revision is still the one that was submitted.
    expect(state.currentRevisionId).toBe(state.submittedRevisionId);
    expect(state.currentRevisionId).toBe(REVISION_ID);
  });

  it('refuses to change inclusion once the assessment is finalized', async () => {
    // The switch renders disabled on a submitted task; the engine agrees, so a
    // stale tab cannot still exclude a database after wave planning started.
    const records = [assessedRecord()];
    seedRevision(records);
    await store.writeTaskState(
      'tok',
      taskState({ status: 'completed', submittedRevisionId: REVISION_ID }),
    );

    await expect(setIncluded('tok', 0, records[0], false)).rejects.toThrow(
      /already been completed/,
    );
    expect(vi.mocked(saveRevisionInScope)).not.toHaveBeenCalled();
  });
});
