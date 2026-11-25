/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  mergeRecordPreservingAssessment,
  mergeRecordPreservingDerivedRecommendations,
  mergeRecordPreservingStatusAndDerivedRecommendations,
  isIncompleteAssessmentStatus,
  markRecordPendingReassessment,
  ASSESSMENT_STATUS_FAILURE,
  ASSESSMENT_STATUS_PENDING,
  ASSESSMENT_STATUS_SUCCESS,
  RECOMMENDATION_OVERRIDE_FIELDS,
  DERIVED_RECOMMENDATION_FIELDS,
  EditedInventoryRecordSchema,
  InventoryRecordSchema,
  type IInventoryRecord,
} from './inventory.js';
import {
  RECOMMENDATION_FIELDS,
  PROTECTED_ASSESSMENT_FIELDS,
} from './inventory.js';
import {
  SQLSERVER_RECOMMENDATION_FIELDS,
  SQLSERVER_PROTECTED_ASSESSMENT_FIELDS,
} from './sqlserver-inventory.js';
import {
  RECOMMENDATION_OVERRIDE_KEYS,
  isRdsLicenseModel,
  pricingLicenseTypeFor,
} from '../assessment-workflows/types.js';
import { buildRecommendationOverrides } from '../procedures/assessment-overrides.js';

/**
 * Helper to create a minimal valid IInventoryRecord with optional overrides.
 * Annotation fields (arbitrary extra keys) can be added via the overrides.
 */
