/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Pins the navigation hardening every other spec now depends on.
 *
 * The deployed suite's entire failure mode was this: the backend restarts
 * (`mat-backend.service` is `Restart=always`), the ALB answers 502 for a few
 * seconds, and a navigation that lands in that window gets a failed
 * `engines.listPilets`. The Piral shell then renders its fatal "Error: loading"
 * boundary *instead of the app* and never retries — so the spec went on to wait
 * out its full 60s timeout against a dead page and reported a missing task card
 * ("Review inventory") when the real cause was a platform blip. Every single
 * failure in job 33597896 and 33681014 was that, 22 of 22 in the latter.
 *
 * These tests fake the blip with request interception (no server involved), so
 * they are hermetic and fast: one asserts a transient bootstrap failure is
 * recovered, the other that a persistent one still fails loudly with an
 * actionable message rather than being retried away forever.
 */
import { test, expect } from '../fixtures';
import { gotoApp } from '../helpers/navigation';

const PILET_FEED = '**/api/engines.listPilets*';

/** The shell's fatal bootstrap boundary — a whole page reading "Error: loading". */
const SHELL_ERROR = /^\s*Error:\s*loading\s*$/i;

test('recovers a navigation that lands on a shell-bootstrap failure', async ({
  page,
}) => {
  // Fail only the FIRST pilet-feed request, exactly as a backend restart does:
  // the shell cannot bootstrap, renders "Error: loading", and the next
  // navigation succeeds because the platform is back.
  let feedCalls = 0;
  await page.route(PILET_FEED, async (route) => {
    feedCalls += 1;
    if (feedCalls === 1) {
      await route.fulfill({
        status: 502,
        contentType: 'text/html',
        body: '<html><body>502 Bad Gateway</body></html>',
      });
      return;
    }
    await route.continue();
  });

  await gotoApp(page, '/migrations', { settleMs: 1_000 });

  // The app mounted rather than the error boundary being left on screen.
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByText(SHELL_ERROR)).toHaveCount(0);
  // It really did take the recovery path, so this test would catch the
  // mechanism being removed rather than passing because nothing broke.
  expect(feedCalls).toBeGreaterThan(1);
});

test('fails with an actionable error when the shell never bootstraps', async ({
  page,
}) => {
  await page.route(PILET_FEED, (route) =>
    route.fulfill({
      status: 502,
      contentType: 'text/html',
      body: '<html><body>502 Bad Gateway</body></html>',
    }),
  );

  await expect(
    gotoApp(page, '/migrations', { budgetMs: 8_000, settleMs: 1_000 }),
  ).rejects.toThrow(/never mounted[\s\S]*Error: loading/);
});
