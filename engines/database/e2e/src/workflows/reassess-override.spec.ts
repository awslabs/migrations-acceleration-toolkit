/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Phase 2 — recommendation-lever override + re-assessment (SQL Server).
 *
 * Overrides the `recInstanceType` lever on the review page and verifies the
 * override feeds forward AND dependents re-derive from the chosen class's
 * engine-correct specs. Two cases distinguish how RDS-for-SQL-Server sizes vCPU:
 *
 *  A) Bump to a class with a HIGHER billable vCPU, same (unbundled) license
 *     family (db.r7i.xlarge 4 → db.r7i.4xlarge 8): recInstanceVcpu rises to 8
 *     and the unbundled Windows OS license scales with it (Windows billed on
 *     8 vCPU).
 *
 *  B) Bump within the SAME billable vCPU (db.r7i.xlarge → db.r7i.2xlarge):
 *     RDS for SQL Server uses an optimized ("half-core") vCPU config, so both
 *     bill at 4 vCPU — recInstanceVcpu stays 4 and the Windows license stays on
 *     4 vCPU (NOT 8). Only the instance rate rises (2× RAM at the same billable
 *     vCPU). This is the documented engine behaviour
 *     (rds-client.ts:1112-1128, instance-pricing.test.ts:236) — the earlier
 *     "vCPU didn't change" observation was this case, not a bug.
 *
 * Billable vCPU + license model come from the SQL Server pricing dataset, not
 * raw EC2. The r7i family is UNBUNDLED (separate Windows/SQL license lines):
 *   db.r7i.xlarge=4, db.r7i.2xlarge=4, db.r7i.4xlarge=8, db.r7i.8xlarge=16.
 * (r5 classes are bundled license-included — no separate license line — so they
 * are deliberately NOT used here.)
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { runToAssessment } from '../helpers/flows';

const DB = 'SQL-HAPPY-01';
// Baseline recommendation is db.r7i.xlarge (4 billable vCPU, UNBUNDLED license).
// Stay in the r7i (unbundled) family so the separate Windows/SQL license lines
// remain present and comparable — an r5 class is bundled license-included (no
// separate license line), which would change the license model, not just vCPU.
const HIGHER_VCPU_INSTANCE = 'db.r7i.4xlarge'; // 8 billable vCPU, unbundled
const SAME_VCPU_INSTANCE = 'db.r7i.2xlarge'; // still 4 billable vCPU (2× RAM)

test('override to a higher-vCPU class re-derives vCPU and scales the Windows license', async ({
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
    migrationName: `e2e-override-hi-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: [DB],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  // Baseline: db.r7i.xlarge, 4 billable vCPU, Windows license on 4 vCPU.
  const baseVcpu = Number(
    await reviewAssessment.cellText(DB, 'recInstanceVcpu'),
  );
  const baseCost = await reviewAssessment.costValue(DB, 'recPricingYearlyUSD');
  const baseTrail = await reviewAssessment.readTrail(DB);
  expect(baseVcpu).toBe(4);
  expect(baseTrail.license?.windowsBillableVCpu).toBe(4);

  // Override to db.r5.2xlarge (8 billable vCPU) and re-assess.
  const modal = await reviewAssessment.openEdit(DB);
  await modal.goToRecommendationsTab();
  await modal.setField('recInstanceType', HIGHER_VCPU_INSTANCE, 'text');
  await modal.save('e2e: override to a higher-vCPU class');
  await reviewAssessment.reAssess();
  // Stay on the task page: the shell auto-navigates to the task instance the
  // loop-back creates, which is what surfaces the re-assessed revision.
  await reviewAssessment.waitForCell(DB, 'recInstanceVcpu', '8');
  await reviewAssessment.waitForCell(
    DB,
    'recInstanceType',
    HIGHER_VCPU_INSTANCE,
  );

  // Override fed forward; vCPU re-derived to the new class's 8 billable vCPU.
  const newVcpu = Number(
    await reviewAssessment.cellText(DB, 'recInstanceVcpu'),
  );
  expect(newVcpu).toBe(8);
  expect(newVcpu).toBeGreaterThan(baseVcpu);

  // The unbundled Windows OS license now scales to 8 vCPU (SQL license still
  // 4-core floor is unchanged, but Windows follows the actual vCPU). Poll the
  // trail until it reflects the new revision (the popover can briefly show the
  // previous revision right after re-assess).
  await expect
    .poll(
      async () =>
        (await reviewAssessment.readTrail(DB)).license?.windowsBillableVCpu,
      {
        timeout: 60_000,
        intervals: [1000, 2000, 3000],
      },
    )
    .toBe(8);

  // Cost increased (bigger instance + larger Windows license).
  expect(
    await reviewAssessment.costValue(DB, 'recPricingYearlyUSD'),
  ).toBeGreaterThan(baseCost);
});

test('override within the same billable vCPU keeps vCPU and Windows license at 4', async ({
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
    migrationName: `e2e-override-same-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: [DB],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();
  const baseCost = await reviewAssessment.costValue(DB, 'recPricingYearlyUSD');
  expect(Number(await reviewAssessment.cellText(DB, 'recInstanceVcpu'))).toBe(
    4,
  );

  // Override db.r7i.xlarge → db.r7i.2xlarge (same 4 billable vCPU, 2× RAM).
  const modal = await reviewAssessment.openEdit(DB);
  await modal.goToRecommendationsTab();
  await modal.setField('recInstanceType', SAME_VCPU_INSTANCE, 'text');
  await modal.save('e2e: override within the same billable vCPU');
  await reviewAssessment.reAssess();
  // Stay on the task page so the shell can auto-navigate to the instance the
  // loop-back creates. recInstanceType already holds the overridden value from
  // the edit, so it cannot tell the pre- and post-re-assessment revisions apart;
  // the cost only moves once dependents re-derive.
  await expect
    .poll(() => reviewAssessment.costValue(DB, 'recPricingYearlyUSD'), {
      timeout: 120_000,
      intervals: [1000, 2000, 3000],
    })
    .not.toBe(baseCost);
  await reviewAssessment.waitForCell(DB, 'recInstanceType', SAME_VCPU_INSTANCE);

  // Optimized (half-core) config: billable vCPU stays 4, Windows license stays
  // on 4 vCPU — NOT 8. This is correct, not under-charging. (Cost still rises —
  // the 2xlarge SKU is pricier for 2× RAM at the same billable vCPU.)
  expect(Number(await reviewAssessment.cellText(DB, 'recInstanceVcpu'))).toBe(
    4,
  );
  await expect
    .poll(
      async () =>
        (await reviewAssessment.readTrail(DB)).license?.windowsBillableVCpu,
      {
        timeout: 60_000,
        intervals: [1000, 2000, 3000],
      },
    )
    .toBe(4);
  const trail = await reviewAssessment.readTrail(DB);
  expect(trail.license?.sqlServerBillableVCpu).toBe(4);

  // The instance rate still rose (larger SKU / more RAM at the same vCPU).
  expect(
    await reviewAssessment.costValue(DB, 'recPricingYearlyUSD'),
  ).toBeGreaterThan(baseCost);
});