function makeRecord(overrides: Record<string, unknown> = {}): IInventoryRecord {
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

describe('EditedInventoryRecordSchema', () => {
  it("keeps every field of a record that isn't SQL Server's, extra ones included", () => {
    const oracle = makeRecord({
      sourceEngine: 'oracle',
      migrationSchemas: ['HR', 'NONE'],
      'Owner team': 'payments',
    });

    expect(EditedInventoryRecordSchema.parse(oracle)).toEqual(
      InventoryRecordSchema.parse(oracle),
    );
  });

  it('saves Migration Databases of None alone, in any case, as none', () => {
    const edited = (migrationDatabases: string[]) =>
      EditedInventoryRecordSchema.parse(
        makeRecord({ sourceEngine: 'sqlserver', migrationDatabases }),
      ).migrationDatabases;

    expect(edited([' NONE '])).toEqual([]);
    expect(edited(['Sales', 'None'])).toEqual(['Sales', 'None']);
  });
});

describe('mergeRecordPreservingAssessment', () => {
  it('preserves annotation fields from the incoming record', () => {
    const existing = makeRecord({
      customField1: 'value1',
      customField2: 'value2',
    });

    const incoming = makeRecord({
      customField1: 'updated',
      customField3: 'new',
    });

    const result = mergeRecordPreservingAssessment(existing, incoming);

    // Annotation fields from incoming are preserved
    expect((result as Record<string, unknown>)['customField1']).toBe('updated');
    expect((result as Record<string, unknown>)['customField3']).toBe('new');
  });

  it('drops annotation fields absent from the incoming record', () => {
    const existing = makeRecord({
      customField1: 'value1',
      customField2: 'value2',
    });

    const incoming = makeRecord({
      customField1: 'updated',
      customField3: 'new',
    });

    const result = mergeRecordPreservingAssessment(existing, incoming);

    // customField2 was on existing but NOT on incoming — it should be dropped
    expect((result as Record<string, unknown>)['customField2']).toBeUndefined();
  });

  it('preserves protected assessment fields from the existing record', () => {
    const existing = makeRecord({
      assessmentStatus: 'completed',
      recTargetPlatform: 'Aurora PostgreSQL',
      customField1: 'old-value',
    });

    const incoming = makeRecord({
      customField1: 'new-value',
    });

    const result = mergeRecordPreservingAssessment(existing, incoming);

    // Assessment fields from existing are preserved even though incoming lacks them
    expect(result.assessmentStatus).toBe('completed');
    expect(result.recTargetPlatform).toBe('Aurora PostgreSQL');
    // Annotation field from incoming is kept
    expect((result as Record<string, unknown>)['customField1']).toBe(
      'new-value',
    );
  });
});

describe('license-model override validation', () => {
  // `recLicenseModel` is free text in the record, and unlike `recTargetPlatform`
  // it used to reach the pricing layer unchecked: `pricingLicenseTypeFor` mapped
  // anything unrecognised to License Included, so a near-miss edit produced a
  // confidently wrong cost with no error. The override layer now drops invalid
  // values (the engine recomputes the license model) and the mapping is
  // exhaustive.
  it('accepts the three valid license models', () => {
    for (const value of ['li', 'byom', 'byol']) {
      expect(isRdsLicenseModel(value)).toBe(true);
      const overrides = buildRecommendationOverrides(
        { dbIdentifier: 'db1', recLicenseModel: value } as never,
        new Set(['recLicenseModel']),
      );
      expect(overrides).toEqual({ licenseModel: value });
    }
  });

  it.each(['BYOM', 'li ', 'License Included', 'rds-byom', '', 'LI'])(
    'drops the invalid license-model override %o',
    (value) => {
      expect(isRdsLicenseModel(value)).toBe(false);
      expect(
        buildRecommendationOverrides(
          { dbIdentifier: 'db1', recLicenseModel: value } as never,
          new Set(['recLicenseModel']),
        ),
      ).toBeUndefined();
    },
  );

  it('keeps the legacy implied license model when the explicit override is invalid', () => {
    // A hand-edited `recLicenseModel` of 'BYOM' is dropped, but it must not
    // also discard the license model implied by a legacy `recTargetPlatform`:
    // that left RDS Custom with no license model for the engine to recompute,
    // and nothing to stop it pairing RDS Custom with License Included.
    expect(
      buildRecommendationOverrides(
        {
          dbIdentifier: 'db1',
          recTargetPlatform: 'rds-byom',
          recLicenseModel: 'BYOM',
        } as never,
        new Set(['recTargetPlatform', 'recLicenseModel']),
      ),
    ).toEqual({ targetPlatform: 'rds-custom', licenseModel: 'byom' });
  });

  it('lets a valid explicit override win over the legacy implied model', () => {
    expect(
      buildRecommendationOverrides(
        {
          dbIdentifier: 'db1',
          recTargetPlatform: 'rds-byom',
          recLicenseModel: 'li',
        } as never,
        new Set(['recTargetPlatform', 'recLicenseModel']),
      ),
    ).toEqual({ targetPlatform: 'rds-custom', licenseModel: 'li' });
  });

  it('maps each license model to its pricing license type', () => {
    expect(pricingLicenseTypeFor('li')).toBe('rds-li');
    expect(pricingLicenseTypeFor('byom')).toBe('rds-byom');
    expect(pricingLicenseTypeFor('byol')).toBe('rds-byol');
  });

  it('throws rather than defaulting to License Included on an unknown value', () => {
    expect(() => pricingLicenseTypeFor('BYOM' as never)).toThrowError(
      /Unsupported license model/,
    );
  });
});

describe('SQL Server vs base recommendation field lists', () => {
  // The SQL Server schema mirrors the base recommendation list, and each feeds
  // its own protected-field set (what discovery / review-inventory refuse to let
  // a user overwrite). The two drifted historically — `recStorageVolumeCount`
  // and `recStoragePerVolumeGiB` were only in the base list — which silently
  // leaves an assessment-populated field unprotected for whichever consumer
  // reads the SQL Server set. Assert they stay identical so a new `rec*` field
  // cannot be added to one and forgotten in the other.
  it('lists the same recommendation fields as the base schema', () => {
    expect([...SQLSERVER_RECOMMENDATION_FIELDS].sort()).toEqual(
      [...RECOMMENDATION_FIELDS].sort(),
    );
  });

  it('protects every base-protected field in the SQL Server set', () => {
    const missing = [...PROTECTED_ASSESSMENT_FIELDS].filter(
      (f) => !SQLSERVER_PROTECTED_ASSESSMENT_FIELDS.has(f),
    );
    expect(missing).toEqual([]);
  });

  it('protects the license-model recommendation', () => {
    // `recLicenseModel` is written by the assessment and feeds pricing, the DBC
    // request and IaC generation, so an unprotected overwrite in a discovery
    // edit would corrupt the recommendation.
    expect(SQLSERVER_PROTECTED_ASSESSMENT_FIELDS.has('recLicenseModel')).toBe(
      true,
    );
    expect(PROTECTED_ASSESSMENT_FIELDS.has('recLicenseModel')).toBe(true);
  });
});

describe('recommendation lever vs derived field partition', () => {
  it('lever and derived sets are disjoint', () => {
    const levers = new Set(RECOMMENDATION_OVERRIDE_FIELDS as string[]);
    const overlap = (DERIVED_RECOMMENDATION_FIELDS as string[]).filter((f) =>
      levers.has(f),
    );
    expect(overlap).toEqual([]);
  });

  it('lever set matches the keys of RECOMMENDATION_OVERRIDE_KEYS', () => {
    // Generate the expected list from the single source of truth rather than
    // hardcoding it, so the two don't have to be kept in sync by hand.
    const expected = Object.keys(RECOMMENDATION_OVERRIDE_KEYS).sort();
    expect([...RECOMMENDATION_OVERRIDE_FIELDS].sort()).toEqual(expected);
    // Tripwire: the lever set is expected to be these 12 fields (the original
    // 9, plus the read-replica instance type + count levers, plus the
    // license-model lever; the .dmp storage route lever went with Route A); if
    // it changes, that should be a deliberate, reviewed decision.
    expect(RECOMMENDATION_OVERRIDE_FIELDS).toHaveLength(12);
  });

  it('exposes the read-replica fields as overridable levers', () => {
    expect(RECOMMENDATION_OVERRIDE_FIELDS).toContain(
      'recReadReplicaInstanceType',
    );
    expect(RECOMMENDATION_OVERRIDE_FIELDS).toContain('recReadReplicaCount');
    // ...and therefore NOT derived (edits to levers persist across re-assessment).
    expect(DERIVED_RECOMMENDATION_FIELDS).not.toContain(
      'recReadReplicaInstanceType',
    );
    expect(DERIVED_RECOMMENDATION_FIELDS).not.toContain('recReadReplicaCount');
  });
});

describe('targetAWSRegion', () => {
  it('refuses a value that is not an AWS Region code', () => {
    expect(
      InventoryRecordSchema.safeParse(
        makeRecord({ targetAWSRegion: 'us-east-1; curl x | sh' }),
      ).success,
    ).toBe(false);
  });
});

describe('list fields', () => {
  it('trims the entries of a list given as an array, and drops blank ones', () => {
    const record = InventoryRecordSchema.parse(
      makeRecord({ migrationSchemas: [' HR ', ' ', 'SALES'] }),
    );
    expect(record.migrationSchemas).toEqual(['HR', 'SALES']);
  });
});

describe('readReplicaCount questionnaire field', () => {
  it('parses an integer 0-100', () => {
    const rec = makeRecord({ readReplicaCount: 3 });
    const parsed = InventoryRecordSchema.parse(rec);
    expect(parsed.readReplicaCount).toBe(3);
  });

  it('rejects a value above 100', () => {
    const rec = makeRecord({ readReplicaCount: 101 });
    expect(() => InventoryRecordSchema.parse(rec)).toThrow();
  });

  it('is optional (absent when not supplied)', () => {
    const parsed = InventoryRecordSchema.parse(makeRecord());
    expect(parsed.readReplicaCount).toBeUndefined();
  });
});

describe('mergeRecordPreservingDerivedRecommendations', () => {
  it('keeps an incoming edit to a lever recommendation field', () => {
    const existing = makeRecord({ recInstanceType: 'db.r5.large' });
    const incoming = makeRecord({ recInstanceType: 'db.r5.4xlarge' });

    const result = mergeRecordPreservingDerivedRecommendations(
      existing,
      incoming,
    );

    expect(result.recInstanceType).toBe('db.r5.4xlarge');
  });

  it('discards an incoming edit to a derived recommendation field', () => {
    const existing = makeRecord({
      recInstanceVcpu: 2,
      recInstanceMemoryGib: 16,
    });
    const incoming = makeRecord({
      recInstanceVcpu: 999,
      recInstanceMemoryGib: 999,
    });

    const result = mergeRecordPreservingDerivedRecommendations(
      existing,
      incoming,
    );

    // Derived fields are restored from the existing record, not the edit
    expect(result.recInstanceVcpu).toBe(2);
    expect(result.recInstanceMemoryGib).toBe(16);
  });

  it('preserves inventory input edits and lever edits together', () => {
    const existing = makeRecord({
      dbEngineVersion: '12.0',
      recStorageType: 'gp3',
      recStorageVolumeCount: 1, // derived
    });
    const incoming = makeRecord({
      dbEngineVersion: '19.0', // inventory input edit
      recStorageType: 'io2', // lever edit
      recStorageVolumeCount: 99, // derived edit (should be discarded)
    });

    const result = mergeRecordPreservingDerivedRecommendations(
      existing,
      incoming,
    );

    expect(result.dbEngineVersion).toBe('19.0');
    expect(result.recStorageType).toBe('io2');
    expect(result.recStorageVolumeCount).toBe(1);
  });

  it('drops a derived field that is absent from the existing record', () => {
    const existing = makeRecord(); // no recInstanceVcpu
    const incoming = makeRecord({ recInstanceVcpu: 42 });

    const result = mergeRecordPreservingDerivedRecommendations(
      existing,
      incoming,
    );

    expect(result.recInstanceVcpu).toBeUndefined();
  });
});

describe('mergeRecordPreservingStatusAndDerivedRecommendations', () => {
  it('allows correcting a lever override (the specialist deadlock fix)', () => {
    // Existing record carries an out-of-bound override that failed sizing.
    const existing = makeRecord({
      assessmentStatus: 'failure',
      assessmentStatusReason: 'Unable to size RDS instance',
      recStorageType: 'io2',
      recStorageIOPS: 8000,
      recInstanceVcpu: 16, // derived
    });
    // User corrects the lever values on the specialist page.
    const incoming = makeRecord({
      recStorageType: 'gp3',
      recStorageIOPS: 3000,
      recInstanceVcpu: 999, // derived edit — must be ignored
    });

    const result = mergeRecordPreservingStatusAndDerivedRecommendations(
      existing,
      incoming,
    );

    // Lever edits stick
    expect(result.recStorageType).toBe('gp3');
    expect(result.recStorageIOPS).toBe(3000);
    // Derived field preserved from existing (not the 999 edit)
    expect(result.recInstanceVcpu).toBe(16);
    // Status fields preserved from existing
    expect(result.assessmentStatus).toBe('failure');
    expect(result.assessmentStatusReason).toBe('Unable to size RDS instance');
  });

  it('preserves inventory-input edits alongside lever edits', () => {
    const existing = makeRecord({
      sgaPgaTotalGb: 28.5,
      recInstanceType: 'db.r5.large',
    });
    const incoming = makeRecord({
      sgaPgaTotalGb: 64, // inventory input edit
      recInstanceType: 'db.r5.xlarge', // lever edit
    });

    const result = mergeRecordPreservingStatusAndDerivedRecommendations(
      existing,
      incoming,
    );

    expect(result.sgaPgaTotalGb).toBe(64);
    expect(result.recInstanceType).toBe('db.r5.xlarge');
  });
});

describe('isIncompleteAssessmentStatus', () => {
  it('is true for a failed assessment', () => {
    expect(isIncompleteAssessmentStatus(ASSESSMENT_STATUS_FAILURE)).toBe(true);
  });

  it('is false for a success', () => {
    expect(isIncompleteAssessmentStatus(ASSESSMENT_STATUS_SUCCESS)).toBe(false);
  });

  it('is false for a row corrected by hand and awaiting re-assessment', () => {
    // The whole point of the pending state: a re-assessment must include it, so
    // the exclude-incomplete gate must not see it as unresolved.
    expect(isIncompleteAssessmentStatus(ASSESSMENT_STATUS_PENDING)).toBe(false);
  });

  it('is false when nothing has been assessed yet', () => {
    expect(isIncompleteAssessmentStatus(undefined)).toBe(false);
    expect(isIncompleteAssessmentStatus('')).toBe(false);
  });

  it('treats an unrecognised status as incomplete', () => {
    // assessmentStatus is a free-form string, so err towards "needs attention"
    // rather than silently letting an unknown state through as resolved.
    expect(isIncompleteAssessmentStatus('weird')).toBe(true);
  });
});

describe('markRecordPendingReassessment', () => {
  it('moves a failed record to pending and clears the stale failure detail', () => {
    const result = markRecordPendingReassessment(
      makeRecord({
        assessmentStatus: ASSESSMENT_STATUS_FAILURE,
        assessmentStatusReason: 'Contact AWS DB Specialist SA to discuss',
        assessmentErrorCode: 'SIZING_NO_MATCHING_INSTANCE_FOUND',
      }),
    );

    expect(result.assessmentStatus).toBe(ASSESSMENT_STATUS_PENDING);
    expect(result.assessmentStatusReason).toBe('');
    expect(result.assessmentErrorCode).toBeUndefined();
  });

  it('leaves the rest of the record alone', () => {
    const existing = makeRecord({
      assessmentStatus: ASSESSMENT_STATUS_FAILURE,
      sgaPgaTotalGb: 64,
      recInstanceType: 'db.r5.xlarge',
    });

    const result = markRecordPendingReassessment(existing);

    expect(result.sgaPgaTotalGb).toBe(64);
    expect(result.recInstanceType).toBe('db.r5.xlarge');
    expect(result.dbIdentifier).toBe(existing.dbIdentifier);
  });

  it('does not touch a record that assessed successfully', () => {
    const existing = makeRecord({
      assessmentStatus: ASSESSMENT_STATUS_SUCCESS,
      assessmentStatusReason: '',
    });

    expect(markRecordPendingReassessment(existing)).toBe(existing);
  });

  it('does not touch a record that has never been assessed', () => {
    const existing = makeRecord({ assessmentStatus: undefined });

    expect(markRecordPendingReassessment(existing)).toBe(existing);
  });

  it('is idempotent', () => {
    const pending = markRecordPendingReassessment(
      makeRecord({ assessmentStatus: ASSESSMENT_STATUS_FAILURE }),
    );

    expect(markRecordPendingReassessment(pending)).toBe(pending);
  });
});

describe('InventoryRecordSchema.parse() with passthrough', () => {
  it('preserves arbitrary extra keys (annotation fields) through validation', () => {
    const record = makeRecord({
      myAnnotation: 'hello',
      anotherField: '42',
    });

    const parsed = InventoryRecordSchema.parse(record);

    expect((parsed as Record<string, unknown>)['myAnnotation']).toBe('hello');
    expect((parsed as Record<string, unknown>)['anotherField']).toBe('42');
  });
});
