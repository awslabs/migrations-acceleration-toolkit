/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { isSavingsPlanEligible, isUnusedCapacityPrice } from './rds-client';

/**
 * A Database Savings Plan discounts the **instance (compute) price only** and
 * applies only to **unbundled** prices. It must therefore be skipped for
 * bundled license-included instances (license fused into the instance hour,
 * no separable compute price to discount), but applied to unbundled
 * license-included, BYOL/BYOM, and no-license-required prices.
 */
describe('isSavingsPlanEligible', () => {
  it('is NOT eligible for a bundled license-included instance', () => {
    // Bundled: License included with unbundledLicensing false/undefined.
    expect(isSavingsPlanEligible('License included', false)).toBe(false);
    expect(isSavingsPlanEligible('License included', undefined)).toBe(false);
  });

  it('IS eligible for an unbundled license-included instance', () => {
    // Newer-gen SQL Server LI: compute-only hour, license billed separately.
    expect(isSavingsPlanEligible('License included', true)).toBe(true);
  });

  it('IS eligible for BYOM (SQL Server) prices', () => {
    // BYOM hourly rate is compute-only regardless of the unbundled flag.
    expect(isSavingsPlanEligible('Bring your own media', true)).toBe(true);
    expect(isSavingsPlanEligible('Bring your own media', false)).toBe(true);
  });

  it('IS eligible for BYOL (Oracle) prices', () => {
    expect(isSavingsPlanEligible('Bring your own license', false)).toBe(true);
    expect(isSavingsPlanEligible('Bring your own license', undefined)).toBe(
      true,
    );
  });

  it('IS eligible for no-license-required engines (MySQL, PostgreSQL)', () => {
    expect(isSavingsPlanEligible('No license required', false)).toBe(true);
  });
});

/**
 * `UnusedBox:*` is the unused-reserved-capacity rate, never the rate for a
 * running instance — and crucially it omits the `unbundledLicensing`
 * attribute, so selecting it reads an unbundled instance as bundled and strips
 * both the separately billed license and the Savings Plan scenario.
 */
describe('isUnusedCapacityPrice', () => {
  it('flags an UnusedBox usagetype', () => {
    expect(isUnusedCapacityPrice({ usagetype: 'UnusedBox:db.r7i.2xl' })).toBe(
      true,
    );
  });

  it('flags a REGION-PREFIXED UnusedBox usagetype', () => {
    // Only us-east-1 publishes the bare kind; every other region prefixes it,
    // so a `startsWith('UnusedBox')` check silently does nothing outside
    // us-east-1 — including ap-southeast-2, which is what CI deploys to.
    for (const usagetype of [
      'APS2-UnusedBox:db.r7i.2xl',
      'EU-UnusedBox:db.r7i.2xl',
      'USW2-UnusedBox:db.r7i.2xl',
      'EUC1-UnusedBox:db.r7i.2xl',
    ]) {
      expect(isUnusedCapacityPrice({ usagetype })).toBe(true);
    }
  });

  it('does not flag the running-instance usagetypes, prefixed or not', () => {
    for (const usagetype of [
      'InstanceUsage:db.r7i.2xl',
      'InstanceUsageIOOptimized:db.r7i.2xl',
      'Multi-AZUsage:db.r7i.2xl',
      'MirrorUsage:db.r7i.2xl',
      'Multi-AZClusterUsage:db.r7i.2xl',
      'APS2-InstanceUsage:db.r7i.2xl',
      'APS2-InstanceUsageIOOptimized:db.r7i.2xl',
      'APS2-Multi-AZUsage:db.r7i.2xl',
      'APS2-MirrorUsage:db.r7i.2xl',
      'APS2-Multi-AZClusterUsage:db.r7i.2xl',
    ]) {
      expect(isUnusedCapacityPrice({ usagetype })).toBe(false);
    }
  });

  it('treats a missing usagetype as a running-instance row', () => {
    // Older offer files / fixtures may not carry the attribute; the row is
    // still the only thing available, so it must not be demoted.
    expect(isUnusedCapacityPrice({})).toBe(false);
  });
});
