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

/** Capture gotoApp's `[nav]` warnings so the recovery REASON can be asserted. */
async function recordingNavWarnings<T>(
  run: () => Promise<T>,
): Promise<{ result: T; warnings: string }> {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  try {
    return { result: await run(), warnings: warnings.join('\n') };
  } finally {
    console.warn = original;
  }
}

test('recovers a navigation that lands on a shell-bootstrap failure', async ({
  page,
}) => {
  // Count DOCUMENT navigations, because that is what proves a reload happened.
  // Counting pilet-feed calls does not: `/migrations` renders MigrationDashboard,
  // which runs its own `useReadyEnginesQuery` (engines.listPilets) once mounted,
  // and React Query retries failed queries — so a single page load reaches two or
  // more feed calls on its own, and the old `feedCalls > 1` assertion would have
  // passed with no recovery at all.
  let documents = 0;
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() === 'document') documents += 1;
    return route.continue();
  });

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

  const { warnings } = await recordingNavWarnings(() =>
    gotoApp(page, '/migrations', { settleMs: 1_000 }),
  );

  // The app mounted rather than the error boundary being left on screen.
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByText(SHELL_ERROR)).toHaveCount(0);

  // The fault was injected, a reload really happened, and it happened *because*
  // the shell rendered its bootstrap boundary — not because of some other
  // outcome. Together these catch the mechanism being removed, which a feed-call
  // count could not.
  expect(feedCalls).toBeGreaterThanOrEqual(1);
  expect(documents).toBeGreaterThan(1);
  expect(warnings).toContain('shell-error');
});

/**
 * The ALB's own 502 body is `<center><h1>502 Bad Gateway</h1></center>`. An
 * unscoped "is there an h1?" mount check accepts that as the app having
 * rendered — returning success at the exact moment we should retry, and handing
 * the caller the same misleading timeout this helper exists to prevent. The
 * mount signal is therefore scoped to the SPA's `#root`, which a gateway error
 * page does not have, and the document's status is checked too.
 */
test('retries when the document itself is an ALB error page', async ({
  page,
}) => {
  let documents = 0;
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    documents += 1;
    if (documents === 1) {
      return route.fulfill({
        status: 502,
        contentType: 'text/html',
        body:
          '<html><head><title>502 Bad Gateway</title></head>' +
          '<body><center><h1>502 Bad Gateway</h1></center></body></html>',
      });
    }
    return route.continue();
  });

  await gotoApp(page, '/migrations', { settleMs: 1_000 });

  expect(documents).toBeGreaterThan(1);
  await expect(
    page.locator('#root').getByRole('heading', { level: 1 }).first(),
  ).toBeVisible();
});

/**
 * `page.goto` REJECTS on a transport failure (connection refused/reset while the
 * backend restarts, a DNS blip, a navigation timeout). Unhandled, that escapes
 * on the first attempt and spends none of the recovery budget — the spec fails
 * with a raw navigation error instead of riding out the restart.
 */
test('retries when the navigation itself fails outright', async ({ page }) => {
  let documents = 0;
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    documents += 1;
    if (documents === 1) return route.abort('connectionrefused');
    return route.continue();
  });

  await gotoApp(page, '/migrations', { settleMs: 1_000 });

  expect(documents).toBeGreaterThan(1);
  await expect(
    page.locator('#root').getByRole('heading', { level: 1 }).first(),
  ).toBeVisible();
});

/**
 * Only `loading` is a transient blip. A `not_found` / `page` / `extension`
 * boundary means the shell mounted and a route or component is broken — matching
 * the boundary generically and triaging the type is what stops that being
 * retried for the whole budget and then mis-reported as platform downtime
 * (~2 minutes to blame the wrong thing).
 */
test('fails fast on a non-recoverable shell boundary', async ({ page }) => {
  let documents = 0;
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    documents += 1;
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body><div id="root"><div>Error: not_found</div></div></body></html>',
    });
  });

  const started = Date.now();
  await expect(
    gotoApp(page, '/migrations', { budgetMs: 60_000, settleMs: 1_000 }),
  ).rejects.toThrow(/rendered the Piral shell's "Error: not_found" boundary/);

  // One attempt, and nothing like the full budget spent.
  expect(documents).toBe(1);
  expect(Date.now() - started).toBeLessThan(30_000);
});

/**
 * The boundary locator matches any `#root` descendant whose whole text reads
 * `Error: <word>` — which the APP can render itself (an inline `Error: timeout`
 * alert on a page that mounted fine). Triaging that as the shell boundary would
 * throw on a perfectly healthy page, so the mount signal wins and the triage
 * reads `#root`'s own full text (the real boundary *replaces* the app).
 */
test('does not mistake the app\'s own "Error: <word>" text for the boundary', async ({
  page,
}) => {
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body:
        '<html><body><div id="root"><h1>Migrations</h1>' +
        '<div>Error: timeout</div></div></body></html>',
    });
  });

  // Must return normally rather than throwing: the app mounted, so that text is
  // its own and nothing here is a shell bootstrap failure.
  await gotoApp(page, '/migrations', { budgetMs: 20_000, settleMs: 500 });

  await expect(
    page.locator('#root').getByRole('heading', { level: 1 }),
  ).toBeVisible();
});

/**
 * A 4xx document will not fix itself on a reload — a 401/403 means the
 * ALB/Cognito session expired, a 404 that the path is not served. Only 5xx is
 * the restart window worth retrying.
 */
test('fails fast on a 4xx document instead of retrying', async ({ page }) => {
  let documents = 0;
  await page.route('**/migrations', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    documents += 1;
    return route.fulfill({
      status: 403,
      contentType: 'text/html',
      body: '<html><body>Forbidden</body></html>',
    });
  });

  await expect(
    gotoApp(page, '/migrations', { budgetMs: 60_000, settleMs: 1_000 }),
  ).rejects.toThrow(/returned 403 for the app document/);

  expect(documents).toBe(1);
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
