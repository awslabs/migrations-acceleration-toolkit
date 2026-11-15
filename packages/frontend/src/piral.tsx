/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactI18next from 'react-i18next';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as i18next from 'i18next';

import { Piral, createInstance, createStandardApi } from 'piral';

import { App } from './app';
import { createBackendClient } from './components/BackendClientProvider';
import i18nInstance from './i18n/config';
import { useCan, useCurrentUser } from './components/UserProvider';
import { useMigrationPermissions } from './hooks/useMigrationPermissions';
import { formatDuration } from './utils/format-duration';

const client = createBackendClient();

/**
 * Creates the Piral instance that loads engine pilets on startup.
 * When a new engine is added or an engine is reloaded, the page is
 * refreshed so that `requestPilets` re-fetches all available pilets.
 */
const piralInstance = createInstance({
  state: {
    components: {
      Layout: App,
    },
  },
  plugins: [...createStandardApi()],
  shareDependencies(deps) {
    return {
      ...deps,
      react: React,
      'react-dom': ReactDOM,
      'react/jsx-runtime': ReactJsxRuntime,
      i18next: i18next,
      'react-i18next': ReactI18next,
      '@mat/i18n-instance': { default: i18nInstance },
      // A pilet gates its own controls with the same hooks the shell uses, so the
      // permission rule is implemented once (design §9): `useCan` for platform-wide
      // permissions, `useMigrationPermissions` for the migration it is rendering in.
      '@mat/current-user': {
        useCurrentUser,
        useCan,
        useMigrationPermissions,
      },
      // One way to write a duration on every page: the Platform's lists and a
      // pilet's elapsed time read alike.
      '@mat/format-duration': { formatDuration },
    };
  },
  requestPilets: async () => {
    // The shell's bootstrap read (design §9.1), not `engines.listEngines`: listing
    // engines for administration requires `platform:engine.view`, and gating the
    // pilet feed on it left a user with no global permissions unable to load the
    // app at all once enforcement was on. This one is public and returns only
    // ready engines and their pilet URLs.
    const { engines } = await client.engines.listPilets.query();

    const results = await Promise.allSettled(
      engines.map(async (engine) => {
        const url = engine.engineUrl;
        const resp = await fetch(`${url}/.mat/pilet.json`);
        if (!resp.ok)
          throw new Error(
            `Failed to fetch pilet metadata from ${url}: ${resp.status}`,
          );
        const metadata = await resp.json();
        return {
          ...metadata,
          link: `${url}/.mat/pilet.js`,
        };
      }),
    );

    return results
      .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
      .map((r) => r.value);
  },
});

/**
 * The main Piral application component
 */
export const PiralApp = () => {
  return <Piral instance={piralInstance} />;
};
