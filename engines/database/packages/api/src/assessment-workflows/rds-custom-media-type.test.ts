/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { rdsCustomMediaType } from './rds-client';

/**
 * `rdsCustomMediaType` decides which RDS Custom price SKU (by `engineMediaType`)
 * applies. RDS Custom SKUs (`deploymentModel: "Custom"`) carry
 * `licenseModel: "NA"`, so they cannot be selected by license model and must be
 * matched by media type instead:
 *   - License Included -> 'AWS-provided' (SQL Server + OS license bundled in)
 *   - BYOM / BYOL       -> 'Customer-provided' (compute + Custom automation only)
 * A regular (non-custom) engine returns undefined so the regular licenseModel
 * filter is used and Custom SKUs are excluded.
 */
describe('rdsCustomMediaType', () => {
  it('returns undefined for a regular (non-custom) engine regardless of license', () => {
    expect(rdsCustomMediaType(false, 'rds-li')).toBeUndefined();
    expect(rdsCustomMediaType(false, 'rds-byom')).toBeUndefined();
    expect(rdsCustomMediaType(false, 'rds-byol')).toBeUndefined();
  });

  it('maps a License-Included custom engine to AWS-provided media', () => {
    expect(rdsCustomMediaType(true, 'rds-li')).toBe('AWS-provided');
  });

  it('maps a BYOM custom engine to Customer-provided media', () => {
    expect(rdsCustomMediaType(true, 'rds-byom')).toBe('Customer-provided');
  });

  it('maps a BYOL custom engine (Oracle) to Customer-provided media', () => {
    expect(rdsCustomMediaType(true, 'rds-byol')).toBe('Customer-provided');
  });
});
