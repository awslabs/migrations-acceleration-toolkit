/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { appRouter } from '../router.js';
import { createMatRoutes } from './mat.js';

describe('MAT routes', () => {
  it("build the OpenAPI spec of every procedure's schemas, as the engine does at startup", () => {
    expect(() => createMatRoutes({ router: appRouter })).not.toThrow();
  });
});
