/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { suggestTargetVpcCidr } from './target-vpc.js';

describe('suggestTargetVpcCidr', () => {
  // 10.255.0.0/16 is where a VPC inside 172.16.0.0/16 gets its VPN clients.
  it('never suggests a range the laptop VPNs give their clients', () => {
    const taken = Array.from({ length: 254 }, (_, i) => `10.${i + 1}.0.0/16`);

    expect(suggestTargetVpcCidr(taken)).toBeUndefined();
  });
});
