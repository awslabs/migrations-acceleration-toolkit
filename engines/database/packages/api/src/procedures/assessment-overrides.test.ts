/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  EditSource,
  IFieldChangeEntry,
  IRevisionHistory,
  IRevisionMetadata,
} from '../schema/revision-history.js';
import {
  buildRecommendationOverrides,
  findActiveManualOverrides,
  findOverriddenManualEdits,
  scanFieldEditStates,
} from './assessment-overrides.js';
/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import type { IInventoryRecord } from '../schema/inventory.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

/** Build a single revision-history entry touching one record's fields. */
function entry(
  editSource: EditSource,
  dbIdentifier: string,
  fieldKeys: string[],
): IRevisionMetadata {
  const changes: IFieldChangeEntry[] = fieldKeys.map((fieldKey) => ({
    fieldKey,
    previousValue: undefined,
    newValue: 'x',
  }));
  return {
    revisionId: '11111111-1111-1111-1111-111111111111',
    timestamp: '2026-06-15T00:00:00.000Z',
    editSource,
    comment: 'test',
    recordChanges: [{ recordIndex: 0, dbIdentifier, changes }],
  };
}

function history(entries: IRevisionMetadata[]): IRevisionHistory {
  return { migrationId: MIGRATION_ID, entries };
}

describe('scanFieldEditStates', () => {
  it('records the last manual and non-manual index per field', () => {
    const h = history([
      entry('file_upload', 'db1', ['recInstanceType']), // idx 0
      entry('manual', 'db1', ['recInstanceType']), // idx 1
      entry('assessment', 'db1', ['recInstanceType']), // idx 2
    ]);
    const states = scanFieldEditStates(h);
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({
      dbIdentifier: 'db1',
      fieldKey: 'recInstanceType',
      lastManualIdx: 1,
      lastNonManualIdx: 2,
    });
  });

  it('tracks fields independently across records', () => {
    const h = history([
      entry('manual', 'db1', ['recEdition']),
      entry('assessment', 'db2', ['recEdition']),
    ]);
    const states = scanFieldEditStates(h);
    expect(states).toHaveLength(2);
  });
});

describe('findOverriddenManualEdits', () => {
  it('flags a manual edit later overridden by assessment', () => {
    const h = history([
      entry('manual', 'db1', ['recInstanceType']),
      entry('assessment', 'db1', ['recInstanceType']),
    ]);
    expect(findOverriddenManualEdits(h)).toEqual([
      { dbIdentifier: 'db1', fieldKey: 'recInstanceType' },
    ]);
  });

  it('does not flag a manual edit that is the latest touch', () => {
    const h = history([
      entry('assessment', 'db1', ['recInstanceType']),
      entry('manual', 'db1', ['recInstanceType']),
    ]);
    expect(findOverriddenManualEdits(h)).toEqual([]);
  });
});

describe('findActiveManualOverrides', () => {
  it('returns fields whose latest touch is manual', () => {
    const h = history([
      entry('assessment', 'db1', ['recInstanceType', 'recEdition']),
      entry('manual', 'db1', ['recInstanceType']),
    ]);
    const result = findActiveManualOverrides(h);
    expect(result.get('db1')).toEqual(new Set(['recInstanceType']));
  });

  it('excludes a manual edit subsequently overridden by assessment', () => {
    const h = history([
      entry('manual', 'db1', ['recInstanceType']),
      entry('assessment', 'db1', ['recInstanceType']),
    ]);
    const result = findActiveManualOverrides(h);
    expect(result.has('db1')).toBe(false);
  });

  it('returns an empty map for empty history (first-pass no-op)', () => {
    expect(findActiveManualOverrides(history([])).size).toBe(0);
  });

  it('keeps an override active across a re-assess that re-emits the same value', () => {
    // When re-assessment produces the same overridden value, computeFieldDiff
    // yields no diff for that field, so no `assessment` history entry is
    // recorded for it. Its last touch therefore stays `manual` and the override
    // persists into the next pass. The assessment entry only touches other
    // (recomputed) fields.
    const h = history([
      entry('manual', 'db1', ['recInstanceType']),
      entry('assessment', 'db1', ['recStorageVolumeCount']), // unrelated recompute
    ]);
    expect(findActiveManualOverrides(h).get('db1')).toEqual(
      new Set(['recInstanceType']),
    );
  });
});

