/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig, devices } from '@playwright/test';
import { chromiumLaunchOptions, resolveEnv } from './env';

const env = resolveEnv();

/**
 * Assessments run with a multi-minute simulated delay, so the whole suite uses
 * generous timeouts and polls rather than sleeping. Artifacts are written under
 * the repo's task convention when MAT_E2E_ARTIFACT_DIR is provided.
 */
const artifactDir = process.env.MAT_E2E_ARTIFACT_DIR ?? 'test-results';

export default defineConfig({
  testDir: './src/workflows',
  // A single assessment can take ~3–4 minutes; give specs room.
  timeout: 6 * 60 * 1000,
  expect: { timeout: 30 * 1000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 1,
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
    // Force a concrete locale + timezone. On CI runners the browser can launch
    // with an empty/invalid locale, so navigator.language is "" and the app's
    // i18n LanguageDetector feeds it to Intl.NumberFormat/toLocaleString, which
    // throws `RangeError: Incorrect locale information provided` and the SPA
    // fails to mount (blank page → engine-ready gate times out). Pinning locale
    // here (and in global-setup) makes the app render regardless of the runner.
    locale: 'en-US',
    timezoneId: 'UTC',
    // Deployed mode reuses the Cognito session cookie minted in global-setup.
    storageState: env.mode === 'deployed' ? env.storageStatePath : undefined,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    // Video requires Playwright's FFmpeg download, which is unavailable in
    // network-restricted environments; screenshots + trace cover failures.
    video: 'off',
    actionTimeout: 30 * 1000,
    navigationTimeout: 60 * 1000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Honour PLAYWRIGHT_CHROMIUM_PATH in network-restricted environments —
        // see chromiumLaunchOptions, which global-setup shares.
        launchOptions: chromiumLaunchOptions(),
      },
    },
  ],
});
