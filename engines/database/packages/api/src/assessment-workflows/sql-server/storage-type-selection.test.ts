/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { SqlServerUtilisationMetrics } from '../types';
import { selectStorageType } from './sizing-rds';

/**
 * gp3 vs io2 selection reflects the June 2026 RDS for SQL Server gp3 limit
 * increase: a single gp3 volume now scales to 80,000 IOPS / 2,000 MiB/s (up
 * from 16,000 / 1,000). io2 is only selected above those per-volume limits, or
 * when the IOPS demand exceeds gp3's 500 IOPS/GiB ratio for the volume size.
 * https://aws.amazon.com/about-aws/whats-new/2026/06/rds-sqlserver-increases-gp3-limits/
 *
 * Note: requirements are computed with a 0.9 headroom factor, so raw metric
 * values below map to `raw * 0.9` when compared against the limits.
 */
function metrics(
  iopsMax: number,
  throughputMax: number,
): SqlServerUtilisationMetrics {
  return {
    vCPUCount: 8,
    totalMemory: 64,
    metrics: {
      iops: { max: iopsMax, min: 0 },
      maxThroughput: throughputMax,
    },
  };
}

// A storage size large enough that the 500 IOPS/GiB ratio never binds for the
// IOPS values used in the absolute-limit tests (200,000 GiB → 100M IOPS cap).
const AMPLE_GIB = 200_000;

describe('SQL Server selectStorageType — gp3 limit increase (June 2026)', () => {
  it('defaults to gp3 when there are no IOPS/throughput metrics', () => {
    expect(selectStorageType(metrics(0, 0), 100, [])).toBe('gp3');
  });

  it('selects gp3 for IOPS/throughput that would have needed io2 under the OLD limits', () => {
    // 20,000 IOPS × 0.9 = 18,000 and 1,500 MiB/s × 0.9 = 1,350 — both above
    // the old 16,000 / 1,000 gp3 limits but well within the new 80,000 / 2,000.
    // Size ample so the ratio does not bind.
    expect(selectStorageType(metrics(20_000, 1_500), AMPLE_GIB, [])).toBe(
      'gp3',
    );
  });

  it('selects gp3 right at the new per-volume limits', () => {
    // 80,000 / 0.9 and 2,000 / 0.9 chosen so the computed requirement lands
    // exactly on the limit (not above it).
    const iopsRaw = 80_000 / 0.9;
    const throughputRaw = 2_000 / 0.9;
    expect(
      selectStorageType(metrics(iopsRaw, throughputRaw), AMPLE_GIB, []),
    ).toBe('gp3');
  });

  it('selects io2 when IOPS exceeds the new gp3 per-volume limit', () => {
    // 100,000 × 0.9 = 90,000 IOPS, above the 80,000 gp3 limit.
    expect(selectStorageType(metrics(100_000, 500), AMPLE_GIB, [])).toBe('io2');
  });

  it('selects io2 when throughput exceeds the new gp3 per-volume limit', () => {
    // 3,000 × 0.9 = 2,700 MiB/s, above the 2,000 gp3 limit.
    expect(selectStorageType(metrics(5_000, 3_000), AMPLE_GIB, [])).toBe('io2');
  });

  describe('gp3 500 IOPS/GiB ratio', () => {
    it('selects io2 for a small volume whose IOPS exceeds 500/GiB even though absolute IOPS is under the gp3 limit', () => {
      // 100 GiB volume → gp3 caps at 100 × 500 = 50,000 IOPS.
      // 60,000 × 0.9 = 54,000 required IOPS: over the 50,000 ratio cap but
      // still under the 80,000 absolute per-volume limit.
      expect(selectStorageType(metrics(60_000, 500), 100, [])).toBe('io2');
    });

    it('selects gp3 for the same IOPS when the volume is large enough to satisfy the ratio', () => {
      // 54,000 required IOPS needs at least 54,000 / 500 = 108 GiB. A 200 GiB
      // volume (100,000 IOPS cap) satisfies the ratio and stays under 80,000.
      expect(selectStorageType(metrics(60_000, 500), 200, [])).toBe('gp3');
    });

    it('selects gp3 right at the 500 IOPS/GiB boundary', () => {
      // 20 GiB → 10,000 IOPS cap. 10,000 / 0.9 raw IOPS lands the requirement
      // exactly on 10,000 (== cap, not above it).
      expect(selectStorageType(metrics(10_000 / 0.9, 0), 20, [])).toBe('gp3');
    });
  });

  // RDS Custom for SQL Server did NOT get the June 2026 gp3 increase and does
  // not support additional storage volumes, so its single gp3 volume is still
  // capped at 16,000 IOPS / 1,000 MiB/s per instance. The crossover to io2 must
  // use those lower limits when the target is RDS Custom, otherwise a Custom
  // workload above 16k IOPS is (wrongly) left on gp3 and no orderable Custom
  // gp3 class can serve it.
  describe('RDS Custom lower gp3 limits', () => {
    it('selects io2 for IOPS above the RDS Custom gp3 limit that regular RDS would keep on gp3', () => {
      // 20,000 × 0.9 = 18,000 IOPS: above the 16,000 RDS Custom gp3 cap but
      // below the 80,000 regular-RDS cap. Regular RDS stays gp3 (asserted
      // above); RDS Custom must switch to io2.
      expect(selectStorageType(metrics(20_000, 500), AMPLE_GIB, [], true)).toBe(
        'io2',
      );
    });

    it('selects io2 for throughput above the RDS Custom gp3 limit', () => {
      // 1,500 × 0.9 = 1,350 MiB/s: above the 1,000 RDS Custom cap, below the
      // 2,000 regular cap.
      expect(
        selectStorageType(metrics(5_000, 1_500), AMPLE_GIB, [], true),
      ).toBe('io2');
    });

    it('still selects gp3 for an RDS Custom workload within the lower limits', () => {
      // 10,000 × 0.9 = 9,000 IOPS, 800 × 0.9 = 720 MiB/s — both under the
      // RDS Custom 16,000 / 1,000 caps.
      expect(selectStorageType(metrics(10_000, 800), AMPLE_GIB, [], true)).toBe(
        'gp3',
      );
    });

    it('reproduces the edge_case_sizing Developer/RDS-Custom row (≈51.5k IOPS → io2)', () => {
      // 57,287 × 0.9 = 51,558 IOPS: well above the 16,000 RDS Custom gp3 cap.
      // Under the buggy behaviour this stayed gp3 (< 80,000) and every Custom
      // gp3 class was filtered out, ending the workflow with no instance.
      expect(selectStorageType(metrics(57_287, 472), AMPLE_GIB, [], true)).toBe(
        'io2',
      );
    });
  });
});
