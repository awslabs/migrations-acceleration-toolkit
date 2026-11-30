/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ─── Mock the EC2 client ───────────────────────────────────────────────────────
// validateRegions makes a single DescribeRegions call; we capture the command
// the client is asked to send and return a canned set of regions.

const mockSend = vi.fn();

vi.mock('@aws-sdk/client-ec2', () => ({
  EC2Client: vi.fn().mockImplementation(function () {
    return { send: mockSend };
  }),
  DescribeRegionsCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeRegions', input };
  }),
}));

import {
  validateRegions,
  listRegionStatuses,
  REGION_VALIDATION_ERRORS,
  __resetRegionStatusCacheForTests,
} from './region-validation.js';

/** Canned DescribeRegions response covering the three opt-in states. */
const REGIONS_RESPONSE = {
  Regions: [
    { RegionName: 'us-east-1', OptInStatus: 'opt-in-not-required' },
    { RegionName: 'eu-west-1', OptInStatus: 'opt-in-not-required' },
    { RegionName: 'eu-south-2', OptInStatus: 'opted-in' },
    { RegionName: 'ap-east-2', OptInStatus: 'not-opted-in' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue(REGIONS_RESPONSE);
  // The region statuses are cached module-wide; clear between tests so each
  // starts from a cold cache.
  __resetRegionStatusCacheForTests();
});

describe('validateRegions', () => {
  it('returns no errors for always-on and opted-in regions', async () => {
    const errors = await validateRegions(['us-east-1', 'eu-south-2']);
    expect(errors.size).toBe(0);
  });

  it('flags a real but not-opted-in region as REGION_NOT_ENABLED', async () => {
    const errors = await validateRegions(['ap-east-2']);
    expect(errors.get('ap-east-2')?.code).toBe(
      REGION_VALIDATION_ERRORS.REGION_NOT_ENABLED,
    );
    expect(errors.get('ap-east-2')?.message).toContain('ap-east-2');
  });

  it('flags an unknown region as REGION_INVALID', async () => {
    const errors = await validateRegions(['us-east-11']);
    expect(errors.get('us-east-11')?.code).toBe(
      REGION_VALIDATION_ERRORS.REGION_INVALID,
    );
    expect(errors.get('us-east-11')?.message).toContain('us-east-11');
  });

  it('produces error codes the assessment BPMN routes to review-issues', async () => {
    const errors = await validateRegions(['ap-east-2', 'us-east-11']);
    for (const { code } of errors.values()) {
      expect(code).toMatch(
        /^(TARGET_SELECTION_|SIZING_|MIGRATION_DECISION_|ASSESSMENT_INCOMPLETE|UNKNOWN_ERROR)/,
      );
    }
  });

  it('dedupes regions and queries DescribeRegions only once', async () => {
    await validateRegions(['ap-east-2', 'ap-east-2', 'us-east-1']);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('ignores empty / nullish region values', async () => {
    const errors = await validateRegions([undefined, null, '']);
    expect(errors.size).toBe(0);
  });

  it('skips the API call entirely when there are no regions to validate', async () => {
    const errors = await validateRegions([]);
    expect(errors.size).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('requests all regions (including not-opted-in) so typos are distinguishable', async () => {
    await validateRegions(['ap-east-2']);
    const command = mockSend.mock.calls[0][0];
    expect(command.input).toEqual({ AllRegions: true });
  });
});

describe('listRegionStatuses', () => {
  it('returns every region with usability + opt-in status, sorted', async () => {
    const statuses = await listRegionStatuses();
    expect(statuses.map((s) => s.region)).toEqual([
      'ap-east-2',
      'eu-south-2',
      'eu-west-1',
      'us-east-1',
    ]);
    const byRegion = new Map(statuses.map((s) => [s.region, s]));
    expect(byRegion.get('us-east-1')).toMatchObject({
      usable: true,
      optInStatus: 'opt-in-not-required',
    });
    expect(byRegion.get('eu-south-2')).toMatchObject({
      usable: true,
      optInStatus: 'opted-in',
    });
    expect(byRegion.get('ap-east-2')).toMatchObject({
      usable: false,
      optInStatus: 'not-opted-in',
    });
  });

  it('caches the result so repeated calls hit DescribeRegions once', async () => {
    await listRegionStatuses();
    await listRegionStatuses();
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('dedupes concurrent calls into a single in-flight request', async () => {
    const [a, b] = await Promise.all([
      listRegionStatuses(),
      listRegionStatuses(),
    ]);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('does not poison the cache on failure: a later call retries and succeeds', async () => {
    mockSend.mockRejectedValueOnce(new Error('DescribeRegions failed'));
    await expect(listRegionStatuses()).rejects.toThrow(
      'DescribeRegions failed',
    );
    // In-flight ref was cleared on settle, so the next call issues a fresh
    // request instead of awaiting the already-rejected promise.
    const statuses = await listRegionStatuses();
    expect(statuses.map((s) => s.region)).toContain('us-east-1');
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});
