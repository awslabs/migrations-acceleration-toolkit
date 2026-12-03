/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for `narrowLicenseModelForEngine` — the one place the engine's own
 * licensing rules are applied to a stored recommendation.
 *
 * It had only indirect coverage (through the pilet's label tests), which is why
 * the "unrecognised engine" case could disagree with `generate-iac`'s
 * validation without anything failing: the helper accepted `byom` on an engine
 * that validation then rejected it for.
 */
import { describe, expect, it } from 'vitest';

import { narrowLicenseModelForEngine } from './types.js';

describe('narrowLicenseModelForEngine', () => {
  describe('SQL Server', () => {
    it('has no BYOL — bring-your-own is BYOM', () => {
      expect(narrowLicenseModelForEngine('sqlserver', 'rds', 'byol')).toBe(
        'byom',
      );
    });

    it('keeps License Included on RDS Custom (AWS-provided media)', () => {
      expect(narrowLicenseModelForEngine('sqlserver', 'rds-custom', 'li')).toBe(
        'li',
      );
    });

    it('keeps BYOM and License Included on regular RDS', () => {
      expect(narrowLicenseModelForEngine('sqlserver', 'rds', 'byom')).toBe(
        'byom',
      );
      expect(narrowLicenseModelForEngine('sqlserver', 'rds', 'li')).toBe('li');
    });

    it('reports EC2 as BYOM, whatever the record says', () => {
      for (const recorded of ['li', 'byol', 'byom'] as const) {
        expect(narrowLicenseModelForEngine('sqlserver', 'ec2', recorded)).toBe(
          'byom',
        );
      }
    });
  });

  describe('Oracle', () => {
    it('has no BYOM', () => {
      expect(narrowLicenseModelForEngine('oracle', 'rds', 'byom')).toBe('byol');
    });

    it('offers License Included on regular RDS only', () => {
      expect(narrowLicenseModelForEngine('oracle', 'rds', 'li')).toBe('li');
      expect(narrowLicenseModelForEngine('oracle', 'rds-custom', 'li')).toBe(
        'byol',
      );
    });

    it('reports EC2 as BYOL, whatever the record says', () => {
      for (const recorded of ['li', 'byol', 'byom'] as const) {
        expect(narrowLicenseModelForEngine('oracle', 'ec2', recorded)).toBe(
          'byol',
        );
      }
    });
  });

  describe('anything else', () => {
    // `sourceEngine` is `z.enum(['oracle','sqlserver']).default('oracle')`, so
    // these values only arrive from an unparsed object. Treating them as Oracle
    // matches both the schema default and the two other consumers of a stored
    // recommendation, rather than leaving a third interpretation in play.
    for (const sourceEngine of [undefined, '', 'mysql', 'ORACLE']) {
      it(`applies the Oracle rules for ${JSON.stringify(sourceEngine)}`, () => {
        expect(narrowLicenseModelForEngine(sourceEngine, 'rds', 'byom')).toBe(
          'byol',
        );
        expect(
          narrowLicenseModelForEngine(sourceEngine, 'rds-custom', 'li'),
        ).toBe('byol');
        expect(narrowLicenseModelForEngine(sourceEngine, 'rds', 'li')).toBe(
          'li',
        );
      });
    }
  });
});
