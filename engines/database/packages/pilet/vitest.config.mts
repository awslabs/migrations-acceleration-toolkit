/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig(() => ({
  root: __dirname,
  resolve: {
    alias: {
      // The pilet imports the api package's built output
      // (`@mat/engine-database-api/dist/...`) — that is how the bundled pilet
      // consumes it, and the deep import is the existing convention here.
      //
      // Under test it resolves to the TypeScript source instead. Pointing the
      // tests at `dist` makes them assert whatever was last built: a change to
      // the engine's licence-narrowing rules left the pilet suite green against
      // a stale `dist`, and four tests only started failing once the api
      // happened to be rebuilt for another reason. It also means a clean
      // checkout cannot run `npm test` without building the api first.
      '@mat/engine-database-api/dist/schema/inventory.js': resolve(
        __dirname,
        '../api/src/schema/inventory.ts',
      ),
    },
  },
  test: {
    name: 'database-migration-pilet',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    passWithNoTests: true,
  },
}));
