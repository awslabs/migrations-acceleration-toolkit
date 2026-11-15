/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 2 — Single-AZ vs Multi-AZ (SQL Server).
 *
 * Compares the Multi-AZ row against the Single-AZ happy row (same instance
 * family) and asserts the Multi-AZ pricing rules:
 *   - compute hourly rate is doubled (2 instances);
 *   - Windows OS license scales with the doubled vCPU;
 *   - the SQL Server license is billed ONCE (not doubled) — still the 4-core floor;
 *   - storage uses Multi-AZ rates;
 *   - on-demand yearly = 2×compute×8760 + Multi-AZ storage + (Windows×2 + SQL) license.
 */

import { test, expect } from '../fixtures';
import { runToAssessment } from '../helpers/flows';
import { fixtures, workflows } from '../helpers/paths';
import { assertClose } from '../helpers/money';
import { expectedOnDemandYearly, type CommonCostInputs } from '../helpers/cost';

test('SQL Server Multi-AZ: compute & Windows doubled, SQL license once', async ({
  migrations,
  discovery,
  reviewInventory,
  assessment,
  reviewAssessment,
  tracker,
}) => {
  const { migrationId, outcome } = await runToAssessment({
    migrations,
    discovery,
    reviewInventory,
    assessment,
    tracker,
    workflowName: workflows.sqlServer,
    migrationName: `e2e-multiaz-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ['SQL-HAPPY-01', 'SQL-MULTIAZ-01'],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  const single = await reviewAssessment.readTrail('SQL-HAPPY-01');
  const multi = await reviewAssessment.readTrail('SQL-MULTIAZ-01');

  // Trails must both carry the unbundled license and, for the multi row, the
  // Multi-AZ flag.
  expect(single.license).toBeTruthy();
  expect(multi.license).toBeTruthy();
  expect(single.multiAZ).toBe(false);
  expect(multi.multiAZ).toBe(true);
  expect(
    await reviewAssessment.cellText('SQL-MULTIAZ-01', 'recRequireMultiAZ'),
  ).toMatch(/true/i);

  // Same recommended family → compute rate doubled.
  expect(multi.onDemandHourlyUSD).toBeCloseTo(single.onDemandHourlyUSD! * 2, 5);

  // Windows OS billed on doubled vCPU; SQL Server billed once (unchanged).
  expect(multi.license!.windowsBillableVCpu).toBe(
    single.license!.windowsBillableVCpu * 2,
  );
  expect(multi.license!.sqlServerBillableVCpu).toBe(
    single.license!.sqlServerBillableVCpu,
  );
  expect(multi.license!.sqlServerHourlyUSD).toBeCloseTo(
    single.license!.sqlServerHourlyUSD,
    5,
  );

  // On-demand yearly recomputes from the Multi-AZ trail inputs.
  const common: CommonCostInputs = {
    storageYearlyUSD: multi.storageYearlyUSD!,
    licenseYearlyUSD: multi.license!.licenseYearlyUSD,
  };
  assertClose(
    await reviewAssessment.costValue('SQL-MULTIAZ-01', 'recPricingYearlyUSD'),
    expectedOnDemandYearly(multi.onDemandHourlyUSD!, common),
    { absTol: 0.05 },
    'Multi-AZ on-demand yearly',
  );

  // Multi-AZ storage rate is higher than Single-AZ for the same volume shape.
  expect(multi.storageYearlyUSD!).toBeGreaterThan(single.storageYearlyUSD!);
});
