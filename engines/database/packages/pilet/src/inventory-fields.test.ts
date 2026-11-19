/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Feature: dynamic-annotation-fields, Property 2: Annotation field name validation
 *
 * Property-based tests for validateAnnotationFieldName.
 * Validates: Requirements 1.4, 1.5, 1.6, 6.1, 6.2, 6.3
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  validateAnnotationFieldName,
  KNOWN_FIELD_KEYS,
  SQLSERVER_FIELDS,
  SQLSERVER_TAB_COLUMNS,
  SQLSERVER_KNOWN_FIELD_KEYS,
  getRecommendationColumnsForEngine,
  getFieldsForEngine,
  hasLaborCostData,
  LABOR_COST_COLUMNS,
  RECOMMENDATION_COLUMNS,
  CURRENCY_FIELD_KEYS,
  formatUsd,
  findTypedText,
  parseListFieldText,
  typedListTextOf,
  type InventoryRecord,
} from './inventory-fields';

/** Regex the implementation uses for valid characters */
const VALID_PATTERN = /^[a-zA-Z0-9 _-]+$/;

/** Arbitrary that produces strings matching the valid character set (non-empty, ≤64 chars) */
const VALID_CHARS =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-'.split('');
const validNameArb = fc
  .array(fc.constantFrom(...VALID_CHARS), { minLength: 1, maxLength: 64 })
  .map((arr) => arr.join(''))
  .filter((s) => s.trim().length > 0);