describe('buildRecommendationOverrides', () => {
  const record = {
    dbIdentifier: 'db1',
    recInstanceType: 'db.r5.large',
    recTargetVersion: 19,
    recEdition: 'standard-edition',
    recStorageSizeGB: 500,
    // a non-lever rec field that must be ignored even if overridden
    recInstanceVcpu: 8,
  } as unknown as IInventoryRecord;

  it('maps overridden lever fields to typed override keys, reading values from the record', () => {
    const overrides = buildRecommendationOverrides(
      record,
      new Set(['recInstanceType', 'recTargetVersion', 'recEdition']),
    );
    expect(overrides).toEqual({
      instanceType: 'db.r5.large',
      targetVersion: 19,
      edition: 'standard-edition',
    });
  });

  it('ignores non-lever (derived) rec fields', () => {
    const overrides = buildRecommendationOverrides(
      record,
      new Set(['recInstanceVcpu']),
    );
    expect(overrides).toBeUndefined();
  });

  it('returns undefined when there are no overridden keys', () => {
    expect(buildRecommendationOverrides(record, undefined)).toBeUndefined();
    expect(buildRecommendationOverrides(record, new Set())).toBeUndefined();
  });

  it('skips lever keys whose value is absent on the record', () => {
    const sparse = { dbIdentifier: 'db1' } as unknown as IInventoryRecord;
    expect(
      buildRecommendationOverrides(sparse, new Set(['recInstanceType'])),
    ).toBeUndefined();
  });

  it('maps an overridden recLicenseModel to the licenseModel override key', () => {
    const withLicense = {
      ...record,
      recLicenseModel: 'byom',
    } as unknown as IInventoryRecord;
    const overrides = buildRecommendationOverrides(
      withLicense,
      new Set(['recLicenseModel']),
    );
    expect(overrides).toEqual({ licenseModel: 'byom' });
  });

  describe('recTargetPlatform normalization', () => {
    const platform = (value: unknown) =>
      buildRecommendationOverrides(
        { ...record, recTargetPlatform: value } as unknown as IInventoryRecord,
        new Set(['recTargetPlatform']),
      );

    it('passes a platform-only value through without a license model', () => {
      expect(platform('rds-custom')).toEqual({ targetPlatform: 'rds-custom' });
    });

    it('splits a legacy combined value into platform + license model', () => {
      expect(platform('rds-li')).toEqual({
        targetPlatform: 'rds',
        licenseModel: 'li',
      });
      expect(platform('rds-byol')).toEqual({
        targetPlatform: 'rds',
        licenseModel: 'byol',
      });
      // Legacy `rds-byom` only ever meant RDS Custom BYOM.
      expect(platform('rds-byom')).toEqual({
        targetPlatform: 'rds-custom',
        licenseModel: 'byom',
      });
    });

    it('lets an explicit recLicenseModel override win over the legacy value', () => {
      // `rds` + `byom` is the combination this feature adds: RDS BYOM for SQL
      // Server. (Legacy `rds-byom` meant RDS *Custom* BYOM, which is why the
      // normalization of that value maps to `rds-custom` — not because standard
      // RDS cannot be BYOM.) Engine-specific validity is enforced downstream:
      // Oracle narrows BYOM to BYOL in `resolveOracleLicenseModel`, and IaC
      // generation rejects an engine/platform/license triple RDS does not
      // offer. This layer is engine-agnostic by design.
      const overrides = buildRecommendationOverrides(
        {
          ...record,
          recTargetPlatform: 'rds-li',
          recLicenseModel: 'byom',
        } as unknown as IInventoryRecord,
        new Set(['recTargetPlatform', 'recLicenseModel']),
      );
      expect(overrides).toEqual({
        targetPlatform: 'rds',
        licenseModel: 'byom',
      });
    });

    it('ignores an unrecognised platform value', () => {
      expect(platform('aurora')).toBeUndefined();
    });

    it.each([
      ['a number', 3],
      ['a boolean', true],
      ['an object', { target: 'rds' }],
      ['an array', ['rds']],
    ])('ignores a non-string platform value (%s)', (_label, value) => {
      // The type check used to live in the branch's condition, so a non-string
      // value skipped normalization and fell through to the generic assignment
      // at the end of the loop — `overrides.targetPlatform` ended up holding
      // the raw value, which is exactly what the unrecognised-platform guard
      // exists to prevent. A malformed record must leave the engine to compute
      // the platform, the same outcome as never having overridden it.
      expect(platform(value)).toBeUndefined();
    });
  });

  it('maps an overridden recStorageRoute to the storageRoute override key', () => {
    const withRoute = {
      ...record,
      recStorageRoute: 'route-a-efs-bridge',
    } as unknown as IInventoryRecord;
    const overrides = buildRecommendationOverrides(
      withRoute,
      new Set(['recStorageRoute']),
    );
    expect(overrides).toBeUndefined();
  });
});
