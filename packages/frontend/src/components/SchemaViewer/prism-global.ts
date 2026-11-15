/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * `@stoplight/mosaic-code-viewer` (pulled in by the JSON Schema viewer) loads
 * extra PrismJS language grammars via `require('prismjs/components/...')`,
 * which reference a bare `Prism` global. In the bundled Piral pilet that
 * global isn't established before the module evaluates, so the chunk throws
 * `ReferenceError: Prism is not defined`. Importing `prismjs` here registers
 * `globalThis.Prism` first; the import must run before any Stoplight code.
 */
import Prism from 'prismjs';

const globalScope = globalThis as unknown as { Prism?: unknown };
if (!globalScope.Prism) {
  globalScope.Prism = Prism;
}

export {};
