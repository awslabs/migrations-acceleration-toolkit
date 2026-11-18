/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for buildSqlServerFeatureUsage — the translation of inventory
 * boolean feature columns and the enterprise-features CSV column into the
 * flat `featureUsage` list consumed by the assessment workflow.
 *
 * Enterprise-only boolean columns (Resource Governor) must surface in
 * featureUsage so the edition-downgrade check blocks a downgrade to standard
 * edition. The Always On AG column also surfaces, but under a name the edition
 * decision disregards — RDS provides Multi-AZ on standard and web edition too.
 */
import { describe, expect, it, vi } from 'vitest';

import { sqlServerConfig } from '../assessment-workflows/sql-server/config.js';

import type { ISqlServerInventoryRecord } from '../schema/sqlserver-inventory.js';

// assessment.ts transitively imports the RDS client (AWS SDK); stub it so the
// pure feature-usage helper can be exercised without those dependencies.
vi.mock('../assessment-workflows/rds-client', () => ({
  filterInstanceTypes: vi.fn(),
  selectBestInstance: vi.fn(),
  getInstanceSpec: vi.fn(),
}));

import { buildSqlServerFeatureUsage } from './assessment.js';

function record(
  overrides: Partial<ISqlServerInventoryRecord>,
): ISqlServerInventoryRecord {
  return overrides as unknown as ISqlServerInventoryRecord;
}

describe('buildSqlServerFeatureUsage', () => {
  it('returns an empty list when no features are flagged', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(record({}));
    expect(featureUsage).toEqual([]);
  });

  it('maps Resource Governor boolean column into featureUsage', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ resourceGovernor: true }),
    );
    expect(featureUsage).toContain('Resource Governor');
  });

  // Mapped for trail visibility only — the name resolves to
  // rdsManagedResiliencyFeatures, which the edition decision disregards.
  it('maps the Always On AG boolean column into featureUsage', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ alwaysOnAgEnabled: true }),
    );
    expect(featureUsage).toContain('Always On Availability Groups');
  });

  // TRUSTWORTHY is a SQL Server database property with no Oracle equivalent, so
  // the Oracle inventory carries no field for it — this is the one place it is
  // read from.
  it('maps the TRUSTWORTHY boolean column into featureUsage', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ trustWorthyOn: true }),
    );
    expect(featureUsage).toContain('TRUSTWORTHY database property');
  });

  it('omits the TRUSTWORTHY property when the column is not set', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ trustWorthyOn: false }),
    );
    expect(featureUsage).not.toContain('TRUSTWORTHY database property');
  });

  it('does not map Always On AG to an enterprise-only feature name', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ alwaysOnAgEnabled: true }),
    );
    expect(
      featureUsage.some((f) =>
        (sqlServerConfig.enterpriseLevelFeatures as readonly string[]).includes(
          f,
        ),
      ),
    ).toBe(false);
  });

  it('maps RDS-unsupported boolean columns into featureUsage', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({ filestream: true, polyBase: true }),
    );
    expect(featureUsage).toEqual(
      expect.arrayContaining(['FILESTREAM', 'Polybase']),
    );
  });

  it('merges the enterprise-features CSV column with boolean flags without duplicates', () => {
    const { featureUsage, enterpriseFeatures } = buildSqlServerFeatureUsage(
      record({
        enterpriseLevelFeatureUsed: ['Resource Governor'],
        resourceGovernor: true,
      }),
    );
    expect(enterpriseFeatures).toEqual(['Resource Governor']);
    expect(featureUsage.filter((f) => f === 'Resource Governor')).toHaveLength(
      1,
    );
  });

  it('parses a raw comma-separated CSV string (saved-revision path)', () => {
    const { featureUsage } = buildSqlServerFeatureUsage(
      record({
        enterpriseLevelFeatureUsed:
          'Resource Governor, Online index create and rebuild' as unknown as string[],
      }),
    );
    expect(featureUsage).toEqual([
      'Resource Governor',
      'Online index create and rebuild',
    ]);
  });
});
