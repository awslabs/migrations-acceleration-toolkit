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
      file: '../../dist/packages/strands-agent/bundle/index.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    plugins: [disableTreeShake([/@aws-sdk\/.*/])],
  },
  {
    tsconfig: 'tsconfig.lib.json',
    input: 'src/mcp-http.ts',
    output: {
      file: '../../dist/packages/strands-agent/bundle/mcp.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    plugins: [disableTreeShake([/@aws-sdk\/.*/])],
  },
]);
