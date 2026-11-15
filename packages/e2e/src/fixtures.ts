/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type Page, test as base } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type E2eEnv, resolveEnv } from '../env';
import { type CastKey } from './helpers/cast';
import { MatApi } from './helpers/api';
import { type SeededWorld, worldPath } from './helpers/seed';
import { ConsolePage } from './pages/ConsolePage';

/**
 * Fixtures for multi-user specs.
 *
 * The central idea: a spec says *who* it is acting as, and gets a browser page already
 * signed in as that user plus an API client carrying the same session. Both matter —
 * `as()` shows what the console offers, `apiAs()` shows what the backend actually allows,
 * and a claim about access control is only worth making when both agree.
 */
interface RbacFixtures {
  env: E2eEnv;
  /** The migrations and roles global-setup seeded. */
  world: SeededWorld;
  /** A console driven as the given user, in its own browser context. */
  as: (who: CastKey) => Promise<ConsolePage>;
  /** A direct API client for the given user. */
  apiAs: (who: CastKey) => Promise<MatApi>;
}

export const test = base.extend<RbacFixtures>({
  // eslint-disable-next-line no-empty-pattern -- a fixture with no dependencies
  env: async ({}, use) => {
    await use(resolveEnv());
  },

  world: async ({ env }, use) => {
    const path = worldPath(resolve(env.authDir));
    try {
      await use(JSON.parse(readFileSync(path, 'utf8')) as SeededWorld);
    } catch {
      throw new Error(
        `No seeded world at ${path}. global-setup writes it; if it failed, its error is ` +
          `above this one.`,
      );
    }
  },

  as: async ({ env, browser }, use) => {
    const opened: { close: () => Promise<void> }[] = [];

    await use(async (who: CastKey) => {
      const context = await browser.newContext({
        storageState: resolve(env.authDir, `${who}.json`),
        locale: 'en-US',
        timezoneId: 'UTC',
      });
      opened.push(context);
      const page: Page = await context.newPage();
      return new ConsolePage(page, env.baseUrl, who);
    });

    // Contexts are closed after the test rather than per call, so a spec can hold two
    // users side by side — which is how "the same page, two users" assertions are written.
    for (const context of opened) await context.close();
  },

  apiAs: async ({ env }, use) => {
    const clients: MatApi[] = [];

    await use(async (who: CastKey) => {
      const client = await MatApi.forUser(
        env.baseUrl,
        resolve(env.authDir, `${who}.json`),
      );
      clients.push(client);
      return client;
    });

    for (const client of clients) await client.dispose();
  },
});

export { expect } from '@playwright/test';
