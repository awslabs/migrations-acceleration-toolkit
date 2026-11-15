/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { MigrationsPage } from '../pages/MigrationsPage';
import type { DiscoveryPage } from '../pages/DiscoveryPage';
import type { ReviewInventoryPage } from '../pages/ReviewInventoryPage';
import type {
  AssessmentPage,
  AssessmentOutcome,
} from '../pages/AssessmentPage';
import type { MigrationTracker } from '../fixtures';

/**
 * The shared "get to an assessment outcome" flow used by every spec:
 * create migration → open Discover inventory → upload CSV → submit →
 * approve review → wait for the assessment to land on a review task.
 *
 * Returns the migrationId and which review task the workflow reached
 * (recommended vs issues), so specs can branch. The created migration is
 * registered with `tracker` (when provided) so the teardown fixture can
 * cancel+delete it on success or record it on failure.
 */
export async function runToAssessment(opts: {
  migrations: MigrationsPage;
  discovery: DiscoveryPage;
  reviewInventory: ReviewInventoryPage;
  assessment: AssessmentPage;
  workflowName: string;
  migrationName: string;
  csvPath: string;
  expectedIds: string[];
  tracker?: MigrationTracker;
}): Promise<{ migrationId: string; outcome: AssessmentOutcome }> {
  const {
    migrations,
    discovery,
    reviewInventory,
    assessment,
    workflowName,
    migrationName,
    csvPath,
    expectedIds,
    tracker,
  } = opts;

  const migrationId = await migrations.createMigration(
    workflowName,
    migrationName,
  );
  tracker?.track({ id: migrationId, name: migrationName });

  await migrations.openTask(migrationId, 'Discover inventory');
  await discovery.uploadInventory(csvPath, 'e2e upload');
  await discovery.expectRows(expectedIds);
  await discovery.submitInventory();

  // Inventory review → approve.
  await migrations.openTask(migrationId, 'Review inventory');
  await reviewInventory.approve();

  const outcome = await assessment.waitForOutcome(migrationId);
  return { migrationId, outcome };
}
