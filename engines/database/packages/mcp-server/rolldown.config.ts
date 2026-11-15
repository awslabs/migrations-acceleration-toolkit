/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'rolldown';
import path from 'node:path';

export default defineConfig([
  {
    tsconfig: 'tsconfig.lib.json',
    input: 'src/mcp-server/http.ts',
    output: {
      file: '../../dist/mcp-server/bundle/index.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    external: [/@aws-sdk\/.*/, /better-sqlite3/, /archiver/],
    resolve: {
      alias: {
        '@mat/engine-database-api': path.resolve(
          __dirname,
          '../api/src/index.ts',
        ),
      },
    },
  },
]);
