/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * What the comparison results put on the page. Cloudscape is mocked out to
 * plain elements and each string renders as its key and values — what is
 * under test is which strings appear for which result; the look is checked
 * in-browser.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}${JSON.stringify(values)}` : key,
  }),
}));
const { plain } = vi.hoisted(() => ({
  plain:
    (tag: string) =>
    ({
      children,
      header,
      headerText,
      headerDescription,
      type,
    }: {
      children?: React.ReactNode;
      header?: React.ReactNode;
      headerText?: string;
      headerDescription?: string;
      type?: string;
    }) =>
      React.createElement(
        tag,
        type ? { 'data-type': type } : {},
        header,
        headerText,
        headerDescription,
        children,
      ),
}));
vi.mock('@cloudscape-design/components/alert', () => ({
  default: plain('alert'),
}));
vi.mock('@cloudscape-design/components/box', () => ({ default: plain('box') }));
vi.mock('@cloudscape-design/components/expandable-section', () => ({
  default: plain('section'),
}));
vi.mock('@cloudscape-design/components/space-between', () => ({
  default: plain('div'),
}));
vi.mock('@cloudscape-design/components/status-indicator', () => ({
  default: plain('status'),
}));
vi.mock('@cloudscape-design/components/table', () => ({
  default: ({
    items,
    header,
    columnDefinitions,
  }: {
    items: Array<Record<string, unknown>>;
    header?: React.ReactNode;
    columnDefinitions: Array<{ cell: (item: unknown) => React.ReactNode }>;
  }) =>
    React.createElement(
      'table',
      null,
      header,
      items.map((item, i) =>
        React.createElement(
          'tr',
          { key: i },
          columnDefinitions.map((c, j) =>
            React.createElement('td', { key: j }, c.cell(item)),
          ),
        ),
      ),
    ),
}));

import {
  CONFIRM_ITEMS_PER_KIND,
  ValidationConfirmBody,
  ValidationDetails,
  ValidationHazards,
  ValidationVerdictCell,
} from './ValidationResults';
import type { ValidationOutput } from './validation-summary';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

const PASSED: ValidationOutput = {
  overallPassed: true,
  rowCountResults: [
    { tableName: 'S.ORDERS', sourceCount: 10, targetCount: 10, match: true },
  ],
  checksumResults: [],
  sequenceAdjustments: [],
  identityAdjustments: [],
  identityRecordFound: true,
  pkIntegrityResults: [],
};

const FAILED: ValidationOutput = {
  ...PASSED,
  overallPassed: false,
  rowCountResults: [
    { tableName: 'S.ORDERS', sourceCount: 130, targetCount: 135, match: false },
  ],
  sequenceAdjustments: [
    {
      sequenceName: 'S.ORDERS_SEQ',
      sourceLastNumber: '221',
      targetLastNumberBefore: '441',
      targetLastNumberAfter: '441',
      missingOnTarget: false,
      adjusted: false,
      skippedReason: 'row-count-mismatch',
    },
  ],
};

describe('ValidationVerdictCell', () => {
  it('says all match for a passed comparison, with no counts', () => {
    const out = html(<ValidationVerdictCell validation={PASSED} />);
    expect(out).toContain('data-type="success"');
    expect(out).toContain('executionTask.validation.verdict.passed');
    expect(out).not.toContain('executionTask.validation.count.');
  });

  it('counts what differs, by kind', () => {
    const out = html(<ValidationVerdictCell validation={FAILED} />);
    expect(out).toContain('data-type="error"');
    expect(out).toContain(
      'executionTask.validation.count.rowCount{&quot;count&quot;:1}',
    );
    expect(out).toContain(
      'executionTask.validation.count.sequenceNotRestarted{&quot;count&quot;:1}',
    );
  });

  it('says when a database was not compared', () => {
    expect(html(<ValidationVerdictCell validation={undefined} />)).toContain(
      'executionTask.validation.none',
    );
  });
});

describe('ValidationHazards', () => {
  it('warns about the sequences a row-count mismatch left behind, by name', () => {
    const out = html(
      <ValidationHazards
        databases={[
          { dbIdentifier: 'ORCL_A', validation: PASSED },
          { dbIdentifier: 'ORCL_B', validation: FAILED },
        ]}
      />,
    );
    expect(out).toContain('executionTask.validation.hazards.header');
    expect(out).toContain('hazards.sequencesNotRestarted');
    expect(out).toContain('ORCL_B');
    expect(out).toContain('S.ORDERS_SEQ');
    expect(out).not.toContain('ORCL_A');
  });

  it('warns about a missing identity record', () => {
    const out = html(
      <ValidationHazards
        databases={[
          {
            dbIdentifier: 'ORCL_C',
            validation: {
              ...PASSED,
              overallPassed: false,
              identityRecordFound: false,
            },
          },
        ]}
      />,
    );
    expect(out).toContain('hazards.identityRecordMissing');
  });

  it('shows nothing when no database has a hazard', () => {
    expect(
      html(
        <ValidationHazards
          databases={[{ dbIdentifier: 'ORCL_A', validation: PASSED }]}
        />,
      ),
    ).toBe('');
  });
});

describe('ValidationDetails', () => {
  it('lists only what did not match, and counts what did', () => {
    const out = html(
      <ValidationDetails
        databases={[{ dbIdentifier: 'ORCL_B', validation: FAILED }]}
      />,
    );
    expect(out).toContain('ORCL_B');
    expect(out).toContain('executionTask.validation.kind.rowCount');
    expect(out).toContain('S.ORDERS');
    expect(out).toContain(
      '{&quot;source&quot;:&quot;130&quot;,&quot;target&quot;:&quot;135&quot;}',
    );
    expect(out).toContain('executionTask.validation.kind.sequenceNotRestarted');
    expect(out).not.toContain('executionTask.validation.kind.pk');
    expect(out).toContain('executionTask.validation.matched');
  });

  // The DBA restarts this sequence by hand from the value shown, so it must be
  // exact even past 2^53; an output from before the strings still holds numbers.
  it.each([
    ['a string past 2^53', '20261109123456001234', '20261109123456001234'],
    ["an older output's number", 221, '221'],
  ])('shows a sequence left behind with %s as it is', (_name, value, shown) => {
    const validation: ValidationOutput = {
      ...FAILED,
      sequenceAdjustments: [
        {
          ...FAILED.sequenceAdjustments[0],
          sourceLastNumber: value,
          targetLastNumberBefore: value,
        },
      ],
    };
    const out = html(
      <ValidationDetails
        databases={[{ dbIdentifier: 'ORCL_B', validation }]}
      />,
    );
    expect(out).toContain(
      `detail.sequenceNotRestarted{&quot;source&quot;:&quot;${shown}&quot;,&quot;target&quot;:&quot;${shown}&quot;}`,
    );
  });

  it('shows the kind an identity column has and the one recorded', () => {
    const out = html(
      <ValidationDetails
        databases={[
          {
            dbIdentifier: 'ORCL_D',
            validation: {
              ...PASSED,
              overallPassed: false,
              identityAdjustments: [
                {
                  tableName: 'S.ITEMS',
                  columnName: 'ID',
                  recordedGenerationType: 'ALWAYS',
                  recordedDefaultOnNull: false,
                  generationType: 'BY DEFAULT',
                  defaultOnNull: true,
                  startWithBefore: 96,
                  startWithAfter: 151,
                  maxValue: 150,
                  restored: true,
                  definitionMatches: false,
                  nextValueClear: true,
                  missingOnTarget: false,
                },
              ],
            },
          },
        ]}
      />,
    );
    expect(out).toContain('S.ITEMS.ID');
    expect(out).toContain(
      'detail.identityKind{&quot;actual&quot;:&quot;BY DEFAULT ON NULL&quot;,&quot;recorded&quot;:&quot;ALWAYS&quot;}',
    );
  });
});

describe('ValidationConfirmBody', () => {
  // The body says "each difference below", so the differences must be there,
  // not only under Comparison results behind the dialog.
  it('lists what differs on the confirmation itself', () => {
    const out = html(
      <ValidationConfirmBody validation={FAILED} dbIdentifier="ORCL_B" />,
    );
    expect(out).toContain('executionTask.validation.confirm.body');
    expect(out).toContain('executionTask.validation.kind.rowCount');
    expect(out).toContain('S.ORDERS');
    expect(out).toContain('executionTask.validation.kind.sequenceNotRestarted');
    expect(out).not.toContain('executionTask.validation.confirm.more');
  });

  it('lists a few of each kind and counts the rest', () => {
    const extra = 3;
    const rows = Array.from(
      { length: CONFIRM_ITEMS_PER_KIND + extra },
      (_, i) => ({
        tableName: `S.T${i}`,
        sourceCount: 1,
        targetCount: 2,
        match: false,
      }),
    );
    const out = html(
      <ValidationConfirmBody
        validation={{ ...FAILED, rowCountResults: rows }}
        dbIdentifier="ORCL_B"
      />,
    );
    expect(out).toContain(`S.T${CONFIRM_ITEMS_PER_KIND - 1}`);
    expect(out).not.toContain(`S.T${CONFIRM_ITEMS_PER_KIND}<`);
    expect(out).toContain(
      `executionTask.validation.confirm.more{&quot;count&quot;:${extra}}`,
    );
  });
});
