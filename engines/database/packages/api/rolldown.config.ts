/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { defineConfig } from 'rolldown';

export default defineConfig([
  {
    tsconfig: 'tsconfig.lib.json',
    input: 'src/server.ts',
    output: {
      file: '../../dist/api/bundle/index.js',
      format: 'cjs',
      inlineDynamicImports: true,
    },
    platform: 'node',
    // The Strands SDK is ESM-only and loaded with a dynamic import (see
    // src/llm/sdk.ts). zod stays external too, so the app uses the installed
    // copy the SDK's peer range was resolved against instead of an inlined one.
    // The SDK still gets zod's ESM entry while this CJS bundle gets its CJS
    // entry (two module instances); zod 4 is designed for that (instanceof is
    // implemented via `_zod` traits), verified end to end against Bedrock in
    // .claude/tasks/db-engine-byo-llm/zod-cjs-esm-split-probe.cjs.
    external: [
      /@aws-sdk\/.*/,
      /better-sqlite3/,
      /archiver/,
      /@strands-agents\/sdk/,
      /^zod$/,
    ],
  },
]);
