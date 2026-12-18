/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  ADD_REQUIRED_CONTEXT,
  migrationStacksDeletionCommands,
} from './migration-stacks.js';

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

/**
 * The generated README has a Required CDK context section only with a MAT
 * worker or an EC2 target, so on most projects the old wording pointed at a
 * heading that does not exist. The Optional section beside it holds the
 * Client VPN values, which the database stack's redeploy does not take.
 */
describe('ADD_REQUIRED_CONTEXT', () => {
  it('says the Required section may be absent and the VPN values are not needed', () => {
    expect(ADD_REQUIRED_CONTEXT).toContain('**Required CDK context**');
    expect(ADD_REQUIRED_CONTEXT).toContain('if it has that section');
    expect(ADD_REQUIRED_CONTEXT).toContain('**Optional CDK context**');
    expect(ADD_REQUIRED_CONTEXT).toContain('are not needed');
  });
});
