/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

vi.mock('./inventory-io.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./inventory-io.js')>()),
  loadRevision: vi.fn(),
  findLatestRevisionIdInScope: vi.fn(),
  saveRevisionInScope: vi.fn(),
  appendScopedRevisionMetadata: vi.fn(),
}));

const {
  loadRevision,
  findLatestRevisionIdInScope,
  saveRevisionInScope,
  appendScopedRevisionMetadata,
} = await import('./inventory-io.js');
const { filterRecords, updateReviewAssessmentIssuesRecord } =
  await import('./review-assessment-issues.js');
const { createTaskStateStore } = await import('./task-state-store.js');
const { t } = await import('../init.js');

import {
  ASSESSMENT_STATUS_FAILURE,
  ASSESSMENT_STATUS_PENDING,
  ASSESSMENT_STATUS_SUCCESS,
  type IInventoryRecord,
} from '../schema/inventory.js';
import type { IReviewAssessmentIssuesTaskState } from '../schema/review-assessment-issues.js';

function rec(
  dbIdentifier: string,
  assessmentStatus?: string,
  assessmentErrorCode?: string,
): IInventoryRecord {
  return {
    dbIdentifier,
    assessmentStatus,
    assessmentErrorCode,
  } as IInventoryRecord;
}

/** Records spanning every error category plus a success and a no-code failure. */
const RECORDS: IInventoryRecord[] = [
  rec('app-readiness', 'failure', 'VERSION_UPGRADE_VERSION_TOO_LOW'),
  rec(
    'edition',
    'failure',
    'EDITION_DOWNGRADE_ENTERPRISE_FEATURES_NO_UPGRADE_PLAN',
  ),
  rec('sizing', 'failure', 'SIZING_NO_MATCHING_INSTANCE_FOUND'),
  rec('version-parse', 'failure', 'VERSION_PARSE_INVALID_VERSION'),
  rec('no-code', 'failure', undefined),
  rec('ok', 'success', undefined),
];

describe('filterRecords', () => {
  it('status=failure with no error-code filter captures every failed row', () => {
    // Mirrors the single unconditional "Review assessment issues" task: it
    // passes only a status filter, so all failures land in Items to Resolve
    // regardless of error code (including the no-code case).
    const matched = filterRecords(RECORDS, 'failure');
    expect(matched.map((m) => m.record.dbIdentifier)).toEqual([
      'app-readiness',
      'edition',
      'sizing',
      'version-parse',
      'no-code',
    ]);
  });

  it('excludes successful rows', () => {
    const matched = filterRecords(RECORDS, 'failure');
    expect(matched.some((m) => m.record.dbIdentifier === 'ok')).toBe(false);
  });

  it('still supports an optional error-code regex when provided', () => {
    const matched = filterRecords(
      RECORDS,
      'failure',
      undefined,
      '^(VERSION_UPGRADE_|EDITION_DOWNGRADE_)',
    );
    expect(matched.map((m) => m.record.dbIdentifier)).toEqual([
      'app-readiness',
      'edition',
    ]);
  });

  it('treats a missing error code as UNKNOWN_ERROR for matching', () => {
    const matched = filterRecords(
      RECORDS,
      'failure',
      undefined,
      '^UNKNOWN_ERROR',
    );
    expect(matched.map((m) => m.record.dbIdentifier)).toEqual(['no-code']);
  });

  it('keeps a corrected row in the set the task surfaced it in', () => {
    // A row fixed by hand is `pending`, which matches none of the filters that
    // routed it here. Applying the filters to it would jump the row out of
    // "Items to resolve" into the read-only "Other results" table the instant
    // the user saved — and would shift every later filtered index.
    const corrected = [
      rec('fixed', ASSESSMENT_STATUS_PENDING, undefined),
      ...RECORDS,
    ];

    const matched = filterRecords(corrected, 'failure', undefined, '^SIZING_');

    expect(matched.map((m) => m.record.dbIdentifier)).toEqual([
      'fixed',
      'sizing',
    ]);
  });
});

// ─── updateReviewAssessmentIssuesRecord ──────────────────────────────────────

const store = createTaskStateStore<IReviewAssessmentIssuesTaskState>(
  'review-assessment-issues',
);

const MIGRATION_ID = '11111111-1111-4111-8111-111111111111';
const REVISION_ID = '22222222-2222-4222-8222-222222222222';
const NEW_REVISION_ID = '33333333-3333-4333-8333-333333333333';

function inventory(records: IInventoryRecord[]) {
  return {
    migrationId: MIGRATION_ID,
    revisionId: REVISION_ID,
    fileName: 'inventory.csv',
    records,
  };
}

