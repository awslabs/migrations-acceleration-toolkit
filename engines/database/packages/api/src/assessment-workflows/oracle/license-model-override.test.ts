/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for `resolveOracleLicenseModel` — the clamp applied when a manual
 * `recTargetPlatform` / `recLicenseModel` override bypasses
 * `decideOracleTarget`, and with it Oracle's own licensing rules:
 *
 * - BYOM does not exist for Oracle (SQL Server License Mobility only);
 * - RDS Custom for Oracle is BYOL-only;
 * - License Included is Standard Edition 2 only.
 *
 * Without the clamp, each of these reaches the pricing layer as a `licenseType`
 * whose SKU is not published — the lookup finds nothing and sizing fails or the
 * cost is wrong.
 */
import { describe, expect, it } from 'vitest';

import {
  reconcileOracleEditionLicense,
  resolveOracleLicenseModel,
} from './target-selection.js';

type Input = Parameters<typeof resolveOracleLicenseModel>[0];

function resolve(overrides: Partial<Input> = {}) {
  const trail: string[] = [];
  const licenseModel = resolveOracleLicenseModel(
    {
      platform: 'rds',
      preferLicenseIncluded: false,
      ...overrides,
    },
    trail,
  );
  return { licenseModel, trail: trail.join('\n') };
}

describe('resolveOracleLicenseModel', () => {
  describe('explicit override', () => {
    it('rejects BYOM, which Oracle does not offer', () => {
      const { licenseModel, trail } = resolve({ requested: 'byom' });
      expect(licenseModel).toBe('byol');
      expect(trail).toContain('BYOM, which Oracle does not offer');
    });

    it('rejects License Included on RDS Custom (BYOL-only)', () => {
      const { licenseModel, trail } = resolve({
        platform: 'rds-custom',
        requested: 'li',
      });
      expect(licenseModel).toBe('byol');
      expect(trail).toContain('not offered by RDS Custom for Oracle');
    });

    it('rejects License Included above the 16-vCPU ceiling', () => {
      // Only reachable on the override path: `decideOracleTarget` raises an
      // actionable specialist error for this, but a platform override bypasses
      // that decision, and nothing else checked the ceiling.
      const { licenseModel, trail } = resolve({
        requested: 'li',
        requiredVCpu: 24,
      });
      expect(licenseModel).toBe('byol');
      expect(trail).toContain('not offered for Oracle above 16 vCPU');
    });

    it('accepts License Included on regular RDS within the ceiling', () => {
      expect(resolve({ requested: 'li' }).licenseModel).toBe('li');
      expect(resolve({ requested: 'li', requiredVCpu: 16 }).licenseModel).toBe(
        'li',
      );
    });

    it('does not key on the source edition', () => {
      // License Included is an SE2 offering, but an Enterprise Edition *source*
      // can still be recommended it — that is the input `downgradeEdition` uses
      // to move the target edition to SE2. Clamping here on the source edition
      // disabled the EE -> SE2 downgrade entirely; the edition/license pair is
      // reconciled after the downgrade instead.
      expect(resolve({ requested: 'li' }).licenseModel).toBe('li');
    });

    it('accepts BYOL on every platform', () => {
      for (const platform of ['rds', 'rds-custom', 'ec2'] as const) {
        expect(resolve({ platform, requested: 'byol' }).licenseModel).toBe(
          'byol',
        );
      }
    });
  });

  describe('no override — questionnaire preference', () => {
    it('uses License Included when preferred and available', () => {
      expect(resolve({ preferLicenseIncluded: true }).licenseModel).toBe('li');
    });

    it('uses BYOL when License Included is preferred but unavailable', () => {
      // Regression: the override path previously honoured the preference
      // unconditionally, so overriding the platform to rds-custom with
      // "prefer License Included" priced RDS Custom as LI — a combination
      // Oracle has no SKU for.
      const custom = resolve({
        platform: 'rds-custom',
        preferLicenseIncluded: true,
      });
      expect(custom.licenseModel).toBe('byol');
      expect(custom.trail).toContain('not offered by RDS Custom for Oracle');

      // Same for the preference running past the vCPU ceiling.
      const oversized = resolve({
        preferLicenseIncluded: true,
        requiredVCpu: 32,
      });
      expect(oversized.licenseModel).toBe('byol');
      expect(oversized.trail).toContain('not offered for Oracle above 16 vCPU');
    });

    it('uses BYOL when License Included is not preferred', () => {
      expect(resolve().licenseModel).toBe('byol');
    });
  });
});

describe('reconcileOracleEditionLicense', () => {
  it('records BYOL when the recommendation stayed on Enterprise Edition', () => {
    const trail: string[] = [];
    expect(
      reconcileOracleEditionLicense('enterprise-edition', 'li', trail),
    ).toBe('byol');
    expect(trail.join('\n')).toContain('does not offer with License Included');
  });

  it('keeps License Included once the edition has been downgraded to SE2', () => {
    const trail: string[] = [];
    expect(reconcileOracleEditionLicense('standard-edition', 'li', trail)).toBe(
      'li',
    );
    expect(trail).toEqual([]);
  });

  it('leaves BYOL alone on either edition', () => {
    for (const edition of ['enterprise-edition', 'standard-edition'] as const) {
      expect(reconcileOracleEditionLicense(edition, 'byol', [])).toBe('byol');
    }
  });
});
