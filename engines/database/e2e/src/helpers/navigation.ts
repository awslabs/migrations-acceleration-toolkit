/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Page } from '@playwright/test';

/**
 * piral-core's default error boundary, which the shell renders *instead of the
 * whole app* when its bootstrap fails: `<div>Error: {type}</div>`. We only treat
 * `loading` as recoverable — that is the pilet-feed/bootstrap fetch failing,
 * i.e. the platform was briefly unreachable. Other types (`not_found`, `page`,
 * `extension`) mean the app came up and a route or component is genuinely
 * broken, which a test SHOULD fail on rather than retry away.
 */
const SHELL_ERROR_BOUNDARY = /^\s*Error:\s*(\w+)\s*$/i;

/**
 * The only boundary type worth reloading for. Matching the boundary *generically*
 * and then checking the type is what keeps the code honest about the comment
 * above: a `not_found` / `page` / `extension` boundary would otherwise match
 * neither the mount signal (it is not an `h1`) nor a `loading`-only pattern, so
 * it fell into `gave-up` and was retried for the whole budget before reporting
 * platform downtime — about two minutes to mis-diagnose a broken route.
 */
const RECOVERABLE_BOUNDARY = 'loading';

/**
 * How long one attempt waits for the page to either mount or fall over. Matches
 * the 60s the page objects give their own element waits, so a slow-but-healthy
 * load is not cut short.
 */
const MOUNT_TIMEOUT_MS = 60_000;

/**
 * Total time to spend getting a page to mount, across reloads.
 *
 * Sized from the real outage: on the deployed instance the backend went down
 * mid-spec and was serving again by the next navigation 60s later, so the budget
 * has to comfortably exceed one restart (systemd `RestartSec=1` plus however
 * long the backend takes to listen and re-register engines). It is only ever
 * spent when the platform is actually unreachable.
 */
const RECOVERY_BUDGET_MS = 120_000;

/** Pause between reload attempts, so we are not hammering a restarting backend. */
const SETTLE_MS = 10_000;

/**
 * Decide what a confirmed shell boundary means. `loading` is the transient
 * pilet-feed/bootstrap failure a reload fixes; any other type means the shell
 * mounted and a route or component is genuinely broken, so failing immediately
 * beats spending the budget and then blaming the platform for a product bug.
 */
function triageBoundary(
  path: string,
  text: string,
  type: string,
): 'shell-error' {
  if (type !== RECOVERABLE_BOUNDARY) {
    throw new Error(
      `gotoApp: ${path} rendered the Piral shell's "${text}" boundary. ` +
        `Only "Error: ${RECOVERABLE_BOUNDARY}" (a failed pilet-feed bootstrap) ` +
        `is a transient platform blip — "${type}" means the shell mounted and ` +
        `the route or a component is broken, so this is a real failure rather ` +
        `than something to reload away.`,
    );
  }
  return 'shell-error';
}

export interface GotoAppOptions {
  /** Total budget across reloads (default {@link RECOVERY_BUDGET_MS}). */
  budgetMs?: number;
  /** Pause between attempts (default {@link SETTLE_MS}). */
  settleMs?: number;
}

/**
 * Navigate to an app path and return only once the Piral shell has actually
 * mounted the page.
 *
 * Why this is not just `page.goto`: the shell bootstraps by fetching the pilet
 * feed (`/api/engines.listPilets`), and if that one request fails the shell
 * renders its fatal error boundary — a page whose entire content is
 * "Error: loading" — and never retries. Nothing recovers it, so a caller that
 * went on to wait for an element waited out its full timeout against a dead
 * page and reported a *missing task card* when the truth was a platform blip.
 * That is exactly how the deployed suite failed: the backend restarts
 * (`mat-backend.service` is `Restart=always`), the ALB answers 502 for a few
 * seconds, and whichever navigation landed in that window took the spec down
 * with a misleading error.
 *
 * A reload is the only way back, so do it here, once, for every caller. The
 * happy path costs nothing: we race the app mounting against the error boundary
 * appearing and return as soon as the page is up.
 *
 * Recoveries are logged rather than swallowed — a run that needed one is a run
 * whose platform wobbled, and that should stay visible in the CI log even
 * though the spec goes on to pass.
 */