/**
 * A record with every field `InventoryRecordSchema` requires — the update
 * procedure validates its `record` input against the full schema, so the
 * lightweight `rec()` above is only usable for the records already stored in a
 * revision.
 */
function fullRecord(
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
    ...overrides,
  } as IInventoryRecord;
}

/** The failing row the specialist page routes a user to. */
function failingRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return fullRecord({
    dbIdentifier: 'RACEXA_PDB1',
    racRequired: true,
    assessmentStatus: ASSESSMENT_STATUS_FAILURE,
    assessmentStatusReason: 'Contact AWS DB Specialist SA to discuss',
    assessmentErrorCode: 'TARGET_SELECTION_SPECIALIST_REQUIRED',
    ...overrides,
  });
}

function taskState(
  overrides: Partial<IReviewAssessmentIssuesTaskState> = {},
): IReviewAssessmentIssuesTaskState {
  return {
    migrationId: MIGRATION_ID,
    callback: 'http://localhost:9999/callback',
    createdAt: new Date(0).toISOString(),
    status: 'pending',
    filterStatus: ASSESSMENT_STATUS_FAILURE,
    currentRevisionId: REVISION_ID,
    ...overrides,
  } as IReviewAssessmentIssuesTaskState;
}

const updateCaller = t
  .router({ updateRecord: updateReviewAssessmentIssuesRecord })
  .createCaller({} as never);

/** A record as it was written into the new revision. */
function savedRecord(index = 0): IInventoryRecord {
  const [, records] = vi.mocked(saveRevisionInScope).mock.calls[0];
  return (records as IInventoryRecord[])[index];
}

let tmpDir: string;
let originalDataDir: string | undefined;

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;
  await store.ensureTasksDir();
  vi.mocked(findLatestRevisionIdInScope).mockResolvedValue(REVISION_ID);
  vi.mocked(saveRevisionInScope).mockResolvedValue({
    revisionId: NEW_REVISION_ID,
  } as never);
  vi.mocked(appendScopedRevisionMetadata).mockResolvedValue(undefined as never);
});

