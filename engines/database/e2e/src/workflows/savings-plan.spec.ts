/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 2 — RDS Database Savings Plan (SQL Server, unbundled).
 *
 * The SQL scenario rows recommend unbundled license-included instances, which
 * ARE Savings-Plan eligible. Asserts:
 *   - a Savings Plan rate is resolved and applied (trail carries it, cell shows it);
 *   - the SP rate undercuts the on-demand compute rate;
 *   - the SP discount applies to COMPUTE ONLY — the storage and unbundled-license
 *     components are identical between the on-demand and SP scenarios, so the
 *     yearly delta equals exactly (onDemand − sp) × 8760.
 *
 * (Bundled license-included instances are NOT SP-eligible; that branch is
 * covered by the engine's unit tests — savings-plan-eligibility.test.ts — since
 * the recommended family here is always unbundled.)
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { HOURS_PER_YEAR } from '../helpers/cost';
import { assertClose } from '../helpers/money';
import { runToAssessment } from '../helpers/flows';

test('SQL Server Savings Plan: applied to compute only, undercuts on-demand', async ({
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
    migrationName: `e2e-sp-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ['SQL-HAPPY-01'],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  const dbId = 'SQL-HAPPY-01';
  const trail = await reviewAssessment.readTrail(dbId);

  // Unbundled instance → Savings Plan eligible and a rate was resolved.
  expect(trail.license, 'unbundled license present').toBeTruthy();
  expect(
    trail.savingsPlanHourlyUSD,
    'savings-plan rate resolved (not omitted)',
  ).toBeGreaterThan(0);
  expect(trail.savingsPlanOmitted ?? false).toBe(false);

  // SP compute rate undercuts on-demand compute rate.
  expect(trail.savingsPlanHourlyUSD!).toBeLessThan(trail.onDemandHourlyUSD!);

  // SP cell present and undercuts on-demand cell.
  const onDemand = await reviewAssessment.costValue(
    dbId,
    'recPricingYearlyUSD',
  );
  const sp = await reviewAssessment.costValue(
    dbId,
    'recPricingSavingsPlan1yrYearlyUSD',
  );
  expect(sp).toBeLessThan(onDemand);

  // Discount is compute-only: yearly delta == (onDemand − sp rate) × 8760,
  // i.e. storage + license are untouched by the plan.
  assertClose(
    onDemand - sp,
    (trail.onDemandHourlyUSD! - trail.savingsPlanHourlyUSD!) * HOURS_PER_YEAR,
    { absTol: 0.05 },
    'SP discount is compute-only',
  );
});
