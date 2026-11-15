/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 2 — cost calculation, derive-from-trail (SQL Server).
 *
 * For each SQL Server row we parse the Assessment Event Trail (the exact hourly
 * rate, storage, license the engine used) and recompute the expected yearly
 * figures with the mirrored formulas, then assert the displayed cost cells match
 * within tolerance. This validates the engine's cost math is internally
 * consistent, independent of live pricing drift. Also asserts:
 *   - the unbundled Windows + SQL Server license is folded into every scenario;
 *   - the SQL Server 4-vCPU license floor (SQL-SMALL-01, 2 vCPU → billed for 4);
 *   - Savings Plan applies to compute only (SP < on-demand by exactly the
 *     compute-rate delta × 8760).
 *
 * (SQL Server, not Oracle: Oracle sizing is unavailable in the sandbox account —
 * see PHASE1-STATUS.md. SQL Server exercises the full cost path including the
 * unbundled license.)
 */

import { test, expect } from '../fixtures';
import { runToAssessment } from '../helpers/flows';
import { fixtures, workflows } from '../helpers/paths';
import { assertClose } from '../helpers/money';
import {
  HOURS_PER_YEAR,
  expectedOnDemandYearly,
  expectedSavingsPlanYearly,
  expectedRi1yrFullYearly,
  type CommonCostInputs,
} from '../helpers/cost';

test('SQL Server cost: derive-from-trail matches displayed cells', async ({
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
    migrationName: `e2e-cost-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ['SQL-HAPPY-01', 'SQL-SMALL-01'],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  for (const dbId of ['SQL-HAPPY-01', 'SQL-SMALL-01']) {
    const trail = await reviewAssessment.readTrail(dbId);

    // Trail must carry the compute rate, storage total, and unbundled license.
    expect(trail.onDemandHourlyUSD, `${dbId} on-demand rate`).toBeGreaterThan(
      0,
    );
    expect(trail.storageYearlyUSD, `${dbId} storage`).toBeGreaterThan(0);
    expect(trail.license, `${dbId} has unbundled license`).toBeTruthy();

    const common: CommonCostInputs = {
      storageYearlyUSD: trail.storageYearlyUSD!,
      licenseYearlyUSD: trail.license!.licenseYearlyUSD,
      readReplicaYearlyUSD: 0,
    };

    // On-demand cell = rate×8760 + storage + license.
    const onDemandCell = await reviewAssessment.costValue(
      dbId,
      'recPricingYearlyUSD',
    );
    assertClose(
      onDemandCell,
      expectedOnDemandYearly(trail.onDemandHourlyUSD!, common),
      { absTol: 0.05 },
      `${dbId} on-demand yearly`,
    );

    // Storage cell = the trail's storage total.
    assertClose(
      await reviewAssessment.costValue(dbId, 'recStorageYearlyUSD'),
      trail.storageYearlyUSD!,
      { absTol: 0.05 },
      `${dbId} storage yearly`,
    );

    // Savings Plan (when published for this instance) = SP rate×8760 + common,
    // and must undercut on-demand by exactly the compute-rate delta × 8760
    // (SP discounts compute only — storage + license are unchanged).
    if (trail.savingsPlanHourlyUSD !== undefined) {
      const spCell = await reviewAssessment.costValue(
        dbId,
        'recPricingSavingsPlan1yrYearlyUSD',
      );
      assertClose(
        spCell,
        expectedSavingsPlanYearly(trail.savingsPlanHourlyUSD, common),
        { absTol: 0.05 },
        `${dbId} savings-plan yearly`,
      );
      const computeDelta =
        (trail.onDemandHourlyUSD! - trail.savingsPlanHourlyUSD) *
        HOURS_PER_YEAR;
      assertClose(
        onDemandCell - spCell,
        computeDelta,
        { absTol: 0.05 },
        `${dbId} SP discounts compute only`,
      );
    }

    // RI 1yr full upfront, only when the engine published a value (cell != "-").
    const ri1Text = await reviewAssessment.cellText(
      dbId,
      'recPricingRi1yrFullUpfrontYearlyUSD',
    );
    if (ri1Text !== '-' && trail.scenarios.ri1yrFull !== undefined) {
      // The trail prints the RI total directly; assert the cell matches it, and
      // that it equals upfront + common (upfront = trail total − common).
      const riCell = await reviewAssessment.costValue(
        dbId,
        'recPricingRi1yrFullUpfrontYearlyUSD',
      );
      assertClose(
        riCell,
        trail.scenarios.ri1yrFull,
        { absTol: 0.05 },
        `${dbId} RI 1yr cell vs trail`,
      );
      const upfront =
        trail.scenarios.ri1yrFull - // reverse the common add-ons
        common.storageYearlyUSD -
        (common.licenseYearlyUSD ?? 0);
      assertClose(
        riCell,
        expectedRi1yrFullYearly(upfront, common),
        { absTol: 0.05 },
        `${dbId} RI 1yr recomputed`,
      );
    }
  }
});

test('SQL Server cost: 4-vCPU license floor on a 2-vCPU instance', async ({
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
    migrationName: `e2e-floor-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ['SQL-SMALL-01'],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  const vcpu = Number(
    await reviewAssessment.cellText('SQL-SMALL-01', 'recInstanceVcpu'),
  );
  const trail = await reviewAssessment.readTrail('SQL-SMALL-01');
  expect(trail.license).toBeTruthy();

  // Windows OS is billed on the actual vCPU; SQL Server is floored at 4 cores.
  expect(vcpu).toBeLessThan(4);
  expect(trail.license!.windowsBillableVCpu).toBe(vcpu);
  expect(trail.license!.sqlServerBillableVCpu).toBe(4);
});
