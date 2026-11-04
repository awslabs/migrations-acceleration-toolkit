/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The Deploy Infrastructure guidance is one Oracle runbook, handed to both
 * engines. For SQL Server that made it actively wrong rather than merely
 * generic: it told the reviewer to have "Oracle licenses available (BYOL) if
 * deploying to RDS BYOL", and RDS for SQL Server offers no BYOL at all. These
 * assert the SQL Server differences are stated up front, and that the Oracle
 * guidance itself is untouched.
 */
import { describe, expect, it } from 'vitest';

import { deployInfrastructureGuidance } from './deploy-infrastructure.js';

describe('deployInfrastructureGuidance', () => {
  const sqlserver = deployInfrastructureGuidance('sqlserver');
  const oracle = deployInfrastructureGuidance('oracle');

  it('corrects the licence model for SQL Server before the Oracle runbook', () => {
    expect(sqlserver).toContain('Amazon RDS for SQL Server has no BYOL');
    expect(sqlserver).toContain('Bring Your Own Media');
    // And says so *before* the runbook that contradicts it.
    expect(sqlserver.indexOf('has no BYOL')).toBeLessThan(
      sqlserver.indexOf('RDS BYOL / RDS Custom / EC2'),
    );
  });

  it('names the SQL Server port and the Oracle arithmetic that does not apply', () => {
    expect(sqlserver).toContain('**1433**, not 1521');
    expect(sqlserver).toContain('no Core Factor Table');
  });

  it('warns that BYOM has an account prerequisite', () => {
    // The preamble says this section overrides the runbook, so a reviewer acts
    // on it. Eligibility is read from published pricing; the orderable-options
    // API reports no BYOM option until the account completes the own-media
    // prerequisite, so "recommended" does not yet mean "creatable here".
    expect(sqlserver).toContain('BYOM has an account prerequisite');
    expect(sqlserver).toContain('DescribeOrderableDBInstanceOptions');
    expect(sqlserver).toContain('RDS Custom for SQL Server, where');
  });

  it('records that BYOM still carries the Windows licence fee', () => {
    // The one part of a BYOM bill that is still a per-vCPU licence charge; the
    // assessment's cost model is built on it, so the runbook must not imply
    // BYOM is licence-free.
    expect(sqlserver).toContain('per-vCPU **Windows** licence fee');
  });

  it('leaves the Oracle guidance as it was', () => {
    expect(oracle).toMatch(/^# Deploy Infrastructure\n/);
    expect(oracle).not.toContain('SQL Server');
    // The SQL Server text is the Oracle runbook plus a preamble, not a fork of
    // it — the shared CDK steps must not drift between the two.
    expect(sqlserver.endsWith(oracle)).toBe(true);
  });
});
