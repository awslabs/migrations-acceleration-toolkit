/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * SQL Server deploys are handed a licensing section ahead of their runbook.
 *
 * The runbook covers how to deploy; it says nothing about which licence is
 * being deployed, and the Oracle runbook that SQL Server used to be handed got
 * that actively wrong — it told the reviewer to have "Oracle licenses available
 * (BYOL) if deploying to RDS BYOL", and RDS for SQL Server offers no BYOL at
 * all. These assert the BYOM facts a reviewer acts on are stated.
 */
import { describe, expect, it } from 'vitest';

import { SQLSERVER_DEPLOY_LICENSING } from './deploy-infrastructure.js';

describe('SQL Server deploy licensing guidance', () => {
  it('states that RDS for SQL Server has no BYOL, and names the two models', () => {
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'Amazon RDS for SQL Server has no BYOL',
    );
    expect(SQLSERVER_DEPLOY_LICENSING).toContain('License Included');
    expect(SQLSERVER_DEPLOY_LICENSING).toContain('Bring Your Own Media');
  });

  it('warns that BYOM has an account prerequisite', () => {
    // Eligibility is read from published pricing; the orderable-options API
    // reports no BYOM option until the account completes the own-media
    // prerequisite, so "recommended" does not yet mean "creatable here".
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'BYOM has an account prerequisite',
    );
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'DescribeOrderableDBInstanceOptions',
    );
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'RDS Custom for SQL Server, where',
    );
  });

  it('records that BYOM still carries the Windows licence fee', () => {
    // The one part of a BYOM bill that is still a per-vCPU licence charge; the
    // assessment's cost model is built on it, so the guidance must not imply
    // BYOM is licence-free.
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'per-vCPU **Windows** licence fee',
    );
  });

  it('marks Developer Edition as non-production', () => {
    expect(SQLSERVER_DEPLOY_LICENSING).toContain(
      'not licensed for production use',
    );
  });

  it('is a preamble, so the runbook it precedes follows it whole', () => {
    // Prepended rather than interleaved: the SQL Server runbook is built
    // elsewhere and must not drift because of this section.
    expect(SQLSERVER_DEPLOY_LICENSING).toMatch(
      /^# Deploy Infrastructure — SQL Server\n/,
    );
    expect(SQLSERVER_DEPLOY_LICENSING.endsWith('---\n\n')).toBe(true);
  });
});
