/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  hasHazards,
  identityKind,
  isValidationOutput,
  summarizeValidation,
  type ValidationOutput,
} from './validation-summary';

function output(overrides: Partial<ValidationOutput> = {}): ValidationOutput {
  return {
    overallPassed: true,
    rowCountResults: [
      { tableName: 'S.ORDERS', sourceCount: 10, targetCount: 10, match: true },
    ],
    checksumResults: [
      {
        tableName: 'S.ORDERS',
        sourceChecksum: '1',
        targetChecksum: '1',
        sourceError: null,
        targetError: null,
        match: true,
      },
    ],
    sequenceAdjustments: [
      {
        sequenceName: 'S.ORDERS_SEQ',
        sourceLastNumber: 100,
        targetLastNumberBefore: 100,
        targetLastNumberAfter: 101,
        missingOnTarget: false,
        adjusted: true,
      },
    ],
    identityAdjustments: [
      {
        tableName: 'S.ITEMS',
        columnName: 'ID',
        recordedGenerationType: 'ALWAYS',
        recordedDefaultOnNull: false,
        generationType: 'ALWAYS',
        defaultOnNull: false,
        startWithBefore: 96,
        startWithAfter: 151,
        maxValue: 150,
        restored: true,
        definitionMatches: true,
        nextValueClear: true,
        missingOnTarget: false,
      },
    ],
    identityRecordFound: true,
    pkIntegrityResults: [
      {
        tableName: 'S.ORDERS',
        duplicatePkCount: 0,
        constraintEnabled: true,
        indexValid: true,
      },
    ],
    ...overrides,
  };
}