afterEach(async () => {
  if (originalDataDir !== undefined) {
    process.env.DATA_DIR = originalDataDir;
  } else {
    delete process.env.DATA_DIR;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
  // `restoreAllMocks` only restores `vi.spyOn` spies; as of Vitest 4 it no
  // longer clears the recorded calls of `vi.fn()` module mocks. `savedRecord()`
  // reads `mock.calls[0]`, so without an explicit clear the next test would
  // silently assert against this test's first call.
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('updateReviewAssessmentIssuesRecord', () => {
  it('moves a corrected row to "pending assessment" so the re-assessment includes it', async () => {
    // The bug this fixes: the edit preserved `failure`, so a row the user had
    // just fixed still counted as incomplete and the re-assess gate offered to
    // exclude it.
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([failingRecord()]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ racRequired: false }),
      comment: 'clear RAC',
    } as never);

    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_PENDING);
    expect(savedRecord().assessmentStatusReason).toBe('');
    expect(savedRecord().assessmentErrorCode).toBeUndefined();
    // The correction itself still lands.
    expect(savedRecord().racRequired).toBe(false);
  });

  it('records the status transition in the revision history', async () => {
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([failingRecord()]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ racRequired: false }),
      comment: 'clear RAC',
    } as never);

    const [, metadata] = vi.mocked(appendScopedRevisionMetadata).mock.calls[0];
    const changed = metadata.recordChanges[0].changes.map((c) => c.fieldKey);
    expect(changed).toContain('assessmentStatus');
    expect(changed).toContain('racRequired');
  });

  it('leaves the status alone when only `included` is toggled', async () => {
    // Both the "Exclude incomplete assessments" action and the per-row include
    // toggle come through this procedure. Marking those rows pending would
    // mislabel them AND undo the exclusion the user asked for.
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([failingRecord()]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ included: false }),
      comment: 'Excluded incomplete assessment from migration',
    } as never);

    expect(savedRecord().included).toBe(false);
    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_FAILURE);
    expect(savedRecord().assessmentStatusReason).toBe(
      'Contact AWS DB Specialist SA to discuss',
    );
  });

  it('still treats an include toggle as no edit on a revision predating a schema default', async () => {
    // `sourceEngine` and `migrationSchemas` carry schema defaults, so the
    // incoming (schema-validated) payload has them even when an older stored
    // revision does not. Diffed naively that reads as a user edit and every
    // exclusion would mislabel its row as corrected.
    const legacy = failingRecord();
    delete (legacy as Record<string, unknown>).sourceEngine;
    delete (legacy as Record<string, unknown>).migrationSchemas;
    vi.mocked(loadRevision).mockResolvedValue(inventory([legacy]) as never);
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ included: false }),
      comment: 'Excluded incomplete assessment from migration',
    } as never);

    expect(savedRecord().included).toBe(false);
    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_FAILURE);
  });

  it('leaves an identifier saved before the rules as it is when only `included` is toggled', async () => {
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([failingRecord({ dbIdentifier: 'RACEXA/PDB1' })]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ dbIdentifier: 'RACEXA/PDB1', included: false }),
      comment: 'Excluded incomplete assessment from migration',
    } as never);

    expect(savedRecord().dbIdentifier).toBe('RACEXA/PDB1');
    expect(savedRecord().included).toBe(false);
    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_FAILURE);
    expect(savedRecord().assessmentErrorCode).toBe(
      'TARGET_SELECTION_SPECIALIST_REQUIRED',
    );
  });

  it('can still exclude a record that shares a projectName with another', async () => {
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([
        failingRecord({ dbIdentifier: 'RACEXA_PDB1' }),
        failingRecord({ dbIdentifier: 'RACEXA-PDB1' }),
      ]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ dbIdentifier: 'RACEXA_PDB1', included: false }),
      comment: 'Excluded incomplete assessment from migration',
    } as never);

    expect(savedRecord().included).toBe(false);
  });

  it('still checks an identifier the edit changes', async () => {
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([
        failingRecord(),
        failingRecord({ dbIdentifier: 'OTHER' }),
      ]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await expect(
      updateCaller.updateRecord({
        token: 'tok',
        recordIndex: 0,
        record: failingRecord({ dbIdentifier: 'other' }),
        comment: 'rename',
      } as never),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ dbIdentifier: 'RACEXA/PDB2' }),
      comment: 'rename',
    } as never);
    expect(savedRecord().dbIdentifier).toBe('RACEXA_PDB2');
  });

  it('keeps an explicit exclusion when the same edit also corrects data', async () => {
    // Switching a row to "not included" wins regardless of whether it was also
    // updated, so it stays excluded even though it now reads as pending.
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([failingRecord()]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ racRequired: false, included: false }),
      comment: 'fixed but excluded anyway',
    } as never);

    expect(savedRecord().included).toBe(false);
    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_PENDING);
  });

  it('does not touch the status of a row that assessed successfully', async () => {
    const succeeded = failingRecord({
      assessmentStatus: ASSESSMENT_STATUS_SUCCESS,
      assessmentStatusReason: '',
      assessmentErrorCode: undefined,
    });
    vi.mocked(loadRevision).mockResolvedValue(inventory([succeeded]) as never);
    await store.writeTaskState('tok', taskState({ filterStatus: undefined }));

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: { ...succeeded, racRequired: false },
      comment: 'tweak',
    } as never);

    expect(savedRecord().assessmentStatus).toBe(ASSESSMENT_STATUS_SUCCESS);
  });

  it('resolves the filtered index against the full inventory', async () => {
    // The pilet sends the index within "Items to resolve"; only the failing row
    // is in there, so index 0 must land on the second record of the inventory.
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([
        rec('HAPPY_PDB1', ASSESSMENT_STATUS_SUCCESS),
        failingRecord(),
      ]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: failingRecord({ racRequired: false }),
      comment: 'clear RAC',
    } as never);

    expect(savedRecord(0).assessmentStatus).toBe(ASSESSMENT_STATUS_SUCCESS);
    expect(savedRecord(1).assessmentStatus).toBe(ASSESSMENT_STATUS_PENDING);
  });

  it('keeps a corrected row editable, so a second correction still resolves', async () => {
    // Once the first edit makes the row `pending`, `filterRecords` must still
    // return it at the same filtered index — otherwise a follow-up edit would
    // land on the wrong record (or be rejected as out of range).
    const corrected = failingRecord({
      assessmentStatus: ASSESSMENT_STATUS_PENDING,
      assessmentStatusReason: '',
      assessmentErrorCode: undefined,
    });
    vi.mocked(loadRevision).mockResolvedValue(
      inventory([
        rec('HAPPY_PDB1', ASSESSMENT_STATUS_SUCCESS),
        corrected,
      ]) as never,
    );
    await store.writeTaskState('tok', taskState());

    await updateCaller.updateRecord({
      token: 'tok',
      recordIndex: 0,
      record: { ...corrected, racRequired: false },
      comment: 'second correction',
    } as never);

    expect(savedRecord(1).racRequired).toBe(false);
    expect(savedRecord(1).assessmentStatus).toBe(ASSESSMENT_STATUS_PENDING);
  });
});