describe('Property 2: Annotation field name validation', () => {
  it('accepts valid names that are not known keys and not duplicates', () => {
    fc.assert(
      fc.property(validNameArb, (name) => {
        const trimmed = name.trim();
        // Skip names that happen to collide with known field keys
        fc.pre(!KNOWN_FIELD_KEYS.has(trimmed));

        const result = validateAnnotationFieldName(
          name,
          new Set(),
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('rejects empty or whitespace-only strings', () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), {
        minLength: 0,
        maxLength: 20,
      })
      .map((arr) => arr.join(''));

    fc.assert(
      fc.property(whitespaceArb, (name) => {
        const result = validateAnnotationFieldName(
          name,
          new Set(),
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBe('editModal.validation.fieldNameRequired');
      }),
      { numRuns: 100 },
    );
  });

  it('rejects names longer than 64 characters after trimming', () => {
    const longNameArb = fc
      .array(
        fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
        {
          minLength: 65,
          maxLength: 200,
        },
      )
      .map((arr) => arr.join(''));

    fc.assert(
      fc.property(longNameArb, (name) => {
        const result = validateAnnotationFieldName(
          name,
          new Set(),
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBe('editModal.validation.fieldNameTooLong');
      }),
      { numRuns: 100 },
    );
  });

  it('rejects names with invalid characters', () => {
    // Generate strings that contain at least one character outside the valid set
    const invalidCharArb = fc
      .tuple(
        fc
          .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')), {
            minLength: 0,
            maxLength: 10,
          })
          .map((a) => a.join('')),
        fc
          .string({ minLength: 1, maxLength: 1 })
          .filter((c: string) => !VALID_PATTERN.test(c) && c.trim().length > 0),
        fc
          .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')), {
            minLength: 0,
            maxLength: 10,
          })
          .map((a) => a.join('')),
      )
      .map(([prefix, bad, suffix]) => prefix + bad + suffix)
      .filter((s) => s.trim().length > 0 && s.trim().length <= 64);

    fc.assert(
      fc.property(invalidCharArb, (name) => {
        const result = validateAnnotationFieldName(
          name,
          new Set(),
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBe('editModal.validation.fieldNameInvalidChars');
      }),
      { numRuns: 100 },
    );
  });

  it('rejects names that match a known field key', () => {
    const knownKeys = Array.from(KNOWN_FIELD_KEYS);
    fc.pre(knownKeys.length > 0);

    const knownKeyArb = fc.constantFrom(...knownKeys);

    fc.assert(
      fc.property(knownKeyArb, (name) => {
        const result = validateAnnotationFieldName(
          name,
          new Set(),
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBe('editModal.validation.fieldNameConflictsBuiltIn');
      }),
      { numRuns: Math.min(100, knownKeys.length) },
    );
  });

  it('rejects names that duplicate an existing annotation field name', () => {
    fc.assert(
      fc.property(validNameArb, (name) => {
        const trimmed = name.trim();
        fc.pre(!KNOWN_FIELD_KEYS.has(trimmed));

        const existingNames = new Set([trimmed]);
        const result = validateAnnotationFieldName(
          name,
          existingNames,
          KNOWN_FIELD_KEYS,
        );
        expect(result).toBe('editModal.validation.fieldNameAlreadyInUse');
      }),
      { numRuns: 100 },
    );
  });

  it('trims leading/trailing whitespace before all validation checks', () => {
    // Wrap valid names in whitespace and verify they still pass
    fc.assert(
      fc.property(
        validNameArb,
        fc
          .array(fc.constantFrom(' ', '\t'), { minLength: 1, maxLength: 5 })
          .map((a) => a.join('')),
        fc
          .array(fc.constantFrom(' ', '\t'), { minLength: 1, maxLength: 5 })
          .map((a) => a.join('')),
        (name, leadingWs, trailingWs) => {
          const trimmed = name.trim();
          fc.pre(!KNOWN_FIELD_KEYS.has(trimmed));
          fc.pre(trimmed.length <= 64);

          const paddedName = leadingWs + name + trailingWs;
          const result = validateAnnotationFieldName(
            paddedName,
            new Set(),
            KNOWN_FIELD_KEYS,
          );
          expect(result).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('validation result is fully determined by the specification rules', () => {
    // For any arbitrary string, the validation result should match our reference implementation
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 200 }), (name) => {
        const existingNames = new Set<string>();
        const result = validateAnnotationFieldName(
          name,
          existingNames,
          KNOWN_FIELD_KEYS,
        );

        const trimmed = name.trim();
        if (!trimmed) {
          expect(result).toBe('editModal.validation.fieldNameRequired');
        } else if (trimmed.length > 64) {
          expect(result).toBe('editModal.validation.fieldNameTooLong');
        } else if (!VALID_PATTERN.test(trimmed)) {
          expect(result).toBe('editModal.validation.fieldNameInvalidChars');
        } else if (KNOWN_FIELD_KEYS.has(trimmed)) {
          expect(result).toBe('editModal.validation.fieldNameConflictsBuiltIn');
        } else {
          expect(result).toBeNull();
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('SQL Server Environment questionnaire field', () => {
  it('exposes an environment enum field with prod/non-prod options', () => {
    const field = SQLSERVER_FIELDS.find((f) => f.key === 'environment');
    expect(field).toBeDefined();
    expect(field?.type).toBe('enum');
    expect(field?.labelKey).toBe('fields.environment.label');
    expect(field?.options?.map((o) => o.value)).toEqual(['prod', 'non-prod']);
  });

  it('includes environment in the SQL Server questionnaire tab', () => {
    expect(SQLSERVER_TAB_COLUMNS.questionnaire).toContain('environment');
  });

  it('treats environment as a known UI field (not an annotation)', () => {
    expect(SQLSERVER_KNOWN_FIELD_KEYS.has('environment')).toBe(true);
  });
});

describe('labor cost columns (DBC calculator)', () => {
  const oracleBase = getRecommendationColumnsForEngine('oracle');
  const sqlBase = getRecommendationColumnsForEngine('sqlserver');

  it('are excluded by default so non-AWS deployments see no empty columns', () => {
    for (const col of LABOR_COST_COLUMNS) {
      expect(oracleBase).not.toContain(col);
      expect(sqlBase).not.toContain(col);
    }
    expect(oracleBase).toEqual(RECOMMENDATION_COLUMNS);
  });

  it('trail the pricing columns when opted in, for both engines', () => {
    const oracle = getRecommendationColumnsForEngine('oracle', {
      includeLaborCost: true,
    });
    const sql = getRecommendationColumnsForEngine('sqlserver', {
      includeLaborCost: true,
    });
    expect(oracle.slice(-2)).toEqual(LABOR_COST_COLUMNS);
    expect(sql.slice(-2)).toEqual(LABOR_COST_COLUMNS);
    expect(oracle.slice(0, -2)).toEqual(oracleBase);
    expect(sql.slice(0, -2)).toEqual(sqlBase);
    // SQL Server-only cost columns keep their place before the labor columns
    expect(sql).toContain('recLicenseYearlyUSD');
  });

  it('every recommendation column, labor included, has a field definition for both engines', () => {
    // ReviewAssessment resolves each column through the engine's field list
    // and reads `labelKey` without a guard; a missing definition crashes the
    // page for that engine as soon as the column is shown.
    for (const engine of ['oracle', 'sqlserver'] as const) {
      const keys = new Set(getFieldsForEngine(engine).map((f) => f.key));
      const columns = getRecommendationColumnsForEngine(engine, {
        includeLaborCost: true,
      });
      const missing = columns.filter((c) => !keys.has(c as string));
      expect(missing, `${engine} is missing field definitions`).toEqual([]);
    }
  });

  it('hasLaborCostData is true only when some record has a numeric figure', () => {
    const none = [
      { dbIdentifier: 'A' },
      { dbIdentifier: 'B' },
    ] as InventoryRecord[];
    const some = [
      { dbIdentifier: 'A' },
      { dbIdentifier: 'B', recTargetLaborYearlyUSD: 42273 },
    ] as InventoryRecord[];
    expect(hasLaborCostData(none)).toBe(false);
    expect(hasLaborCostData(some)).toBe(true);
    expect(hasLaborCostData([])).toBe(false);
  });

  it('formats labor cost as USD like the other cost columns', () => {
    for (const col of LABOR_COST_COLUMNS) {
      expect(CURRENCY_FIELD_KEYS.has(col as string)).toBe(true);
    }
    expect(formatUsd(92580)).toBe('$92,580.00');
    expect(formatUsd(100.456)).toBe('$100.46');
  });
});

describe("a list field's text in the Edit modal", () => {
  it('keeps the text typed, a trailing comma included, while the value is the very list it parsed to', () => {
    const typed = typedListTextOf('Sales,');

    expect(typed.list).toEqual(['Sales']);
    expect(findTypedText(typed, typed.list)).toBe('Sales,');
  });

  it('parses typed or pasted text into its trimmed, non-empty items', () => {
    expect(parseListFieldText('Sales, Hr')).toEqual(['Sales', 'Hr']);
    expect(parseListFieldText(' Sales ,, Hr , ')).toEqual(['Sales', 'Hr']);
  });

  it('shows the value again once it is a different array, even one with the same items', () => {
    expect(findTypedText(typedListTextOf('Sales,'), ['Sales'])).toBeUndefined();
  });

  it('shows the value of an unset field before anything is typed', () => {
    expect(findTypedText(undefined, undefined)).toBeUndefined();
  });
});
