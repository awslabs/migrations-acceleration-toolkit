/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { orderableLicenseModel, pricingLicenseModel } from './rds-client';

/**
 * `pricingLicenseModel` maps an effective license type + engine to the
 * `licenseModel` string used by the AWS Pricing dataset. The engine-specific
 * branch matters: SQL Server prices a bring-your-own license as BYOM
 * ("Bring your own media", via Software Assurance), while Oracle uses BYOL
 * ("Bring your own license"). Using Oracle's string for SQL Server finds no
 * pricing rows and previously left RDS Custom SQL Server recommendations with
 * no pricing / an invalid license model.
 */
describe('pricingLicenseModel', () => {
  it('maps rds-li to License included for every engine', () => {
    expect(pricingLicenseModel('sqlserver-se', 'rds-li')).toBe(
      'License included',
    );
    expect(pricingLicenseModel('oracle-ee', 'rds-li')).toBe('License included');
  });

  it('maps SQL Server bring-your-own to Bring your own media (BYOM)', () => {
    expect(pricingLicenseModel('sqlserver-se', 'rds-byom')).toBe(
      'Bring your own media',
    );
    expect(pricingLicenseModel('sqlserver-ee', 'rds-byom')).toBe(
      'Bring your own media',
    );
  });

  it('maps Oracle bring-your-own to Bring your own license (BYOL)', () => {
    expect(pricingLicenseModel('oracle-ee', 'rds-byol')).toBe(
      'Bring your own license',
    );
    expect(pricingLicenseModel('oracle-se2', 'rds-byol')).toBe(
      'Bring your own license',
    );
  });
});

/**
 * `orderableLicenseModel` maps the same inputs to the `LicenseModel` filter for
 * `DescribeOrderableDBInstanceOptions`. Every SQL Server engine family must
 * resolve to `license-included`: `bring-your-own-license` is rejected outright
 * with `InvalidParameterCombination: Cannot find version <v> for <engine>`, so
 * a mis-mapped engine fails the whole sizing phase rather than just returning
 * no rows. The RDS Custom engines are the trap — they are named
 * `custom-sqlserver-*`, so a `startsWith('sqlserver')` test misses them.
 */
describe('orderableLicenseModel', () => {
  it('maps rds-li to license-included for every engine family', () => {
    for (const engine of [
      'sqlserver-se',
      'oracle-ee',
      'custom-sqlserver-se',
      'custom-oracle-ee',
    ]) {
      expect(orderableLicenseModel(engine, 'rds-li')).toBe('license-included');
    }
  });

  it('maps every SQL Server family to license-included, RDS Custom included', () => {
    for (const engine of [
      'sqlserver-se',
      'sqlserver-ee',
      'custom-sqlserver-se',
      'custom-sqlserver-ee',
      'custom-sqlserver-web',
    ]) {
      expect(orderableLicenseModel(engine, 'rds-byom')).toBe(
        'license-included',
      );
    }
  });

  it('maps Oracle bring-your-own to bring-your-own-license', () => {
    expect(orderableLicenseModel('oracle-ee', 'rds-byol')).toBe(
      'bring-your-own-license',
    );
    expect(orderableLicenseModel('custom-oracle-ee', 'rds-byol')).toBe(
      'bring-your-own-license',
    );
  });
});
