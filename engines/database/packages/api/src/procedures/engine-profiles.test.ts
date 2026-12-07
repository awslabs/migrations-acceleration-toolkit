/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { getCdkEngine } from './engine-profiles.js';

describe('getCdkEngine', () => {
  it.each([
    ['oracle', 'standard-edition', 19, 'oracleSe2'],
    ['oracle', 'enterprise-edition', 19, 'oracleEe'],
    ['oracle', 'standard-edition', 21, 'oracleSe2Cdb'],
    ['oracle', 'enterprise-edition', 21, 'oracleEeCdb'],
    ['sqlserver', 'standard-edition', 16, 'sqlServerSe'],
    ['sqlserver', 'web-edition', 16, 'sqlServerWeb'],
    ['sqlserver', 'enterprise-edition', 16, 'sqlServerEe'],
  ] as const)(
    'builds a %s %s %i source on %s',
    (engine, edition, version, factory) => {
      expect(getCdkEngine(edition, version, engine)).toContain(`.${factory}(`);
    },
  );

  it.each([
    ['oracle', 23, "'23'"],
    ['sqlserver', 17, "'17.00'"],
  ] as const)(
    'names %s %i, which CDK has no constant for, as %s',
    (engine, version, cdkVersion) => {
      expect(getCdkEngine('enterprise-edition', version, engine)).toContain(
        cdkVersion,
      );
    },
  );
});
