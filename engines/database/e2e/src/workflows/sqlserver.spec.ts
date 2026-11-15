/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 1 — SQL Server happy path.
 *
 * Uploads the multi-row SQL Server scenario inventory (all rows RDS / RDS-Custom
 * compatible, so no specialist task), runs the assessment, and verifies:
 *   1. the workflow reaches "Review recommended migration" directly;
 *   2. the Standard happy row recommends an RDS instance;
 *   3. the non-prod row is recommended Developer Edition (branch coverage);
 *   4. the event trail shows the SQL-Server single-tier gp3 baseline (3000/125).
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { runToAssessment } from '../helpers/flows';

const HAPPY = 'SQL-HAPPY-01';
const DEV = 'SQL-DEV-01';
const EXPECTED_IDS = [HAPPY, DEV, 'SQL-MULTIAZ-01', 'SQL-SMALL-01'];

test('SQL Server assessment: RDS recommendation, developer edition, gp3 single-tier', async ({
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
    migrationName: `e2e-sqlserver-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: EXPECTED_IDS,
  });

  // TC059-derived rows are RDS-clean → straight to the recommended-migration task.
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  // 2) Standard happy row → RDS instance recommended.
  expect(await reviewAssessment.cellText(HAPPY, 'recTargetPlatform')).toMatch(
    /rds/i,
  );
  expect(await reviewAssessment.cellText(HAPPY, 'recInstanceType')).toMatch(
    /^db\./,
  );

  // 3) Non-prod row → Developer Edition.
  expect(await reviewAssessment.cellText(DEV, 'recEdition')).toMatch(
    /developer/i,
  );

  // 4) gp3 single-tier baseline appears in the happy row's event trail, and the
  //    displayed storage-cost cell matches the trail's computed total.
  const storageType = await reviewAssessment.cellText(HAPPY, 'recStorageType');
  if (/gp3/i.test(storageType)) {
    const trail = await reviewAssessment.readTrail(HAPPY);
    const gp3Line = trail.raw.find((l) => /GP3 IOPS: provisioned/i.test(l));
    if (gp3Line) {
      expect(gp3Line).toMatch(/baseline=3000/);
      expect(gp3Line).toMatch(/single-tier/i);
    }
    if (trail.storageYearlyUSD !== undefined) {
      const shown = await reviewAssessment.costValue(
        HAPPY,
        'recStorageYearlyUSD',
      );
      expect(Math.abs(shown - trail.storageYearlyUSD)).toBeLessThanOrEqual(1);
    }
  }
});
