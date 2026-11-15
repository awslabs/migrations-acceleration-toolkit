/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { isSavingsPlanEligible } from './rds-client';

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
