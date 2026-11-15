/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig, devices } from '@playwright/test';
import { chromiumLaunchOptions, resolveEnv } from './env';

const env = resolveEnv();
const artifactDir = process.env.MAT_E2E_ARTIFACT_DIR ?? 'test-results';

/**
 * The access-control suite.
 *
 * Runs serially with one worker: the specs share a seeded world (two migrations, roles
 * inside them) and some of them grant and revoke roles, so parallel runs would race each
 * other's fixtures. They are quick — no assessment to wait for — so serial is cheap.
 */
export default defineConfig({
  testDir: './src/specs',
  timeout: 3 * 60 * 1000,
  expect: { timeout: 30 * 1000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  globalSetup: './global-setup.ts',
  outputDir: `${artifactDir}/output`,
  reporter: [
    ['list'],
    ['html', { outputFolder: `${artifactDir}/report`, open: 'never' }],
    ['json', { outputFile: `${artifactDir}/results.json` }],
  ],
  use: {
    baseURL: env.baseUrl,
    // Pinned so the app's i18n never sees an empty navigator.language, which makes
    // Intl throw and the SPA fail to mount (the engine suite learned this the hard way).
    locale: 'en-US',
    timezoneId: 'UTC',
    // Identity is per-test here: each spec picks a user via the `as` / `apiAs` fixtures,
    // so there is deliberately no suite-wide storageState.
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
    actionTimeout: 30 * 1000,
    navigationTimeout: 60 * 1000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: chromiumLaunchOptions(),
      },
    },
  ],
});
