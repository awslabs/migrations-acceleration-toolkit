/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { checkTargetEngineVersionOffered } from './target-engine-version';

describe('checkTargetEngineVersionOffered', () => {
  it('warns when the region offers no engine version for the major version', () => {
    expect(checkTargetEngineVersionOffered(19, undefined)).toContain(
      'No RDS Oracle engine version is offered for major version 19',
    );
  });

  it('is silent when an engine version was resolved', () => {
    expect(
      checkTargetEngineVersionOffered(19, '19.0.0.0.ru-2024-01.rur-2024-01.r1'),
    ).toBeUndefined();
  });
});
