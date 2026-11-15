/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { migrationStacksDeletionCommands } from './migration-stacks.js';

const STACKS = { withSyncStack: true };

describe('migrationStacksDeletionCommands', () => {
  it('refuses a region or project name that would break the commands', () => {
    expect(() =>
      migrationStacksDeletionCommands('sql1', 'us-east-1; rm -rf ~', STACKS),
    ).toThrow('region "us-east-1; rm -rf ~"');
    expect(() =>
      migrationStacksDeletionCommands('$(touch x)', 'us-east-1', STACKS),
    ).toThrow('projectName "$(touch x)"');
  });
});
