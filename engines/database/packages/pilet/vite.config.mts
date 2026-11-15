/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/// <reference types='vitest' />
import { defineConfig } from 'vite';
import cssInjectedByJsPlugin from 'vite-plugin-css-injected-by-js';

export default defineConfig(() => ({
  root: import.meta.dirname,
  plugins: [
    // Inline CSS into the JS bundle so it gets injected when the pilet loads.
    // Without this, the pilet's style.css is extracted as a separate file
    // that the Piral shell doesn't automatically load.
    cssInjectedByJsPlugin({
      // Ensure CSS is injected into pilet.js, not tslib.js or other shared chunks
      jsAssetsFilterFunction: (outputChunk) =>
        outputChunk.fileName === 'pilet.js',
    }),
  ],
  build: {
    // Ensure single file output (no code splitting)
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // Prevent code splitting - inline all chunks
        inlineDynamicImports: true,
        manualChunks: undefined,
      },
    },
  },
  // Uncomment this if you are using workers.
  // worker: {
  //  plugins: [],
  // },
  test: {
    name: '@mat/engine-database-ui',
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
  },
}));
