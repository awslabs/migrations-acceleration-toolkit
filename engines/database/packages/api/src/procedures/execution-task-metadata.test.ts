/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { appRouter } from '../router.js';
import { EXECUTION_TASK_METADATA } from './execution-task-metadata.js';

describe('EXECUTION_TASK_METADATA', () => {
  it('has a registered init procedure for every declared task', () => {
    const procedures = Object.keys(appRouter._def.procedures);

    for (const task of EXECUTION_TASK_METADATA) {
      expect(procedures, task.name).toContain(`execution.${task.name}.init`);
    }
  });
});
