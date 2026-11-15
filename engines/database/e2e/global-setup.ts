/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { chromium, type FullConfig, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromiumLaunchOptions, resolveEnv } from './env';
import { LoginPage } from './src/pages/LoginPage';

/** Where global-setup failure artifacts (screenshot + html) are written. */
function setupArtifactDir(): string {
  const dir = process.env.MAT_E2E_ARTIFACT_DIR ?? 'test-results';
  return resolve(dir, 'global-setup');
}

/** In-page diagnostics buffer, populated by attachDiagnostics. */
interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
}

/**
 * Attach listeners that buffer console errors, uncaught page errors, and failed
 * requests. This is what reveals WHY the SPA didn't render in CI (e.g. a blocked
 * / MITM'd crossorigin module fetch behind a runner egress proxy, a CSP/WAF
 * block, or a bundle exception) — the screenshot + HTML alone only show an empty
 * shell.
 */
function attachDiagnostics(page: Page): Diagnostics {
  const diag: Diagnostics = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
  };
  page.on('console', (m) => {
    if (m.type() === 'error') diag.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => diag.pageErrors.push(String(e).slice(0, 300)));
  page.on('requestfailed', (r) =>
    diag.failedRequests.push(
      `${r.failure()?.errorText ?? 'failed'}  ${r.resourceType()}  ${r
        .url()
        .slice(0, 120)}`,
    ),
  );
  return diag;
}

/**
 * Capture a screenshot, page HTML, and diagnostics for a global-setup failure.
 * global-setup runs outside Playwright's per-test reporting, so its failures
 * (login / engine-ready) would otherwise leave no evidence. Best-effort — never
 * masks the original error.
 */
async function captureFailure(
  page: Page,
  label: string,
  diag?: Diagnostics,
): Promise<void> {
  try {
    const dir = setupArtifactDir();
    await mkdir(dir, { recursive: true });
    const base = resolve(dir, label);
    await page
      .screenshot({ path: `${base}.png`, fullPage: true })
      .catch(() => {});
    await writeFile(`${base}.html`, await page.content()).catch(() => {});

    // Whether the SPA actually mounted (empty #root ⇒ the JS bundle never ran).
    const rootLen = await page
      .locator('#root')
      .innerHTML()
      .then((h) => h.length)
      .catch(() => -1);
    // Re-fetch the app's module bundle to see if it is reachable/served as JS
    // through the runner's network (a proxy/WAF often 200s HTML instead).
    let moduleProbe = 'n/a';
    try {
      const src = await page
        .locator('script[type=module]')
        .first()
        .getAttribute('src');
      if (src) {
        const url = new URL(src, page.url()).toString();
        const r = await page.request.get(url);
        moduleProbe = `${url} → HTTP ${r.status()} (${r.headers()['content-type'] ?? '?'})`;
      }
    } catch (e) {
      moduleProbe = `probe failed: ${String(e).slice(0, 120)}`;
    }

    const lines = [
      `url: ${page.url()}`,
      `#root innerHTML length: ${rootLen} (0/empty ⇒ SPA did not mount)`,
      `module bundle: ${moduleProbe}`,
      '',
      `console errors (${diag?.consoleErrors.length ?? 0}):`,
      ...(diag?.consoleErrors ?? []).map((l) => `  ${l}`),
      '',
      `page errors (${diag?.pageErrors.length ?? 0}):`,
      ...(diag?.pageErrors ?? []).map((l) => `  ${l}`),
      '',
      `failed requests (${diag?.failedRequests.length ?? 0}):`,
      ...(diag?.failedRequests ?? []).map((l) => `  ${l}`),
      '',
      `HTTP(S)_PROXY set: ${Boolean(
        process.env.HTTPS_PROXY ||
        process.env.HTTP_PROXY ||
        process.env.https_proxy ||
        process.env.http_proxy,
      )}`,
    ];
    await writeFile(`${base}.diagnostics.txt`, lines.join('\n')).catch(
      () => {},
    );

    console.error(
      `[global-setup] captured failure "${label}" (url: ${page.url()}, ` +
        `#root len: ${rootLen}, console errors: ${
          diag?.consoleErrors.length ?? 0
        }, failed requests: ${
          diag?.failedRequests.length ?? 0
        }) → ${base}.{png,html,diagnostics.txt}`,
    );
  } catch {
    // ignore — capture is best-effort
  }
}