export async function gotoApp(
  page: Page,
  path: string,
  { budgetMs = RECOVERY_BUDGET_MS, settleMs = SETTLE_MS }: GotoAppOptions = {},
): Promise<void> {
  const deadline = Date.now() + budgetMs;

  for (let attempt = 1; ; attempt++) {
    let outcome: 'mounted' | 'shell-error' | 'gave-up' | 'nav-failed';
    let detail = '';

    // `page.goto` REJECTS on a transport failure — net::ERR_CONNECTION_REFUSED
    // or _RESET while the backend restarts, a DNS blip, or the navigation
    // timeout — which is exactly the window this helper exists for. Letting it
    // throw would escape the loop on attempt 1 and spend none of the recovery
    // budget, so a transport failure is just another failed attempt.
    const nav = await page
      .goto(path, { waitUntil: 'domcontentloaded' })
      .then((response) => ({ reached: true as const, response }))
      .catch((error: unknown) => ({
        reached: false as const,
        detail: error instanceof Error ? error.message.split('\n')[0] : '',
      }));

    if (!nav.reached) {
      outcome = 'nav-failed';
      detail = nav.detail;
    } else {
      // `goto` does NOT reject on an HTTP error status, so the *document* itself
      // can be the ALB's error page. That matters because its body is
      // `<center><h1>502 Bad Gateway</h1></center>` — an `h1`, which an
      // unscoped heading check would happily accept as "the app mounted",
      // returning success at the one moment we should retry.
      // Only a 5xx document is the transient gateway/restart case worth
      // reloading for — that is the ALB error page this check exists to catch.
      // `response.ok()` would have been wrong in both directions: it rejects a
      // 304, which Chromium can legitimately report for a revalidated document
      // that loaded fine (so a healthy page would have been retried until the
      // budget expired and then blamed on platform downtime), and it lumps 4xx in
      // with 5xx even though a 401/403 from an expired ALB/Cognito session, or a
      // 404, will not fix itself on a reload.
      const status = nav.response?.status();

      if (status !== undefined && status >= 400 && status < 500) {
        throw new Error(
          `gotoApp: ${path} returned ${status} for the app document. Reloading ` +
            `will not change that — a 401/403 here means the ALB/Cognito session ` +
            `expired, a 404 means the path is not served. This is not a platform ` +
            `restart.`,
        );
      }

      if (status !== undefined && status >= 500) {
        outcome = 'nav-failed';
        detail = `document responded ${status}`;
      } else {
        // Mount signal, scoped to the SPA's own root. Every app page renders its
        // title as an `h1` inside `#root` (including while its data loads), and
        // an ALB/nginx error page has no `#root` at all — so this cannot be
        // satisfied by a gateway error. The shell's error boundary replaces the
        // app wholesale inside `#root`, so the two remain mutually exclusive.
        const mounted = page
          .locator('#root')
          .getByRole('heading', { level: 1 })
          .first();
        // Matched generically, then triaged by type below.
        const boundary = page
          .locator('#root')
          .getByText(SHELL_ERROR_BOUNDARY)
          .first();

        // Never wait past the budget, so a hanging page cannot run the spec out
        // of time before this reports what it saw.
        const timeout = Math.max(
          5_000,
          Math.min(MOUNT_TIMEOUT_MS, deadline - Date.now()),
        );
        const raced = await Promise.race([
          mounted
            .waitFor({ state: 'visible', timeout })
            .then(() => 'mounted' as const)
            .catch(() => 'gave-up' as const),
          boundary
            .waitFor({ state: 'visible', timeout })
            .then(() => 'boundary' as const)
            .catch(() => 'gave-up' as const),
        ]);

        if (raced === 'boundary') {
          // Two guards before trusting that hit, because the locator matches any
          // descendant of `#root` whose whole text reads `Error: <word>` — which
          // the APP can render itself (an inline `Error: timeout` alert on a page
          // that mounted perfectly well). Treating that as the shell boundary
          // would throw on a healthy page.
          //
          // 1. If the app mounted, it is the app's own text by definition: the
          //    real boundary replaces the app, so the two cannot coexist.
          if (await mounted.isVisible().catch(() => false)) {
            outcome = 'mounted';
          } else {
            // 2. The real boundary IS the entire content of `#root`, so triage
            //    on `#root`'s own full text rather than on a descendant's.
            const rootText = (
              (await page
                .locator('#root')
                .textContent()
                .catch(() => '')) ?? ''
            ).trim();
            const type = rootText
              .match(SHELL_ERROR_BOUNDARY)?.[1]
              ?.toLowerCase();

            if (!type) {
              // App content that merely looks like a boundary, and no mount yet
              // — let the mount signal decide this attempt rather than guessing.
              outcome = await mounted
                .waitFor({
                  state: 'visible',
                  timeout: Math.max(
                    1_000,
                    Math.min(timeout, deadline - Date.now()),
                  ),
                })
                .then(() => 'mounted' as const)
                .catch(() => 'gave-up' as const);
            } else {
              outcome = triageBoundary(path, rootText, type);
            }
          }
        } else {
          outcome = raced;
        }
      }
    }

    if (outcome === 'mounted') {
      if (attempt > 1) {
        console.warn(
          `[nav] ${path} mounted on attempt ${attempt} after the shell failed to bootstrap`,
        );
      }
      return;
    }

    const because =
      outcome === 'shell-error'
        ? 'the Piral shell kept rendering its "Error: loading" bootstrap boundary'
        : outcome === 'nav-failed'
          ? `the navigation itself never returned a usable document (${detail})`
          : "the page rendered neither the app nor the shell's error boundary";

    // Don't assert platform downtime for an outcome that does not imply it.
    // `gave-up` means the document arrived fine and nothing recognisable
    // rendered — far more likely a page that mounts without an `h1` in `#root`,
    // or a JS bundle that never ran, than an ALB 502.
    const hint =
      outcome === 'gave-up'
        ? `Check the page itself: either it mounts without an <h1> inside ` +
          `#root, or its JS bundle never ran. A platform restart is only one ` +
          `possible cause.`
        : `The platform is likely down or restarting (check for an ALB 502 on ` +
          `/api/engines.listPilets).`;

    if (Date.now() + settleMs >= deadline) {
      throw new Error(
        `gotoApp: ${path} never mounted — ${because} across ${attempt} ` +
          `attempt(s) in ${budgetMs}ms. ${hint}`,
      );
    }

    console.warn(
      `[nav] ${path} did not mount (${outcome}${detail ? `: ${detail}` : ''}) ` +
        `on attempt ${attempt}; reloading in ${settleMs}ms — the platform is ` +
        `likely restarting`,
    );
    await page.waitForTimeout(settleMs);
  }
}
