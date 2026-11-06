/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the Oracle edition-downgrade decision.
 *
 * The file had no tests, which is how `validateInstanceSize` came to return
 * `true` for an instance that exceeds Standard Edition 2's limits whenever the
 * questionnaire asked to stay on Enterprise. That made the
 * `!isRecommendInstanceValid` branch — and its "Staying on enterprise
 * edition..." trail line — unreachable, so the function fell through to
 * `return 'standard-edition'` and recommended SE2 for a workload SE2 cannot
 * run, on exactly the records that had asked for Enterprise.
 */
import { describe, expect, it } from 'vitest';

import type { RdsInstanceSpec } from '../types';
import {
  downgradeEdition,
  exceedsStandardEditionLimits,
  STANDARD_EDITION_MAX_MEMORY_GIB,
  STANDARD_EDITION_MAX_VCPU,
} from './downgrade-decision.js';

function instance(vCPU: number, memoryGiB: number): RdsInstanceSpec {
  return {
    instanceType: `db.r5.${vCPU}x`,
    vCPU,
    memoryGiB,
    storageOptions: [],
  } as unknown as RdsInstanceSpec;
}

function decide(
  overrides: Partial<Parameters<typeof downgradeEdition>[0]> = {},
) {
  const trail: string[] = [];
  const edition = downgradeEdition(
    {
      isLicenseIncluded: true,
      isEnterpriseEdition: true,
      recommendedInstance: instance(4, 32),
      oracleDatabaseFeatures: [],
      isReadReplicaRequired: false,
      ...overrides,
    },
    trail,
  );
  return { edition, trail: trail.join('\n') };
}

describe('exceedsStandardEditionLimits', () => {
  it('is the 16 vCPU / 128 GiB ceiling, inclusive', () => {
    expect(
      exceedsStandardEditionLimits(
        instance(STANDARD_EDITION_MAX_VCPU, STANDARD_EDITION_MAX_MEMORY_GIB),
      ),
    ).toBe(false);
    expect(
      exceedsStandardEditionLimits(instance(STANDARD_EDITION_MAX_VCPU + 1, 32)),
    ).toBe(true);
    expect(
      exceedsStandardEditionLimits(
        instance(4, STANDARD_EDITION_MAX_MEMORY_GIB + 1),
      ),
    ).toBe(true);
  });
});

describe('downgradeEdition', () => {
  it('downgrades an eligible Enterprise source to SE2', () => {
    const { edition } = decide();
    expect(edition).toBe('standard-edition');
  });

  it('stays on Enterprise when the license is BYOL', () => {
    // License Included is the downgrade's whole purpose: SE2 is the edition
    // Oracle offers it on.
    const { edition, trail } = decide({ isLicenseIncluded: false });
    expect(edition).toBe('enterprise-edition');
    expect(trail).toContain('license is BYOL');
  });

  it('throws for an oversized instance when Enterprise was not requested', () => {
    // The actionable outcome: the workload needs a specialist rather than a
    // silently wrong edition.
    expect(() => decide({ recommendedInstance: instance(32, 256) })).toThrow(
      /exceeded standard edition limit/,
    );
  });

  it('recommends Enterprise for an oversized instance when asked to stay on Enterprise', () => {
    // The regression: this used to return 'standard-edition'. SE2 cannot run a
    // 32 vCPU / 256 GiB instance, and the questionnaire had asked to stay on
    // Enterprise, so both inputs pointed the same way and the answer was still
    // SE2.
    const { edition, trail } = decide({
      recommendedInstance: instance(32, 256),
      stayOnEnterpriseEdition: true,
    });
    expect(edition).toBe('enterprise-edition');
    expect(trail).toContain(
      'Recommended instance size exceeds standard edition limits',
    );
    expect(trail).toContain('Staying on enterprise edition');
  });

  it('still downgrades a within-limits instance when Enterprise is merely preferred', () => {
    // `stayOnEnterpriseEdition` suppresses the *errors* the downgrade would
    // otherwise raise; it is not a veto on the downgrade itself, so a workload
    // SE2 can run is still recommended SE2 with License Included.
    const { edition } = decide({
      recommendedInstance: instance(16, 128),
      stayOnEnterpriseEdition: true,
    });
    expect(edition).toBe('standard-edition');
  });

  it('skips the downgrade workflow for a non-Enterprise source', () => {
    const { edition, trail } = decide({ isEnterpriseEdition: false });
    expect(edition).toBe('standard-edition');
    expect(trail).toContain('not enterprise edition');
  });
});
