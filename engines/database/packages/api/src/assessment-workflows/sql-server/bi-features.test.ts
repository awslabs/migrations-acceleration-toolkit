/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The BI-feature gate, which the new SSRS/SSAS questionnaire answers feed.
 *
 * `biFeatures` was hard-coded empty before those answers existed, so this gate
 * could never fire — answering them Yes makes an `UNSUPPORTED_BI_FEATURES`
 * specialist referral reachable for the first time. That is the intended
 * outcome (Amazon RDS genuinely does not serve these combinations), but it
 * turns a previously-successful record into a failure on re-assessment, so each
 * combination is pinned here rather than left to be discovered.
 */
import { describe, expect, it } from 'vitest';

import { decideTarget } from './target-selection.js';
import { SqlServerAssessmentError } from './error.js';
import { buildSqlServerBiFeatures } from '../../procedures/assessment.js';
import type { SqlServerUtilisationMetrics } from '../types';

const metrics: SqlServerUtilisationMetrics = {
  vCPUCount: 4,
  totalMemory: 16,
  metrics: {
    cpu: { p95: 0.5 },
    memory: { utilisationPercentage: 0.5 },
    iops: { max: 1000, min: 100 },
    maxThroughput: 100,
    totalStorage: 200,
  },
};

function decide(overrides: Record<string, unknown> = {}) {
  const trail: string[] = [];
  const result = decideTarget(
    {
      needsOsLevelOrSysAccess: false,
      version: 15,
      featureUsage: [],
      utilisationMetrics: metrics,
      softwareAssuranceAvailable: false,
      biFeaturesInUse: [],
      ...overrides,
    } as never,
    trail,
  );
  return { result, trail: trail.join('\n') };
}

describe('buildSqlServerBiFeatures', () => {
  it('maps only the combinations the inventory can settle on its own', () => {
    expect(
      buildSqlServerBiFeatures({
        requiresSSAS: true,
        requireMultiAZ: true,
      } as never),
    ).toEqual(['SSAS on Multi-AZ']);

    expect(
      buildSqlServerBiFeatures({
        requiresSSRS: true,
        isReadReplicaRequired: true,
      } as never),
    ).toEqual(['SSRS with read replica']);
  });

  it('emits nothing for a BI requirement RDS can serve', () => {
    // SSAS or SSRS on their own are supported — they only rule the record out
    // of BYOM (a license-model decision), not out of RDS.
    expect(buildSqlServerBiFeatures({ requiresSSAS: true } as never)).toEqual(
      [],
    );
    expect(buildSqlServerBiFeatures({ requiresSSRS: true } as never)).toEqual(
      [],
    );
    expect(buildSqlServerBiFeatures({} as never)).toEqual([]);
  });
});

describe('decideTarget — BI feature gate', () => {
  it('recommends RDS when no unsupported BI combination is present', () => {
    expect(decide().result).toEqual({ target: 'rds', licenseModel: 'li' });
  });

  it.each([['SSAS on Multi-AZ'], ['SSRS with read replica']])(
    'routes %s to a specialist',
    (feature) => {
      try {
        decide({ biFeaturesInUse: [feature] });
        throw new Error('expected the assessment to fail');
      } catch (e) {
        expect(e).toBeInstanceOf(SqlServerAssessmentError);
        const err = e as SqlServerAssessmentError;
        expect(err.code).toBe('TARGET_SELECTION_UNSUPPORTED_BI_FEATURES');
        // The reason a reviewer sees must name the combination, not just say
        // "unsupported BI features".
        expect(err.message).toContain(feature);
      }
    },
  );

  it('derives the version-dependent SSAS incompatibility from the recommended version', () => {
    // 'SSAS on SQL 2022' cannot be mapped from the inventory alone — only this
    // step knows the recommended major version.
    expect(() => decide({ requiresSSAS: true, version: 16 })).toThrowError(
      /SSAS on SQL 2022/,
    );
    // ...and 2019 is unaffected.
    expect(decide({ requiresSSAS: true, version: 15 }).result).toEqual({
      target: 'rds',
      licenseModel: 'li',
    });
  });
});
