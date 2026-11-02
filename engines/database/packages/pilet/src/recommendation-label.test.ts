/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The UI label for a recommended target, which doubles as the overview pie's
 * slice key — so a label that varies for equivalent records splits one
 * recommendation across two slices, and a label that cannot occur in
 * SLICE_COLORS renders uncoloured.
 */
import { describe, expect, it } from 'vitest';

import { recommendationTargetLabel } from './recommendation-label';

describe('recommendationTargetLabel', () => {
  it('combines the platform with the license model', () => {
    expect(
      recommendationTargetLabel({
        recTargetPlatform: 'rds',
        recLicenseModel: 'byom',
      }),
    ).toBe('rds (byom)');
  });

  it('normalizes legacy combined platform values', () => {
    // Rendering these raw put a pre-split record in its own slice next to the
    // equivalent post-split one.
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-li' })).toBe(
      'rds (li)',
    );
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-byol' })).toBe(
      'rds (byol)',
    );
    // Legacy `rds-byom` only ever meant RDS Custom BYOM.
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-byom' })).toBe(
      'rds-custom (byom)',
    );
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-custom' })).toBe(
      'rds-custom (li)',
    );
    expect(recommendationTargetLabel({ recTargetPlatform: 'ec2' })).toBe(
      'ec2 (byol)',
    );
  });

  it('lets an explicit license model win over a legacy value, without contradiction', () => {
    // An override can supply a license model alongside a legacy platform. Raw,
    // this produced `rds-li (byom)` — self-contradictory, and no colour.
    expect(
      recommendationTargetLabel({
        recTargetPlatform: 'rds-li',
        recLicenseModel: 'byom',
      }),
    ).toBe('rds (byom)');
  });

  it.each(['', 'LI', 'li ', 'BYOM', 'License Included', 'nonsense'])(
    'ignores the invalid license model %o and uses the platform',
    (recLicenseModel) => {
      expect(
        recommendationTargetLabel({
          recTargetPlatform: 'rds-li',
          recLicenseModel,
        }),
      ).toBe('rds (li)');
    },
  );

  it('passes an unrecognised platform through undecorated', () => {
    // Visible rather than dropped or guessed at — but never paired with a
    // license model it cannot be combined with.
    expect(recommendationTargetLabel({ recTargetPlatform: 'aurora' })).toBe(
      'aurora',
    );
    expect(
      recommendationTargetLabel({
        recTargetPlatform: 'aurora',
        recLicenseModel: 'li',
      }),
    ).toBe('aurora');
  });

  it('returns undefined when there is nothing to label', () => {
    expect(recommendationTargetLabel({})).toBeUndefined();
    expect(
      recommendationTargetLabel({ recTargetPlatform: '' }),
    ).toBeUndefined();
    // A license model with no platform is not a recommendation.
    expect(
      recommendationTargetLabel({ recLicenseModel: 'byom' }),
    ).toBeUndefined();
  });
});