describe('summarizeValidation', () => {
  it('passes with nothing to list, and counts what matched', () => {
    const summary = summarizeValidation(output());

    expect(summary.verdict).toBe('passed');
    expect(Object.values(summary.problems).every((p) => p.length === 0)).toBe(
      true,
    );
    expect(summary.matched).toEqual({
      tables: 1,
      sequences: 1,
      identityColumns: 1,
    });
    expect(hasHazards(summary)).toBe(false);
  });

  it('calls a comparison failed only by checksums it could not compute "not verified"', () => {
    // RAW / LOB columns (06 E-6): the data may well have moved intact.
    const summary = summarizeValidation(
      output({
        overallPassed: false,
        checksumResults: [
          {
            tableName: 'S.WIDE',
            sourceChecksum: null,
            targetChecksum: null,
            sourceError: 'ORA-932',
            targetError: 'ORA-932',
            match: false,
          },
        ],
      }),
    );

    expect(summary.verdict).toBe('unverified');
    expect(summary.problems.checksumNotComputed).toHaveLength(1);
    expect(summary.problems.checksum).toHaveLength(0);
  });

  it('calls it failed when anything else differs too', () => {
    const summary = summarizeValidation(
      output({
        overallPassed: false,
        rowCountResults: [
          {
            tableName: 'S.ORDERS',
            sourceCount: 10,
            targetCount: 12,
            match: false,
          },
        ],
        checksumResults: [
          {
            tableName: 'S.ORDERS',
            sourceChecksum: '1',
            targetChecksum: '2',
            sourceError: null,
            targetError: null,
            match: false,
          },
          {
            tableName: 'S.WIDE',
            sourceChecksum: null,
            targetChecksum: null,
            sourceError: 'ORA-932',
            targetError: 'ORA-932',
            match: false,
          },
        ],
      }),
    );

    expect(summary.verdict).toBe('failed');
    expect(summary.problems.rowCount).toHaveLength(1);
    expect(summary.problems.checksum).toHaveLength(1);
    expect(summary.problems.checksumNotComputed).toHaveLength(1);
  });

  it('names the sequences left behind by a row-count mismatch as a hazard', () => {
    const summary = summarizeValidation(
      output({
        overallPassed: false,
        rowCountResults: [
          {
            tableName: 'S.ORDERS',
            sourceCount: 10,
            targetCount: 12,
            match: false,
          },
        ],
        sequenceAdjustments: [
          {
            sequenceName: 'S.ORDERS_SEQ',
            sourceLastNumber: 100,
            targetLastNumberBefore: 441,
            targetLastNumberAfter: 441,
            missingOnTarget: false,
            adjusted: false,
            skippedReason: 'row-count-mismatch',
          },
          {
            sequenceName: 'S.GONE_SEQ',
            sourceLastNumber: 5,
            targetLastNumberBefore: null,
            targetLastNumberAfter: null,
            missingOnTarget: true,
            adjusted: false,
          },
        ],
      }),
    );

    expect(
      summary.problems.sequenceNotRestarted.map((s) => s.sequenceName),
    ).toEqual(['S.ORDERS_SEQ']);
    expect(summary.problems.sequenceMissing.map((s) => s.sequenceName)).toEqual(
      ['S.GONE_SEQ'],
    );
    expect(summary.hazards.sequencesNotRestarted).toEqual(['S.ORDERS_SEQ']);
    expect(summary.matched.sequences).toBe(0);
    expect(hasHazards(summary)).toBe(true);
  });

  it('lists identity columns of the wrong kind or with a taken next id, and only the latter as a hazard', () => {
    const base = output().identityAdjustments![0];
    const summary = summarizeValidation(
      output({
        overallPassed: false,
        identityAdjustments: [
          {
            ...base,
            columnName: 'KIND',
            generationType: 'BY DEFAULT',
            defaultOnNull: true,
            definitionMatches: false,
          },
          {
            ...base,
            columnName: 'NEXT',
            startWithAfter: 96,
            nextValueClear: false,
          },
        ],
      }),
    );

    expect(summary.problems.identity.map((a) => a.columnName)).toEqual([
      'KIND',
      'NEXT',
    ]);
    expect(summary.hazards.identityNextTaken).toEqual(['S.ITEMS.NEXT']);
  });

  it('raises a missing identity record as a hazard', () => {
    const summary = summarizeValidation(
      output({ overallPassed: false, identityRecordFound: false }),
    );

    expect(summary.verdict).toBe('failed');
    expect(summary.hazards.identityRecordMissing).toBe(true);
    expect(hasHazards(summary)).toBe(true);
  });

  it('reads an output from before identity columns were compared', () => {
    const {
      identityAdjustments: _,
      identityRecordFound: __,
      ...old
    } = output();

    const summary = summarizeValidation(old);

    expect(summary.verdict).toBe('passed');
    expect(summary.matched.identityColumns).toBe(0);
  });

  it('lists primary keys with duplicates, a disabled constraint or an invalid index', () => {
    const summary = summarizeValidation(
      output({
        overallPassed: false,
        pkIntegrityResults: [
          {
            tableName: 'S.A',
            duplicatePkCount: 2,
            constraintEnabled: true,
            indexValid: true,
          },
          {
            tableName: 'S.B',
            duplicatePkCount: 0,
            constraintEnabled: false,
            indexValid: true,
          },
          {
            tableName: 'S.C',
            duplicatePkCount: 0,
            constraintEnabled: true,
            indexValid: true,
          },
        ],
      }),
    );

    expect(summary.problems.pk.map((p) => p.tableName)).toEqual(['S.A', 'S.B']);
  });
});

describe('identityKind', () => {
  it('writes ON NULL out', () => {
    expect(identityKind('BY DEFAULT', true)).toBe('BY DEFAULT ON NULL');
    expect(identityKind('BY DEFAULT', false)).toBe('BY DEFAULT');
    expect(identityKind('ALWAYS', false)).toBe('ALWAYS');
    expect(identityKind(null, null)).toBe('—');
  });
});

describe('isValidationOutput', () => {
  it('tells a comparison result from other task outputs', () => {
    expect(isValidationOutput(output())).toBe(true);
    expect(isValidationOutput({ route: 'route-b-s3-to-ebs' })).toBe(false);
    expect(isValidationOutput(undefined)).toBe(false);
  });
});
