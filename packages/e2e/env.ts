/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Environment for the platform access-control e2e suite.
 *
 * These specs are about **who may see and do what**, so unlike the engine suite they are
 * inherently multi-user and deployed-only: local mode bypasses every permission check by
 * design (R2), so there is nothing there to test. `resolveEnv` therefore insists on a
 * deployed target and the Cognito user pool to create the cast in.
 *
 * Conventions (dual-mode resolver, storage state per user, chromium override for
 * network-restricted environments) follow `engines/database/e2e` deliberately: same shape,
 * so anyone who knows that suite knows this one. It is a separate project rather than an
 * addition to it because that one belongs to the database-engine workspace, which shares
 * no code with the platform.
 */

export interface E2eEnv {
  /** App origin, no trailing slash. */
  baseUrl: string;
  /** Cognito user pool the cast is created in. */
  userPoolId: string;
  region: string;
  /** Password used for every test user this suite creates. */
  password: string;
  /** Where each user's authenticated storage state is written. */
  authDir: string;
  /**
   * Credentials of an existing MAT administrator, used to seed roles through the API.
   * Must be a member of the `mat-admins` Cognito group.
   */
  admin: { username: string; password: string };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Launch options for chromium. In network-restricted environments Playwright's own
 * download is unavailable and only the distro's full binary exists, so allow pointing at
 * it explicitly — the engine suite's escape hatch, for the same reason.
 */
export function chromiumLaunchOptions(): { executablePath?: string } {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  return executablePath ? { executablePath } : {};
}

export function resolveEnv(): E2eEnv {
  // Collected rather than thrown one at a time: a first run usually has none of them set,
  // and naming all four at once saves three round trips. Reading them through `required`
  // also means the values below are plain strings, with nothing to assert about.
  const missing: string[] = [];
  const required = (key: string): string => {
    const value = process.env[key];
    if (!value) missing.push(key);
    return value ?? '';
  };

  const baseUrl = required('MAT_E2E_BASE_URL');
  const userPoolId = required('MAT_E2E_USER_POOL_ID');
  const adminUsername = required('MAT_E2E_ADMIN_USERNAME');
  const adminPassword = required('MAT_E2E_ADMIN_PASSWORD');

  if (missing.length > 0) {
    throw new Error(
      `The access-control e2e suite runs against a deployed MAT and needs ` +
        `${missing.join(', ')}. It cannot run in local mode: local mode bypasses every ` +
        `permission check by design (R2), so there would be nothing to assert.`,
    );
  }

  return {
    baseUrl: stripTrailingSlash(baseUrl),
    userPoolId,
    region: process.env.MAT_E2E_REGION ?? 'ap-southeast-2',
    // Long enough for any Cognito policy; overridable for a pool with stricter rules.
    password: process.env.MAT_E2E_PASSWORD ?? 'RbacE2e!Passw0rd-2026',
    authDir: process.env.MAT_E2E_AUTH_DIR ?? '.auth',
    admin: { username: adminUsername, password: adminPassword },
  };
}