/**
 * Per-mode global setup:
 *
 *  - local:    probe the base URL until MAT responds (fail fast with a pointer
 *              to the start-mat-locally skill). No login.
 *  - deployed: log in once through the Cognito Hosted UI, wait for the
 *              database engine to be ready (a fresh deploy's CloudFormation
 *              completion does NOT mean the app + engine are serving yet), then
 *              persist the authenticated storage state so every spec reuses the
 *              session.
 *
 * (The engine-reload gate for local mode is intentionally left to the operator /
 * CI script per the plan — a fresh `npm run build` + UI Reload is required before
 * the workflow appears, and doing it here would couple the suite to admin APIs.)
 */
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const env = resolveEnv();

  await waitForApp(env.baseUrl, env.mode);

  if (env.mode === 'deployed') {
    const { username, password } = env.credentials!;
    await mkdir(dirname(env.storageStatePath), { recursive: true });

    // Same executable override as the test projects use — see
    // chromiumLaunchOptions.
    const browser = await chromium.launch(chromiumLaunchOptions());
    try {
      // Pin locale + timezone: on CI runners the browser can launch with an
      // empty/invalid locale, which makes the app's i18n feed "" to
      // Intl.NumberFormat/toLocaleString → `RangeError: Incorrect locale
      // information provided`, crashing the SPA before it mounts (blank page →
      // this gate times out). Must match playwright.config's `use.locale`.
      const context = await browser.newContext({
        locale: 'en-US',
        timezoneId: 'UTC',
      });
      const page = await context.newPage();
      const diag = attachDiagnostics(page);
      const login = new LoginPage(page);
      try {
        await login.login(env.baseUrl, username, password);
      } catch (err) {
        // Capture the login page (e.g. stuck on Cognito) for investigation.
        await captureFailure(page, 'login-failure', diag);
        throw err;
      }
      // A just-deployed instance may still be booting the platform + pulling/
      // starting the engine container. Gate on the database engine reaching
      // "Ready" before any spec runs, so we never test a half-booted instance.
      try {
        await waitForEngineReady(page, env.baseUrl);
      } catch (err) {
        // Capture the current page (engine not Ready / lost session / SPA that
        // failed to mount) + console/network diagnostics for investigation.
        await captureFailure(page, 'engine-ready-failure', diag);
        throw err;
      }
      await context.storageState({ path: env.storageStatePath });
    } finally {
      await browser.close();
    }
  }
}

/**
 * After login, poll until the `mat-database` engine is ready.
 *
 * Readiness is read from `engines.listPilets`, the public bootstrap endpoint the
 * UI shell itself uses: it returns only engines whose status is `ready`, and it
 * is the one engine read a signed-in user with no admin permission is allowed.
 * The suite deliberately runs as such a user — it creates and drives its own
 * migrations (owner), which needs no global engine permission — so it must NOT
 * gate on the `/engines` admin page: that page is behind `platform:engine.view`,
 * which the plain Cognito test user does not hold, so polling it would never see
 * the engine and every spec would fail at global-setup. (Role-based access
 * control, added in platform commit c3a9399e, is what started enforcing this.)
 *
 * Uses the authenticated page's request context (the login cookies are already
 * set), so no navigation is needed. Timeout is generous (default 10 min,
 * override with MAT_E2E_ENGINE_READY_TIMEOUT_MS) to cover a cold post-deploy boot.
 */
async function waitForEngineReady(
  page: import('@playwright/test').Page,
  baseUrl: string,
): Promise<void> {
  const timeoutMs = Number(
    process.env.MAT_E2E_ENGINE_READY_TIMEOUT_MS ?? 10 * 60 * 1000,
  );
  const deadline = Date.now() + timeoutMs;
  // tRPC batch GET of a no-input query: the deployed backend is reached under
  // `/api`, and `input={}` is the empty index→input map a one-call batch needs.
  // Response shape is `[{ result: { data: { engines } } }]` — the same batch
  // envelope AssessmentPage.deadReason reads.
  const listPiletsUrl = `${baseUrl}/api/engines.listPilets?batch=1&input=${encodeURIComponent(
    '{}',
  )}`;

  while (Date.now() < deadline) {
    const res = await page.request.get(listPiletsUrl).catch(() => undefined);

    // A lost session is redirected off the app origin to Cognito — surface it
    // clearly instead of looking like "engine not ready".
    if (res && new URL(res.url()).origin !== new URL(baseUrl).origin) {
      throw new Error(
        `not authenticated — ${listPiletsUrl} redirected to ${res.url()}`,
      );
    }

    if (res?.ok()) {
      const body = await res.json().catch(() => undefined);
      const readyEngines = body?.[0]?.result?.data?.engines ?? [];
      const databaseEngineReady = readyEngines.some(
        (engine: { name?: string }) => /mat-database/i.test(engine.name ?? ''),
      );
      if (databaseEngineReady) return;
    }

    await page.waitForTimeout(5_000);
  }
  throw new Error(
    `Database engine 'mat-database' did not reach Ready (polling ` +
      `engines.listPilets) within ${timeoutMs}ms. If the deploy is slow, raise ` +
      `MAT_E2E_ENGINE_READY_TIMEOUT_MS.`,
  );
}

/**
 * Poll the app origin until it responds. In deployed mode a redirect to Cognito
 * (3xx) still means the endpoint is up, so any non-network-error response counts.
 */
async function waitForApp(baseUrl: string, mode: string): Promise<void> {
  const deadline = Date.now() + 3 * 60 * 1000;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl, { redirect: 'manual' });
      if (res.status > 0) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  const hint =
    mode === 'local'
      ? `Is MAT running? Start it with the start-mat-locally skill ` +
        `(pnpm nx serve-local-proxy frontend) and ensure MAT_E2E_BASE_URL is correct.`
      : `Check MAT_E2E_BASE_URL points at a reachable deployed instance.`;
  throw new Error(
    `MAT did not become reachable at ${baseUrl} within the timeout. ${hint}\n` +
      `Last error: ${String(lastErr)}`,
  );
}
