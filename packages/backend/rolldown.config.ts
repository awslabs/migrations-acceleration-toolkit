/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'rolldown';

const disableTreeShake = (patterns: RegExp[]) => ({
  name: 'disable-treeshake',
  transform: (code: any, id: string) => {
    if (patterns.some((p) => p.test(id))) {
      return { code, map: null, moduleSideEffects: 'no-treeshake' };
    }
    return null;
  },
});

export default defineConfig([
  {
    tsconfig: 'tsconfig.lib.json',
    input: 'src/server.ts',
    output: {
      file: '../../dist/packages/backend/bundle/index.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    // `.sql` migration files are inlined as strings at build time, so nothing
    // is read from disk at runtime. vite.config.ts mirrors this for vitest.
    moduleTypes: { '.sql': 'text' },
    external: ['cpu-features', 'vm2', 'better-sqlite3'],
    plugins: [disableTreeShake([/@aws-sdk\/.*/])],
  },
  {
    tsconfig: 'tsconfig.lib.json',
    input: '../mcp-servers/src/migrations/http.ts',
    output: {
      file: '../../dist/packages/backend/bundle/mcp.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    // `.sql` migration files are inlined as strings at build time, so nothing
    // is read from disk at runtime. vite.config.ts mirrors this for vitest.
    moduleTypes: { '.sql': 'text' },
    external: ['cpu-features', 'vm2', 'better-sqlite3'],
    plugins: [disableTreeShake([/@aws-sdk\/.*/])],
  },
]);
