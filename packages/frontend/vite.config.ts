/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import tsconfigPaths from 'vite-tsconfig-paths';
import { resolve } from 'path';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
/// <reference types='vitest' />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => ({
  mode: process.env.VITE_MODE || 'production',
  publicDir: resolve(__dirname, 'public'),
  define: {
    global: {},
    __MAT_PLATFORM_VERSION__: JSON.stringify(
      process.env.MAT_PLATFORM_VERSION ?? 'dev',
    ),
    __MAT_GIT_COMMIT_SHORT__: JSON.stringify(
      process.env.MAT_GIT_COMMIT_SHORT ?? '',
    ),
    __MAT_BUILD_TIMESTAMP__: JSON.stringify(
      process.env.MAT_BUILD_TIMESTAMP ?? '',
    ),
  },
  root: __dirname,
  cacheDir: '../../node_modules/.vite/packages/frontend',
  server: {
    port: 4200,
    host: 'localhost',
  },
  preview: {
    port: 4300,
    host: 'localhost',
  },
  plugins: [
    tanstackRouter({
      routesDirectory: resolve(__dirname, 'src/routes'),
      generatedRouteTree: resolve(__dirname, 'src/routeTree.gen.ts'),
      exclude: ['**/*.test.tsx', '**/*.test.ts'],
    }),
    react(),
    tsconfigPaths(),
  ],
  optimizeDeps: {
    include: ['xml-formatter'],
  },
  build: {
    outDir: '../../dist/packages/frontend',
    emptyOutDir: true,
    reportCompressedSize: true,
    commonjsOptions: {
      transformMixedEsModules: true,
    },
  },
  test: {
    name: '@mat/frontend',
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
