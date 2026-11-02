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

import {
  RDS_LICENSE_MODELS,
  RDS_PLATFORMS,
} from '@mat/engine-database-api/dist/schema/inventory.js';
import {
  isRecognisedRecommendationTarget,
  recommendationTargetLabel,
} from './recommendation-label';
import { SLICE_COLORS } from './MigrationOverview';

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

  describe('engine-specific narrowing', () => {
    // `normalizeTargetPlatform` is engine-agnostic by design, so the label has
    // to apply the same engine rules the assessment does — otherwise it
    // contradicts the cost column next to it.
    it('never shows License Included for Oracle off regular RDS', () => {
      // A pre-split record has no recLicenseModel, so the fallback used the
      // engine-agnostic `li` — but RDS Custom for Oracle is BYOL-only, and the
      // stored cost was computed as BYOL.
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds-custom',
        }),
      ).toBe('rds-custom (byol)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds-custom',
          recLicenseModel: 'li',
        }),
      ).toBe('rds-custom (byol)');
    });

    it('keeps License Included for SQL Server on RDS Custom', () => {
      // The mirror case: RDS Custom for SQL Server *does* offer License
      // Included (AWS-provided media), so this one must not be narrowed.
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds-custom',
          recLicenseModel: 'li',
        }),
      ).toBe('rds-custom (li)');
    });

    it('shows EC2 as customer-licensed for either engine', () => {
      // EC2 is self-managed, so an `li`/`byom` value there contradicts how the
      // record was priced — and `ec2 (li)` had no colour, so it rendered in the
      // same grey as an unassessed database.
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'ec2',
          recLicenseModel: 'li',
        }),
      ).toBe('ec2 (byol)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'ec2',
          recLicenseModel: 'li',
        }),
      ).toBe('ec2 (byom)');
    });

    it('never shows BYOM for Oracle or BYOL for SQL Server', () => {
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('rds (byol)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byol',
        }),
      ).toBe('rds (byom)');
    });

    it('leaves the recorded value alone when the engine is unknown', () => {
      // Narrowing is an engine-specific correction; with no recognisable
      // engine, imposing one engine's rules would mislabel a record belonging
      // to the other.
      expect(
        recommendationTargetLabel({
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('rds (byom)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'postgres',
          recTargetPlatform: 'ec2',
          recLicenseModel: 'li',
        }),
      ).toBe('ec2 (li)');
    });

    it('leaves a valid engine/platform/license combination alone', () => {
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('rds (byom)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds',
          recLicenseModel: 'li',
        }),
      ).toBe('rds (li)');
    });
  });

  describe('isRecognisedRecommendationTarget', () => {
    it.each(['rds', 'rds-custom', 'ec2', 'rds-li', 'rds-byol', 'rds-byom'])(
      'recognises %s',
      (recTargetPlatform) => {
        expect(isRecognisedRecommendationTarget({ recTargetPlatform })).toBe(
          true,
        );
      },
    );

    it.each(['aurora', 'RDS', '', undefined])(
      'does not recognise %o',
      (recTargetPlatform) => {
        expect(isRecognisedRecommendationTarget({ recTargetPlatform })).toBe(
          false,
        );
      },
    );
  });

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

describe('slice colour coverage', () => {
  // A hand-written colour map fell behind the labels the helper can emit: an
  // `ec2 (li)` record (reachable when `sourceEngine` is unrecognised, so the
  // license model is left as recorded) had no entry and was coloured amber as
  // "unrecognised" in the chart, while the table showed it as perfectly normal.
  // The map is now derived from these same vocabularies; this asserts it.
  it('has a colour for every platform and license-model combination', () => {
    const missing: string[] = [];
    for (const platform of RDS_PLATFORMS) {
      for (const licenseModel of RDS_LICENSE_MODELS) {
        const label = `${platform} (${licenseModel})`;
        if (!SLICE_COLORS[label]) missing.push(label);
      }
    }
    expect(missing).toEqual([]);
  });

  it('gives every combination a distinct colour from "Not Assessed"', () => {
    // Sharing that grey is what made an unexpected value read as an unassessed
    // database.
    for (const platform of RDS_PLATFORMS) {
      for (const licenseModel of RDS_LICENSE_MODELS) {
        expect(SLICE_COLORS[`${platform} (${licenseModel})`]).not.toBe(
          SLICE_COLORS['Not Assessed'],
        );
      }
    }
  });
});
