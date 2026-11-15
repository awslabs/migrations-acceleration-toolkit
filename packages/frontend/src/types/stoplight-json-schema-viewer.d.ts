/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * `@stoplight/json-schema-viewer` ships declarations at its package root
 * (`index.d.ts`) but its `package.json` `exports` map omits a `types`
 * condition and `typings` points at a non-existent `src/`, so `bundler`
 * module resolution can't discover them. Declare the surface we consume.
 */
declare module '@stoplight/json-schema-viewer' {
  import type { FunctionComponent } from 'react';
  import type { JSONSchema4, JSONSchema6, JSONSchema7 } from 'json-schema';

  export type JSONSchema = JSONSchema4 | JSONSchema6 | JSONSchema7;
  export type ViewMode = 'read' | 'write' | 'standalone';

  export interface JsonSchemaViewerProps {
    schema: JSONSchema;
    viewMode?: ViewMode;
    emptyText?: string;
    className?: string;
    defaultExpandedDepth?: number;
    hideExamples?: boolean;
    maxHeight?: number;
    renderRootTreeLines?: boolean;
    disableCrumbs?: boolean;
  }

  export const JsonSchemaViewer: FunctionComponent<JsonSchemaViewerProps>;
}
