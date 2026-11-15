/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 2 — golden pricing canary (SQL Server, us-east-1).
 *
 * Complements the derive-from-trail spec: those assert internal consistency;
 * this pins a few absolute dollar values (from a known-good run) with WIDE
 * tolerance to catch large pricing/logic drift. A small AWS price change won't
 * fail it; a big swing (or a broken formula) will.
 *
 * Only runs against us-east-1 (MAT_E2E_REGION) — the fixtures pin
 * targetAWSRegion=us-east-1, so it is meaningful whenever the account resolves
 * us-east-1 pricing. Skipped otherwise.
 */

import { test, expect } from '../fixtures';
import { runToAssessment } from '../helpers/flows';
import { fixtures, workflows } from '../helpers/paths';
import { assertClose } from '../helpers/money';
import golden from '../../fixtures/golden/us-east-1.json' with { type: 'json' };

const GOLDEN_TOL = { relTol: 0.15, absTol: 50 };

test('SQL Server cost golden values (us-east-1 drift canary)', async ({
  env,
  migrations,
  discovery,
  reviewInventory,
  assessment,
  reviewAssessment,
  tracker,
}) => {
  test.skip(
    env.region !== 'us-east-1',
    `golden values are pinned to us-east-1 (region is ${env.region})`,
  );

  const rows = golden.sqlserver as Record<string, Record<string, unknown>>;
  const ids = Object.keys(rows);

  const { migrationId, outcome } = await runToAssessment({
    migrations,
    discovery,
    reviewInventory,
    assessment,
    tracker,
    workflowName: workflows.sqlServer,
    migrationName: `e2e-golden-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ids,
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  for (const [dbId, expected] of Object.entries(rows)) {
    // Non-cost fields: exact match (instance/storage identity is stable).
    if (typeof expected.recInstanceType === 'string') {
      expect(await reviewAssessment.cellText(dbId, 'recInstanceType')).toBe(
        expected.recInstanceType,
      );
    }
    if (typeof expected.recStorageType === 'string') {
      expect(await reviewAssessment.cellText(dbId, 'recStorageType')).toBe(
        expected.recStorageType,
      );
    }

    // Cost fields: wide-tolerance canary.
    for (const key of [
      'recPricingYearlyUSD',
      'recStorageYearlyUSD',
      'recPricingSavingsPlan1yrYearlyUSD',
    ] as const) {
      if (typeof expected[key] === 'number') {
        assertClose(
          await reviewAssessment.costValue(dbId, key),
          expected[key] as number,
          GOLDEN_TOL,
          `${dbId} ${key} golden`,
        );
      }
    }
  }
});
