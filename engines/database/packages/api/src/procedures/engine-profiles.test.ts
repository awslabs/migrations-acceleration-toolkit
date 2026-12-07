/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { getCdkEngine } from './engine-profiles.js';

describe('getCdkEngine', () => {
  it.each([
    ['standard-edition', 19, 'oracleSe2'],
    ['enterprise-edition', 19, 'oracleEe'],
    ['standard-edition', 21, 'oracleSe2Cdb'],
    ['enterprise-edition', 21, 'oracleEeCdb'],
    ['enterprise-edition', 23, 'oracleEeCdb'],
  ])(
    'builds an Oracle %s %i source on the %s engine',
    (edition, version, factory) => {
      expect(getCdkEngine(edition, version, 'oracle')).toBe(
        `rds.DatabaseInstanceEngine.${factory}({ version: rds.OracleEngineVersion.of('${version}', '${version}') })`,
      );
    },
  );

  it.each([
    ['enterprise-edition', 15, 'sqlServerEe', '15.00'],
    ['standard-edition', 16, 'sqlServerSe', '16.00'],
    ['enterprise-edition', 17, 'sqlServerEe', '17.00'],
  ])(
    'builds a SQL Server %s %i source on the %s engine',
    (edition, version, factory, major) => {
      expect(getCdkEngine(edition, version, 'sqlserver')).toBe(
        `rds.DatabaseInstanceEngine.${factory}({ version: rds.SqlServerEngineVersion.of('${major}', '${major}') })`,
      );
    },
  );
});
