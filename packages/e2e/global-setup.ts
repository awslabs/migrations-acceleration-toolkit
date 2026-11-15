/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { chromiumLaunchOptions, resolveEnv } from './env';
import { castMembers } from './src/helpers/cast';
import { LoginPage } from './src/pages/LoginPage';
import { ensureCognitoUsers } from './src/helpers/cognito';
import { seedWorld, worldPath } from './src/helpers/seed';

/**
 * One-time setup for the access-control suite:
 *
 *  1. create the cast in Cognito (idempotent),
 *  2. log each of them in once and save their session,
 *  3. seed the two fixture migrations and the roles inside them.
 *
 * Logging in N users serially costs a minute or so and is done once per run, not per spec:
 * the specs then switch identity by picking a storage state, which is instant. Doing it
 * here also means a login failure is reported once, before any spec runs, instead of N
 * times inside them.
 */
export default async function globalSetup(): Promise<void> {
  const env = resolveEnv();
  const authDir = resolve(env.authDir);
  await mkdir(authDir, { recursive: true });
  const authPath = (key: string) => resolve(authDir, `${key}.json`);

  await ensureCognitoUsers({
    userPoolId: env.userPoolId,
    region: env.region,
    password: env.password,
    cast: castMembers,
  });

  const browser = await chromium.launch(chromiumLaunchOptions());
  try {
    for (const member of castMembers) {
      // Retried, each attempt in a clean context: Cognito's hosted UI occasionally drops
      // a sign-in (a click that lands before its handlers attach, or the pool throttling
      // a burst of seven logins), and losing the whole run to one of those teaches
      // nothing. Two attempts, then report it as the failure it is.
      let lastError: unknown;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const context = await browser.newContext({
          locale: 'en-US',
          timezoneId: 'UTC',
        });
        const page = await context.newPage();
        try {
          await new LoginPage(page).login(
            env.baseUrl,
            member.username,
            env.password,
          );
          await context.storageState({ path: authPath(member.key) });
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < 2) {
            console.warn(
              `[rbac-e2e] sign-in as ${member.username} failed, retrying: ${String(error)}`,
            );
            await page.waitForTimeout(2_000);
          }
        } finally {
          await context.close();
        }
      }
      if (lastError) {
        throw new Error(
          `Could not sign in as ${member.username} (${member.purpose}): ${String(lastError)}`,
        );
      }
    }
  } finally {
    await browser.close();
  }

  // The admin session is also how the world gets seeded, so this has to come after the
  // logins rather than alongside them.
  const world = await seedWorld({
    baseUrl: env.baseUrl,
    authPath,
    stamp: process.env.MAT_E2E_STAMP ?? String(Date.now()),
  });

  await writeFile(worldPath(authDir), JSON.stringify(world, null, 2));

  // The one line that makes a CI log useful.
  console.log(
    `[rbac-e2e] cast ready (${castMembers.length} users); shared migration ` +
      `${world.shared.name} (${world.shared.id}), isolated ${world.other.name}`,
  );
}
