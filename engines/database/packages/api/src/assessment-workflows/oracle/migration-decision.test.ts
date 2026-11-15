/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  migrationDecision,
  type MigrationDecisionInput,
} from './migration-decision';

/**
 * Baseline input representing an eligible enterprise → enterprise upgrade with
 * minimal-downtime required, all tables keyed, and > 1 TB of storage. Each test
 * overrides only the fields relevant to the branch under test.
 */
const baseInput: MigrationDecisionInput = {
  minimalCutoverDowntimeRequired: true,
  preferGoldenGate: false,
  tableWithoutPk: 0,
  allTablesHavePk: true,
  allocatedStorage: 2000,
  storageUsed: 500,
  databaseEdition: 'enterprise-edition',
  targetEdition: 'enterprise-edition',
  sourceVersion: 12,
  targetVersion: 19,
  sourcePlatform: 'linux',
  featureUsage: [],
};

function decide(overrides: Partial<MigrationDecisionInput>) {
  const trail: string[] = [];
  const result = migrationDecision({ ...baseInput, ...overrides }, trail);
  return { result, trail };
}

describe('migrationDecision (Oracle)', () => {
  it('returns oracle-data-pump when minimal cutover downtime is not required', () => {
    const { result } = decide({ minimalCutoverDowntimeRequired: false });
    expect(result).toBe('oracle-data-pump');
  });

  describe('GoldenGate path', () => {
    it('chooses GoldenGate when preferred and all tables have a primary key', () => {
      const { result } = decide({
        preferGoldenGate: true,
        tableWithoutPk: 0,
        allTablesHavePk: true,
      });
      expect(result).toBe('oracle-data-pump-and-golden-gate');
    });

    it('skips GoldenGate when not preferred, falling through to XTTS', () => {
      // Not preferred but XTTS-eligible with > 1 TB storage.
      const { result, trail } = decide({ preferGoldenGate: false });
      expect(result).toBe('xtts');
      expect(trail.some((t) => t.includes('Golden Gate not preferred'))).toBe(
        true,
      );
    });

    it('skips GoldenGate when a table lacks a primary key even if preferred', () => {
      const { result, trail } = decide({
        preferGoldenGate: true,
        tableWithoutPk: 3,
        allTablesHavePk: false,
      });
      expect(result).not.toBe('oracle-data-pump-and-golden-gate');
      expect(
        trail.some((t) => t.includes('table(s) without primary key')),
      ).toBe(true);
    });
  });

  describe('XTTS path', () => {
    it('chooses XTTS for an eligible EE→EE upgrade over 1 TB', () => {
      const { result } = decide({});
      expect(result).toBe('xtts');
    });

    it('does not choose XTTS when storage is at or below 1 TB', () => {
      // 512 + 256 = 768 GB ≤ 1024; but tables are keyed so DMS is eligible.
      const { result, trail } = decide({
        allocatedStorage: 512,
        storageUsed: 256,
      });
      expect(result).toBe('oracle-data-pump-and-aws-dms');
      expect(
        trail.some((t) => t.includes('does not exceed 1TB threshold')),
      ).toBe(true);
    });

    it('rejects XTTS for a standard-edition source', () => {
      const { result, trail } = decide({ databaseEdition: 'standard-edition' });
      expect(result).not.toBe('xtts');
      expect(trail.some((t) => t.includes('requires enterprise-edition'))).toBe(
        true,
      );
    });

    it('rejects XTTS for a standard-edition target', () => {
      const { result, trail } = decide({ targetEdition: 'standard-edition' });
      expect(result).not.toBe('xtts');
      expect(
        trail.some((t) => t.includes('target edition is standard-edition')),
      ).toBe(true);
    });

    it('rejects XTTS when the source version is 11 or below', () => {
      const { result, trail } = decide({
        sourceVersion: 11,
        targetVersion: 19,
      });
      expect(result).not.toBe('xtts');
      expect(trail.some((t) => t.includes('requires > 11'))).toBe(true);
    });

    it('rejects XTTS for a Windows source platform', () => {
      const { result, trail } = decide({ sourcePlatform: 'windows' });
      expect(result).not.toBe('xtts');
      expect(trail.some((t) => t.includes('source platform is Windows'))).toBe(
        true,
      );
    });

    it('rejects XTTS when the target version is not newer than the source', () => {
      const { result, trail } = decide({
        sourceVersion: 19,
        targetVersion: 12,
      });
      expect(result).not.toBe('xtts');
      expect(trail.some((t) => t.includes('must be newer'))).toBe(true);
    });

    it('rejects XTTS when TDE is in use', () => {
      const { result, trail } = decide({ featureUsage: ['tde'] });
      expect(result).not.toBe('xtts');
      expect(trail.some((t) => t.includes('TDE feature is in use'))).toBe(true);
    });

    it('returns XTTS via the no-reasons fallback when versions are equal and over 1 TB', () => {
      // Equal versions make isXttsEligible false (it needs a strictly newer
      // target), yet getXttsIneligibilityReasons only flags a strictly-older
      // target, so no ineligibility reason is recorded. With storage over 1 TB
      // there is likewise no storage reason, so xttsReasons is empty and the
      // decision falls through to the `else return 'xtts'` branch.
      const { result } = decide({ sourceVersion: 19, targetVersion: 19 });
      expect(result).toBe('xtts');
    });
  });

  describe('DMS path', () => {
    it('chooses DMS when XTTS is ineligible but all tables have a primary key', () => {
      // Standard edition rules out XTTS; keyed tables make DMS eligible.
      const { result } = decide({
        databaseEdition: 'standard-edition',
        allTablesHavePk: true,
        tableWithoutPk: 0,
      });
      expect(result).toBe('oracle-data-pump-and-aws-dms');
    });

    it('keeps DataPump + DMS CDC, migrated manually, when tables lack a primary key', () => {
      // Not GoldenGate-eligible (no PK), not XTTS-eligible (standard edition),
      // and DMS cannot replicate the keyless tables: minimal downtime is still
      // met with DMS, and Data Migration Settings forces Hybrid to No.
      const { result, trail } = decide({
        databaseEdition: 'standard-edition',
        allTablesHavePk: false,
        tableWithoutPk: 5,
      });
      expect(result).toBe('oracle-data-pump-and-aws-dms');
      expect(trail.some((t) => t.includes('migrated manually'))).toBe(true);
    });
  });

  describe('Q1 time-estimation (DMS-eligible branch)', () => {
    // Standard edition + keyed tables: rules out XTTS, DMS-eligible — puts
    // every case in this describe block inside the isDMSEligible() branch.
    const dmsEligibleBase: Partial<MigrationDecisionInput> = {
      databaseEdition: 'standard-edition',
      allTablesHavePk: true,
      tableWithoutPk: 0,
    };

    it('preserves pre-Q1 behavior (always Path B) when dumpSizeGb/cutoverWindowMinutes are omitted', () => {
      const { result } = decide(dmsEligibleBase);
      expect(result).toBe('oracle-data-pump-and-aws-dms');
    });

    it('chooses Path A when the DataPump-only estimate fits within the cutover window', () => {
      // 10 GB dump: export=5min, s3=2min, import=5min, +30min buffer = 42min.
      const { result, trail } = decide({
        ...dmsEligibleBase,
        dumpSizeGb: 10,
        cutoverWindowMinutes: 120,
      });
      expect(result).toBe('oracle-data-pump');
      expect(
        trail.some((t) => t.includes('fits within the cutover window')),
      ).toBe(true);
    });

    it('chooses Path B when the DataPump-only estimate exceeds the cutover window', () => {
      // 10000 GB dump: export=5000min, well beyond any reasonable window.
      const { result, trail } = decide({
        ...dmsEligibleBase,
        dumpSizeGb: 10000,
        cutoverWindowMinutes: 60,
      });
      expect(result).toBe('oracle-data-pump-and-aws-dms');
      expect(trail.some((t) => t.includes('exceeds the cutover window'))).toBe(
        true,
      );
    });

    it('does not estimate the cutover window when tables lack a primary key', () => {
      // The window decides between Path A and Path B only when DMS can run
      // automatically; a keyless database stays on DataPump + DMS CDC.
      const { result, trail } = decide({
        databaseEdition: 'standard-edition',
        allTablesHavePk: false,
        tableWithoutPk: 5,
        dumpSizeGb: 10,
        cutoverWindowMinutes: 120,
      });
      expect(result).toBe('oracle-data-pump-and-aws-dms');
      expect(trail.some((t) => t.includes('Q1 time estimate'))).toBe(false);
    });
  });
});
