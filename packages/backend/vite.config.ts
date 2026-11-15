/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';

/**
 * Migrations are authored as `.sql` files and imported as strings. The bundle
 * does this with `moduleTypes: { '.sql': 'text' }` in rolldown.config.ts; vitest
 * goes through vite instead, which has no `.sql` loader. Vite's own `?raw` suffix
 * would work here but rolldown rejects that specifier, so the import stays plain
 * and this mirrors rolldown's behaviour. Keep the two in step.
 */
const sqlAsText = {
  name: 'sql-as-text',
  transform(code: string, id: string) {
    if (!id.endsWith('.sql')) return null;
    return { code: `export default ${JSON.stringify(code)};`, map: null };
  },
};

export default defineConfig(() => ({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/packages/backend',
  // Resolve workspace path aliases (`:mat/common`, `:mat/orchestrator`, …) so
  // tests can import modules that depend on them.
  plugins: [tsconfigPaths(), sqlAsText],
  // Uncomment this if you are using workers.
  // worker: {
  //  plugins: [ nxViteTsPaths() ],
  // },
  test: {
    name: '@mat/backend',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: './test-output/vitest/coverage',
      provider: 'v8' as const,
    },
    passWithNoTests: true,
  },
}));
