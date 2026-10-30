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

import { resolveOracleLicenseModel } from './target-selection.js';

type Input = Parameters<typeof resolveOracleLicenseModel>[0];

function resolve(overrides: Partial<Input> = {}) {
  const trail: string[] = [];
  const licenseModel = resolveOracleLicenseModel(
    {
      platform: 'rds',
      preferLicenseIncluded: false,
      isEnterpriseEdition: false,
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

    it('rejects License Included for an Enterprise Edition source', () => {
      const { licenseModel, trail } = resolve({
        requested: 'li',
        isEnterpriseEdition: true,
      });
      expect(licenseModel).toBe('byol');
      expect(trail).toContain('Standard Edition 2 only');
    });

    it('accepts License Included for SE2 on regular RDS', () => {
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
      expect(custom.trail).toContain('not offered for this platform/edition');

      expect(
        resolve({ preferLicenseIncluded: true, isEnterpriseEdition: true })
          .licenseModel,
      ).toBe('byol');
    });

    it('uses BYOL when License Included is not preferred', () => {
      expect(resolve().licenseModel).toBe('byol');
    });
  });
});
