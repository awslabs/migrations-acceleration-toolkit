/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Dual-mode environment resolver for the database-engine e2e suite.
 *
 * The same specs run against two very different targets:
 *
 *  1. `local`    — a MAT dev server started on this machine (dev container port
 *                  9000 by default, or any port the user serves on). No login:
 *                  MAT bypasses auth unless `AWS_DEPLOYMENT=1`, so
 *                  `getCurrentUser` returns a hardcoded "Local user".
 *
 *  2. `deployed` — an AWS-deployed MAT behind the ALB → Cognito. Every request
 *                  is authenticated by the ALB; reaching the app requires a
 *                  username+password login through the Cognito Hosted UI, after
 *                  which the ALB `mat-session` cookie authorises the session.
 *                  Used by CI against an already-deployed instance.
 *
 * All configuration comes from environment variables so a single `playwright.config.ts`
 * and `global-setup.ts` can serve both modes without per-mode code in the specs.
 */

export type E2eMode = 'local' | 'deployed';

export interface E2eEnv {
  mode: E2eMode;
  /** App origin including protocol and (for local) port, no trailing slash. */
  baseUrl: string;
  /** AWS region used to pin golden pricing values. */
  region: string;
  /** Cognito credentials — only present/required in deployed mode. */
  credentials?: { username: string; password: string };
  /**
   * When true, global-setup starts a local MAT dev server itself (local mode
   * only). Otherwise it assumes MAT is already running at `baseUrl`.
   */
  startMat: boolean;
  /** Path where the authenticated storage state is written (deployed mode). */
  storageStatePath: string;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Launch options for a chromium browser.
 *
 * In network-restricted environments Playwright's own browser download is
 * unavailable and only the distro's full chromium binary exists (not the
 * `headless_shell` variant Playwright launches by default), so allow pointing at
 * it explicitly with PLAYWRIGHT_CHROMIUM_PATH.
 *
 * Shared by `playwright.config.ts` (the test projects) and `global-setup.ts`
 * (the one-off login browser) so BOTH honour the override — global-setup
 * launching an unconfigured browser would otherwise fail before any spec runs,
 * which makes deployed mode unrunnable in exactly the environment this escape
 * hatch exists for.
 */
export function chromiumLaunchOptions(): { executablePath?: string } {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  return executablePath ? { executablePath } : {};
}

/**
 * Resolve the e2e environment from process env. Throws a clear error when a
 * required deployed-mode value is missing so failures are actionable.
 */
export function resolveEnv(): E2eEnv {
  const mode = (process.env.MAT_E2E_MODE ?? 'local') as E2eMode;
  if (mode !== 'local' && mode !== 'deployed') {
    throw new Error(
      `MAT_E2E_MODE must be "local" or "deployed" (got "${mode}").`,
    );
  }

  const region = process.env.MAT_E2E_REGION ?? 'us-east-1';
  const storageStatePath = '.auth/state.json';

  if (mode === 'local') {
    const baseUrl = stripTrailingSlash(
      process.env.MAT_E2E_BASE_URL ?? 'http://localhost:9000',
    );
    return {
      mode,
      baseUrl,
      region,
      startMat: process.env.E2E_START_MAT === '1',
      storageStatePath,
    };
  }

  // deployed mode
  const baseUrl = process.env.MAT_E2E_BASE_URL;
  const username = process.env.MAT_E2E_USERNAME;
  const password = process.env.MAT_E2E_PASSWORD;
  const missing = [
    ['MAT_E2E_BASE_URL', baseUrl],
    ['MAT_E2E_USERNAME', username],
    ['MAT_E2E_PASSWORD', password],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(
      `Deployed-mode e2e requires ${missing.join(', ')} to be set ` +
        `(base URL + Cognito credentials).`,
    );
  }

  return {
    mode,
    baseUrl: stripTrailingSlash(baseUrl!),
    region,
    credentials: { username: username!, password: password! },
    startMat: false,
    storageStatePath,
  };
}
