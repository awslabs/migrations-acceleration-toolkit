/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'vitest/config';
import { tmpdir } from 'os';
import { join } from 'path';

// GritQL caches its standard library at process.env.GRIT_GLOBAL_DIR.
// In unit tests the nx Tree has a virtual root ('/virtual') that is read-only,
// so set the cache to a real writable temp dir before any test runs.
process.env.GRIT_GLOBAL_DIR ??= join(tmpdir(), 'mat-nx-plugin-grit');

export default defineConfig(() => ({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/tools/nx-plugin',
  test: {
    name: '@mat/nx-plugin',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: './test-output/vitest/coverage',
      provider: 'v8' as const,
    },
    passWithNoTests: true,
    // generator.spec.ts scaffolds a whole engine in beforeAll. On a CI runner
    // that is also running the other projects' tests, that took longer than
    // vitest's default 10 s hook timeout and the whole file was skipped.
    hookTimeout: 60_000,
  },
}));
