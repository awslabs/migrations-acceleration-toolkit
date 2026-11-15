/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { getCdkEngine } from './engine-profiles.js';

describe('getCdkEngine', () => {
  it('returns the non-CDB Standard Edition engine below version 21', () => {
    expect(getCdkEngine('standard-edition', 19, 'oracle')).toBe(
      'rds.DatabaseInstanceEngine.oracleSe2({ version: rds.OracleEngineVersion.VER_19 })',
    );
  });

  it('returns the non-CDB Enterprise Edition engine below version 21', () => {
    expect(getCdkEngine('enterprise-edition', 19, 'oracle')).toBe(
      'rds.DatabaseInstanceEngine.oracleEe({ version: rds.OracleEngineVersion.VER_19 })',
    );
  });

  it('returns the CDB Standard Edition engine at version 21 and above', () => {
    expect(getCdkEngine('standard-edition', 21, 'oracle')).toBe(
      'rds.DatabaseInstanceEngine.oracleSe2Cdb({ version: rds.OracleEngineVersion.VER_21 })',
    );
  });

  it('returns the CDB Enterprise Edition engine at version 21 and above', () => {
    expect(getCdkEngine('enterprise-edition', 21, 'oracle')).toBe(
      'rds.DatabaseInstanceEngine.oracleEeCdb({ version: rds.OracleEngineVersion.VER_21 })',
    );
  });

  it('returns the CDB engine for versions newer than 21', () => {
    expect(getCdkEngine('enterprise-edition', 23, 'oracle')).toBe(
      'rds.DatabaseInstanceEngine.oracleEeCdb({ version: rds.OracleEngineVersion.VER_23 })',
    );
  });

  it('returns the SQL Server Enterprise engine for a sqlserver source', () => {
    expect(getCdkEngine('enterprise-edition', 15, 'sqlserver')).toBe(
      'rds.DatabaseInstanceEngine.sqlServerEe({ version: rds.SqlServerEngineVersion.VER_15 })',
    );
  });

  it('returns the SQL Server Standard engine for a sqlserver source', () => {
    expect(getCdkEngine('standard-edition', 16, 'sqlserver')).toBe(
      'rds.DatabaseInstanceEngine.sqlServerSe({ version: rds.SqlServerEngineVersion.VER_16 })',
    );
  });

  it('does not apply the Oracle CDB rule to SQL Server versions >= 21', () => {
    expect(getCdkEngine('enterprise-edition', 22, 'sqlserver')).toBe(
      'rds.DatabaseInstanceEngine.sqlServerEe({ version: rds.SqlServerEngineVersion.VER_22 })',
    );
  });
});
