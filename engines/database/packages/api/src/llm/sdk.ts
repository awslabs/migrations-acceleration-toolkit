/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Loads the Strands Agents SDK.
 *
 * The SDK is ESM-only and this package compiles to CommonJS. The production
 * bundle could `require()` it (Node 20.19+ supports require(esm)), but the
 * local dev server runs through `tsx`, whose CommonJS loader cannot resolve the
 * SDK's `import`-only sub-dependencies. A dynamic `import()` goes through the
 * ESM loader in both setups, so every SDK value is obtained through here.
 * Types are imported statically from the SDK as usual; they are erased at
 * compile time.
 */
export type StrandsSdk = typeof import('@strands-agents/sdk');

let sdk: Promise<StrandsSdk> | undefined;

export function loadSdk(): Promise<StrandsSdk> {
  if (!sdk) {
    sdk = import('@strands-agents/sdk');
  }
  return sdk;
}
