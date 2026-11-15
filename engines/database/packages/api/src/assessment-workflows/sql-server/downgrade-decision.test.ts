/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { EDITION_DOWNGRADE_ERRORS, SqlServerAssessmentError } from './error';
import { downgradeEdition } from './downgrade-decision';

interface Overrides {
  currentEdition?: 'enterprise-edition' | 'standard-edition';
  isReadReplicaRequired?: boolean;
  rebuildingIndexesOnline?: boolean;
  isUpgradeTo2019OrNewerPlanned?: boolean;
  targetVersion?: number;
  sqlServerDatabaseFeatures?: string[];
  requiredVCPU?: number;
  requiredMemoryGiB?: number;
}

function run(overrides: Overrides = {}) {
  const eventTrail: string[] = [];
  const result = downgradeEdition(
    {
      currentEdition: overrides.currentEdition ?? 'enterprise-edition',
      isReadReplicaRequired: overrides.isReadReplicaRequired ?? false,
      rebuildingIndexesOnline: overrides.rebuildingIndexesOnline ?? false,
      isUpgradeTo2019OrNewerPlanned:
        overrides.isUpgradeTo2019OrNewerPlanned ?? false,
      targetVersion: overrides.targetVersion ?? 15,
      sqlServerDatabaseFeatures: overrides.sqlServerDatabaseFeatures ?? [],
      requiredVCPU: overrides.requiredVCPU ?? 2,
      requiredMemoryGiB: overrides.requiredMemoryGiB ?? 8,
    },
    eventTrail,
  );
  return { result, eventTrail };
}

describe('downgradeEdition', () => {
  it('downgrades to standard when no constraints apply', () => {
    const { result } = run();
    expect(result).toBe('standard-edition');
  });

  it('skips the workflow for non-enterprise editions', () => {
    const { result } = run({ currentEdition: 'standard-edition' });
    expect(result).toBe('standard-edition');
  });

  it('recommends enterprise when the requirements exceed standard limits', () => {
    const { result } = run({
      requiredVCPU: 64,
    });
    expect(result).toBe('enterprise-edition');
  });

  // Bug 1: an instance already on SQL 2019+ needs no upgrade plan, so an
  // enterprise-only feature must recommend staying on enterprise rather than
  // throwing the "contact specialist" error.
  describe('Bug 1: no false "contact specialist" for 2019+ targets', () => {
    it('recommends enterprise (no throw) when online rebuild index is used on a 2019 instance', () => {
      const { result } = run({
        targetVersion: 15,
        rebuildingIndexesOnline: true,
        isUpgradeTo2019OrNewerPlanned: false,
      });
      expect(result).toBe('enterprise-edition');
    });

    it('recommends enterprise when an enterprise feature is used on a 2022 instance', () => {
      const { result } = run({
        targetVersion: 16,
        sqlServerDatabaseFeatures: ['Resource Governor'],
        isUpgradeTo2019OrNewerPlanned: false,
      });
      expect(result).toBe('enterprise-edition');
    });

    it('still throws when enterprise features are used on a pre-2019 target with no upgrade plan', () => {
      expect(() =>
        run({
          targetVersion: 14,
          rebuildingIndexesOnline: true,
          isUpgradeTo2019OrNewerPlanned: false,
        }),
      ).toThrow(SqlServerAssessmentError);
      try {
        run({
          targetVersion: 14,
          rebuildingIndexesOnline: true,
          isUpgradeTo2019OrNewerPlanned: false,
        });
      } catch (e) {
        expect((e as SqlServerAssessmentError).code).toBe(
          EDITION_DOWNGRADE_ERRORS.ENTERPRISE_FEATURES_NO_UPGRADE_PLAN,
        );
      }
    });

    it('recommends enterprise on a pre-2019 target when an upgrade to 2019+ is planned', () => {
      const { result } = run({
        targetVersion: 14,
        rebuildingIndexesOnline: true,
        isUpgradeTo2019OrNewerPlanned: true,
      });
      expect(result).toBe('enterprise-edition');
    });
  });

  // Bug 2: Resource Governor (and other enterprise-only features) must block a
  // downgrade to standard edition.
  describe('Bug 2: enterprise-only features block downgrade to standard', () => {
    it('does not downgrade to standard when Resource Governor is in use', () => {
      const { result } = run({
        targetVersion: 15,
        sqlServerDatabaseFeatures: ['Resource Governor'],
      });
      expect(result).toBe('enterprise-edition');
    });
  });

  // Source HA topology is not an edition driver: RDS builds Multi-AZ itself and
  // offers it on enterprise, standard and web edition alike.
  describe('RDS-managed resiliency features do not drive the edition', () => {
    it.each([
      'Always On Availability Groups',
      'Contained Availability Groups',
      'Automatic read-write connection rerouting',
      'Mirrored backups',
    ])('downgrades to standard when the source uses %s', (feature) => {
      const { result } = run({
        targetVersion: 15,
        sqlServerDatabaseFeatures: [feature],
      });
      expect(result).toBe('standard-edition');
    });

    it('records the disregarded feature in the event trail', () => {
      const { eventTrail } = run({
        targetVersion: 15,
        sqlServerDatabaseFeatures: ['Always On Availability Groups'],
      });
      expect(
        eventTrail.some(
          (e) =>
            e.includes('Always On Availability Groups') &&
            e.includes('do not drive the edition decision'),
        ),
      ).toBe(true);
    });

    it('never throws the "no upgrade plan" error for a pre-2019 target', () => {
      const { result } = run({
        targetVersion: 14,
        isUpgradeTo2019OrNewerPlanned: false,
        sqlServerDatabaseFeatures: ['Always On Availability Groups'],
      });
      expect(result).toBe('standard-edition');
    });

    it('keeps enterprise when a read replica is required alongside Always On', () => {
      const { result } = run({
        targetVersion: 15,
        isReadReplicaRequired: true,
        sqlServerDatabaseFeatures: ['Always On Availability Groups'],
      });
      expect(result).toBe('enterprise-edition');
    });

    // Distributed AGs are the mechanism behind RDS read replicas, which are
    // Enterprise-only — so unlike the plain AG case this stays an EE driver.
    it('keeps enterprise for Distributed Availability Groups', () => {
      const { result } = run({
        targetVersion: 15,
        sqlServerDatabaseFeatures: ['Distributed Availability Groups'],
      });
      expect(result).toBe('enterprise-edition');
    });
  });
});
