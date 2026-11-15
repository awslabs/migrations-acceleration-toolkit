/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { test as base } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { resolveEnv, type E2eEnv } from '../env';
import { MigrationsPage } from './pages/MigrationsPage';
import { EditMigrationPage } from './pages/EditMigrationPage';
import { DiscoveryPage } from './pages/DiscoveryPage';
import { ReviewInventoryPage } from './pages/ReviewInventoryPage';
import { AssessmentPage } from './pages/AssessmentPage';
import { ReviewAssessmentPage } from './pages/ReviewAssessmentPage';
import { ReviewAssessmentIssuesPage } from './pages/ReviewAssessmentIssuesPage';
import { PlanWavesPage } from './pages/PlanWavesPage';

/** A migration a test created on the target instance. */
export interface TrackedMigration {
  id: string;
  name: string;
}

/** Registry a test uses to declare the migrations it created (for cleanup). */
export interface MigrationTracker {
  track(migration: TrackedMigration): void;
  list(): TrackedMigration[];
}

/**
 * File where migrations that FAILED their test are recorded (name + reason), so
 * they can be found and inspected on the testing instance instead of being
 * deleted. Path is relative to the artifact dir (MAT_E2E_ARTIFACT_DIR).
 */
function failedMigrationsReportPath(): string {
  const dir = process.env.MAT_E2E_ARTIFACT_DIR ?? 'test-results';
  return resolve(dir, 'failed-migrations.log');
}

/**
 * Page-object bundle injected into every spec, plus the resolved environment.
 * Keeps specs declarative and identical across local/deployed modes (auth is
 * handled once in global-setup; storageState is applied by playwright.config).
 */
interface Pages {
  env: E2eEnv;
  migrations: MigrationsPage;
  editMigration: EditMigrationPage;
  discovery: DiscoveryPage;
  reviewInventory: ReviewInventoryPage;
  assessment: AssessmentPage;
  reviewAssessment: ReviewAssessmentPage;
  reviewIssues: ReviewAssessmentIssuesPage;
  planWaves: PlanWavesPage;
  /** Register created migrations so they are cleaned up / recorded in teardown. */
  tracker: MigrationTracker;
}

export const test = base.extend<Pages>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture with no dependencies
  env: async ({}, use) => {
    await use(resolveEnv());
  },
  migrations: async ({ page }, use) => {
    await use(new MigrationsPage(page));
  },
  editMigration: async ({ page }, use) => {
    await use(new EditMigrationPage(page));
  },
  discovery: async ({ page }, use) => {
    await use(new DiscoveryPage(page));
  },
  reviewInventory: async ({ page }, use) => {
    await use(new ReviewInventoryPage(page));
  },
  assessment: async ({ page }, use) => {
    await use(new AssessmentPage(page));
  },
  reviewAssessment: async ({ page }, use) => {
    await use(new ReviewAssessmentPage(page));
  },
  planWaves: async ({ page }, use) => {
    await use(new PlanWavesPage(page));
  },
  reviewIssues: async ({ page }, use) => {
    await use(new ReviewAssessmentIssuesPage(page));
  },

  /**
   * Post-test housekeeping for the migrations a test created:
   *   - test PASSED             → cancel then delete each migration, leaving the
   *                               testing instance clean.
   *   - test FAILED but will be RETRIED → cancel then delete too. Each attempt
   *                               creates a NEW uniquely-named migration, so if
   *                               we kept every failed attempt the instance
   *                               would accumulate 1–2 stray migrations for
   *                               every flaky test whose later retry passes
   *                               (the job still goes green). Only the FINAL
   *                               failed attempt is worth keeping.
   *   - test FAILED on the LAST attempt → do NOT delete; record each migration's
   *                               name (and the failure reason) to the
   *                               failed-migrations report and as a test
   *                               attachment, so it can be found and inspected.
   */
  tracker: async ({ page }, use, testInfo) => {
    const created: TrackedMigration[] = [];
    const tracker: MigrationTracker = {
      track: (m) => created.push(m),
      list: () => created.slice(),
    };

    await use(tracker);

    if (created.length === 0) return;

    const passed =
      testInfo.status === 'passed' ||
      testInfo.status === testInfo.expectedStatus;
    // Playwright will run this test again when it failed and retries remain
    // (`retry` is the 0-based current attempt; `project.retries` the max).
    const willRetry = !passed && testInfo.retry < testInfo.project.retries;

    if (passed || willRetry) {
      const migrations = new MigrationsPage(page);
      for (const m of created) {
        try {
          await migrations.cancelAndDelete(m.id);
        } catch (err) {
          // Cleanup is best-effort; note it but don't fail an otherwise-green test.
          console.error(
            `[cleanup] could not cancel/delete migration ${m.name} (${m.id}): ${
              (err as Error)?.message ?? err
            }`,
          );
        }
      }
    } else {
      const reason =
        testInfo.error?.message?.split('\n')[0] ??
        `test ${testInfo.status ?? 'failed'}`;
      const reportPath = failedMigrationsReportPath();
      mkdirSync(dirname(reportPath), { recursive: true });
      for (const m of created) {
        const line =
          `${new Date().toISOString()}\t${testInfo.titlePath.join(' › ')}\t` +
          `name=${m.name}\tid=${m.id}\treason=${reason}\n`;
        appendFileSync(reportPath, line);
        console.error(
          `[failed-migration] kept for inspection: name=${m.name} id=${m.id} ` +
            `reason=${reason}`,
        );
      }
      await testInfo.attach('failed-migrations', {
        body: created
          .map((m) => `name=${m.name}\tid=${m.id}\treason=${reason}`)
          .join('\n'),
        contentType: 'text/plain',
      });
    }
  },
});

export { expect } from '@playwright/test';
