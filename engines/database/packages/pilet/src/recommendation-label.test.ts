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
  targetLabelFor,
} from './recommendation-label';
import { SLICE_COLORS } from './MigrationOverview';

describe('recommendationTargetLabel', () => {
  it('combines the platform with the license model', () => {
    // `sourceEngine` matters: narrowing treats anything that is not SQL Server
    // as Oracle (matching the schema default and the other consumers), and
    // Oracle has no BYOM.
    expect(
      recommendationTargetLabel({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds',
        recLicenseModel: 'byom',
      }),
    ).toBe('RDS (Bring Your Own Media)');
  });

  it('normalizes legacy combined platform values', () => {
    // Rendering these raw put a pre-split record in its own slice next to the
    // equivalent post-split one.
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-li' })).toBe(
      'RDS (License Included)',
    );
    expect(recommendationTargetLabel({ recTargetPlatform: 'rds-byol' })).toBe(
      'RDS (Bring Your Own License)',
    );
    // Legacy `rds-byom` only ever meant RDS Custom BYOM — and only SQL Server
    // has a BYOM model to normalize it to.
    expect(
      recommendationTargetLabel({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds-byom',
      }),
    ).toBe('RDS Custom (Bring Your Own Media)');
    // RDS Custom for SQL Server does offer License Included (AWS-provided
    // media); for Oracle it is BYOL-only, which the narrowing tests below
    // cover.
    expect(
      recommendationTargetLabel({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds-custom',
      }),
    ).toBe('RDS Custom (License Included)');
    expect(recommendationTargetLabel({ recTargetPlatform: 'ec2' })).toBe(
      'EC2 (Bring Your Own License)',
    );
  });

  it('lets an explicit license model win over a legacy value, without contradiction', () => {
    // An override can supply a license model alongside a legacy platform. Raw,
    // this produced `rds-li (byom)` — self-contradictory, and no colour.
    expect(
      recommendationTargetLabel({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds-li',
        recLicenseModel: 'byom',
      }),
    ).toBe('RDS (Bring Your Own Media)');
  });

  it.each(['', 'LI', 'li ', 'BYOM', 'License Included', 'nonsense'])(
    'ignores the invalid license model %o and uses the platform',
    (recLicenseModel) => {
      expect(
        recommendationTargetLabel({
          recTargetPlatform: 'rds-li',
          recLicenseModel,
        }),
      ).toBe('RDS (License Included)');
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
      ).toBe('RDS Custom (Bring Your Own License)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds-custom',
          recLicenseModel: 'li',
        }),
      ).toBe('RDS Custom (Bring Your Own License)');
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
      ).toBe('RDS Custom (License Included)');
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
      ).toBe('EC2 (Bring Your Own License)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'ec2',
          recLicenseModel: 'li',
        }),
      ).toBe('EC2 (Bring Your Own Media)');
    });

    it('never shows BYOM for Oracle or BYOL for SQL Server', () => {
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('RDS (Bring Your Own License)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byol',
        }),
      ).toBe('RDS (Bring Your Own Media)');
    });

    it('applies the Oracle rules when the engine is missing or unknown', () => {
      // It used to leave the recorded value alone, on the reasoning that with
      // no engine there is nothing to narrow towards. But `sourceEngine` is an
      // enum defaulting to `oracle`, so an absent value only reaches here from
      // an unparsed object — and `generate-iac` and the calculator estimate
      // both already read anything non-SQL-Server as Oracle. Three layers
      // disagreeing about a case none of them can see is worse than one rule.
      expect(
        recommendationTargetLabel({
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('RDS (Bring Your Own License)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'postgres',
          recTargetPlatform: 'ec2',
          recLicenseModel: 'li',
        }),
      ).toBe('EC2 (Bring Your Own License)');
    });

    it('leaves a valid engine/platform/license combination alone', () => {
      expect(
        recommendationTargetLabel({
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        }),
      ).toBe('RDS (Bring Your Own Media)');
      expect(
        recommendationTargetLabel({
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds',
          recLicenseModel: 'li',
        }),
      ).toBe('RDS (License Included)');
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
  // A hand-written colour map fell behind the labels the helper could emit: a
  // combination nobody had listed had no entry and was coloured amber as
  // "unrecognised" in the chart, while the table showed it as perfectly normal.
  // The map is now derived from the platform and license-model vocabularies, so
  // it covers a few pairs no record can actually produce (EC2 is always
  // customer-licensed, for one) — over-coverage by construction is the point:
  // it cannot fall behind. These assert both that and the label a record
  // really produces.
  it('has a colour for every platform and license-model combination', () => {
    const missing: string[] = [];
    for (const platform of RDS_PLATFORMS) {
      for (const licenseModel of RDS_LICENSE_MODELS) {
        const label = targetLabelFor(platform, licenseModel);
        if (!SLICE_COLORS[label]) missing.push(label);
      }
    }
    expect(missing).toEqual([]);
  });

  it.each(['sqlserver', 'oracle'])(
    'colours the label an actual %s record produces',
    (sourceEngine) => {
      // The check above and the map are both built from `targetLabelFor`, so
      // they would agree even if the label format changed under them. This goes
      // in through the record instead — the path the chart itself takes — so a
      // change to how a record is labelled has to keep a colour for it.
      //
      // Parameterised by engine because `recommendationTargetLabel` narrows the
      // license model per engine: with `sourceEngine` left out, every record was
      // narrowed under one engine's rules, so the SQL Server labels (BYOM on
      // any platform, and License Included on EC2) were never produced here and
      // a missing colour for one of them could not have failed this test.
      for (const platform of RDS_PLATFORMS) {
        for (const licenseModel of RDS_LICENSE_MODELS) {
          const label = recommendationTargetLabel({
            sourceEngine,
            recTargetPlatform: platform,
            recLicenseModel: licenseModel,
          });
          expect(label).toBeDefined();
          expect(SLICE_COLORS[label as string]).toBeDefined();
        }
      }
    },
  );

  it('gives every combination a distinct colour from "Not Assessed"', () => {
    // Sharing that grey is what made an unexpected value read as an unassessed
    // database.
    for (const platform of RDS_PLATFORMS) {
      for (const licenseModel of RDS_LICENSE_MODELS) {
        expect(SLICE_COLORS[targetLabelFor(platform, licenseModel)]).not.toBe(
          SLICE_COLORS['Not Assessed'],
        );
      }
    }
  });
});
