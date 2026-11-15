/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Each database's "Compare source and target data" result (06 §6.16), on the
 * page that decides on cutover (UA3) and on the comparison's own page: a
 * one-cell verdict for the database table, what did not match for each
 * database, and a warning for what makes inserts collide after cutover. The
 * rules are in `validation-summary.ts`.
 */
import React from 'react';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import { useTranslation } from 'react-i18next';

import {
  PROBLEM_KINDS,
  hasHazards,
  identityKind,
  summarizeValidation,
  type ValidationOutput,
  type ValidationSummary,
  type ValidationVerdict,
} from './validation-summary';

const VERDICT_INDICATOR: Record<
  ValidationVerdict,
  'success' | 'warning' | 'error'
> = {
  passed: 'success',
  unverified: 'warning',
  failed: 'error',
};

/** One database's comparison, for a table cell. */
export const ValidationVerdictCell: React.FC<{
  validation: ValidationOutput | undefined;
}> = ({ validation }) => {
  const { t } = useTranslation('engine-database');
  if (!validation) {
    return (
      <Box color="text-status-inactive">
        {t('executionTask.validation.none')}
      </Box>
    );
  }
  const summary = summarizeValidation(validation);
  const counts = PROBLEM_KINDS.filter(
    (kind) => summary.problems[kind].length > 0,
  ).map((kind) =>
    t(`executionTask.validation.count.${kind}`, {
      count: summary.problems[kind].length,
    }),
  );
  if (summary.hazards.identityRecordMissing) {
    counts.push(t('executionTask.validation.count.identityRecordMissing'));
  }
  return (
    <SpaceBetween size="xxs">
      <StatusIndicator type={VERDICT_INDICATOR[summary.verdict]}>
        {t(`executionTask.validation.verdict.${summary.verdict}`)}
      </StatusIndicator>
      {counts.length > 0 && <Box variant="small">{counts.join(' · ')}</Box>}
    </SpaceBetween>
  );
};

export interface ValidatedDatabase {
  dbIdentifier: string;
  validation: ValidationOutput;
}

/** The hazards of one database, as lines of text. */
function hazardLines(
  t: (key: string, values?: Record<string, unknown>) => string,
  db: string,
  summary: ValidationSummary,
): string[] {
  const { hazards } = summary;
  const lines: string[] = [];
  if (hazards.sequencesNotRestarted.length > 0) {
    lines.push(
      t('executionTask.validation.hazards.sequencesNotRestarted', {
        db,
        names: hazards.sequencesNotRestarted.join(', '),
      }),
    );
  }
  if (hazards.identityNextTaken.length > 0) {
    lines.push(
      t('executionTask.validation.hazards.identityNextTaken', {
        db,
        names: hazards.identityNextTaken.join(', '),
      }),
    );
  }
  if (hazards.identityRecordMissing) {
    lines.push(
      t('executionTask.validation.hazards.identityRecordMissing', { db }),
    );
  }
  return lines;
}

/** The databases whose result makes inserts collide after cutover; nothing
 * when none does. */
export const ValidationHazards: React.FC<{
  databases: ValidatedDatabase[];
}> = ({ databases }) => {
  const { t } = useTranslation('engine-database');
  const lines = databases.flatMap(({ dbIdentifier, validation }) => {
    const summary = summarizeValidation(validation);
    return hasHazards(summary) ? hazardLines(t, dbIdentifier, summary) : [];
  });
  if (lines.length === 0) return null;
  return (
    <Alert type="warning" header={t('executionTask.validation.hazards.header')}>
      <SpaceBetween size="xxs">
        {lines.map((line) => (
          <Box key={line} variant="p">
            {line}
          </Box>
        ))}
      </SpaceBetween>
    </Alert>
  );
};

/** How many of each kind of difference the confirmation lists before it
 * points to the full list under "Comparison results". */
export const CONFIRM_ITEMS_PER_KIND = 5;

/** What the confirmation before Continue says about one database: what
 * differs, so "each difference below" is on the dialog rather than behind it. */
export const ValidationConfirmBody: React.FC<{
  validation: ValidationOutput;
  dbIdentifier: string;
}> = ({ validation, dbIdentifier }) => {
  const { t } = useTranslation('engine-database');
  const summary = summarizeValidation(validation);
  const lines = hazardLines(t, dbIdentifier, summary);
  return (
    <SpaceBetween size="s">
      <Box variant="p">
        {t('executionTask.validation.confirm.body', { db: dbIdentifier })}
      </Box>
      <ValidationVerdictCell validation={validation} />
      <ProblemTables summary={summary} limit={CONFIRM_ITEMS_PER_KIND} />
      {lines.length > 0 && (
        <Alert
          type="warning"
          header={t('executionTask.validation.hazards.header')}
        >
          <SpaceBetween size="xxs">
            {lines.map((line) => (
              <Box key={line} variant="p">
                {line}
              </Box>
            ))}
          </SpaceBetween>
        </Alert>
      )}
    </SpaceBetween>
  );
};

interface ProblemItem {
  key: string;
  name: string;
  detail: string;
}

function problemItems(
  t: (key: string, values?: Record<string, unknown>) => string,
  summary: ValidationSummary,
  kind: (typeof PROBLEM_KINDS)[number],
): ProblemItem[] {
  const p = summary.problems;
  const dash = (v: number | string | null | undefined) =>
    v === null || v === undefined ? '—' : String(v);
  switch (kind) {
    case 'rowCount':
      return p.rowCount.map((r) => ({
        key: r.tableName,
        name: r.tableName,
        detail: t('executionTask.validation.detail.sourceTarget', {
          source: dash(r.sourceCount),
          target: dash(r.targetCount),
        }),
      }));
    case 'checksum':
      return p.checksum.map((c) => ({
        key: c.tableName,
        name: c.tableName,
        detail: t('executionTask.validation.detail.sourceTarget', {
          source: dash(c.sourceChecksum),
          target: dash(c.targetChecksum),
        }),
      }));
    case 'checksumNotComputed':
      return p.checksumNotComputed.map((c) => ({
        key: c.tableName,
        name: c.tableName,
        detail: t('executionTask.validation.detail.sourceTarget', {
          source: dash(c.sourceError ?? c.sourceChecksum),
          target: dash(c.targetError ?? c.targetChecksum),
        }),
      }));
    case 'sequenceMissing':
      return p.sequenceMissing.map((s) => ({
        key: s.sequenceName,
        name: s.sequenceName,
        detail: t('executionTask.validation.detail.sequenceMissing'),
      }));
    case 'sequenceNotRestarted':
      return p.sequenceNotRestarted.map((s) => ({
        key: s.sequenceName,
        name: s.sequenceName,
        detail: t('executionTask.validation.detail.sequenceNotRestarted', {
          source: dash(s.sourceLastNumber),
          target: dash(s.targetLastNumberBefore),
        }),
      }));
    case 'identity':
      return p.identity.map((a) => {
        const name = `${a.tableName}.${a.columnName}`;
        const details: string[] = [];
        if (a.missingOnTarget) {
          details.push(t('executionTask.validation.detail.identityMissing'));
        } else {
          if (a.definitionMatches === false) {
            details.push(
              t('executionTask.validation.detail.identityKind', {
                actual: identityKind(a.generationType, a.defaultOnNull),
                recorded: identityKind(
                  a.recordedGenerationType,
                  a.recordedDefaultOnNull,
                ),
              }),
            );
          }
          if (!a.nextValueClear) {
            details.push(
              t('executionTask.validation.detail.identityNextTaken', {
                next: dash(a.startWithAfter),
                max: dash(a.maxValue),
              }),
            );
          }
        }
        return { key: name, name, detail: details.join(' ') };
      });
    case 'pk':
      return p.pk.map((k) => {
        const details: string[] = [];
        if (k.duplicatePkCount > 0) {
          details.push(
            t('executionTask.validation.detail.pkDuplicates', {
              count: k.duplicatePkCount,
            }),
          );
        }
        if (k.duplicatePkCount < 0) {
          details.push(t('executionTask.validation.detail.pkUnread'));
        }
        if (!k.constraintEnabled) {
          details.push(t('executionTask.validation.detail.pkDisabled'));
        }
        if (!k.indexValid) {
          details.push(t('executionTask.validation.detail.pkIndexInvalid'));
        }
        return {
          key: k.tableName,
          name: k.tableName,
          detail: details.join(' '),
        };
      });
  }
}

/** One table per kind of difference. With `limit`, each lists that many and
 * says how many more there are. */
const ProblemTables: React.FC<{
  summary: ValidationSummary;
  limit?: number;
}> = ({ summary, limit }) => {
  const { t } = useTranslation('engine-database');
  const kinds = PROBLEM_KINDS.filter(
    (kind) => summary.problems[kind].length > 0,
  );
  return (
    <>
      {kinds.map((kind) => {
        const items = problemItems(t, summary, kind);
        const shown = limit === undefined ? items : items.slice(0, limit);
        return (
          <SpaceBetween key={kind} size="xxs">
            <Table
              variant="embedded"
              items={shown}
              trackBy="key"
              header={
                <Box variant="h4">
                  {t(`executionTask.validation.kind.${kind}`)}
                </Box>
              }
              columnDefinitions={[
                {
                  id: 'name',
                  header: t('executionTask.validation.column.name'),
                  cell: (item) => item.name,
                },
                {
                  id: 'detail',
                  header: t('executionTask.validation.column.detail'),
                  cell: (item) => item.detail,
                },
              ]}
            />
            {shown.length < items.length && (
              <Box variant="small">
                {t('executionTask.validation.confirm.more', {
                  count: items.length - shown.length,
                })}
              </Box>
            )}
          </SpaceBetween>
        );
      })}
    </>
  );
};

/** What did not match, for each database that has anything; what matched is
 * only counted. */
export const ValidationDetails: React.FC<{
  databases: ValidatedDatabase[];
}> = ({ databases }) => {
  const { t } = useTranslation('engine-database');
  if (databases.length === 0) return null;
  return (
    <SpaceBetween size="s">
      <Box variant="h3">{t('executionTask.validation.detailsHeader')}</Box>
      {databases.map(({ dbIdentifier, validation }) => {
        const summary = summarizeValidation(validation);
        return (
          <ExpandableSection
            key={dbIdentifier}
            headerText={dbIdentifier}
            headerDescription={t(
              `executionTask.validation.verdict.${summary.verdict}`,
            )}
          >
            <SpaceBetween size="m">
              <Box variant="small">
                {t('executionTask.validation.matched', {
                  tables: summary.matched.tables,
                  sequences: summary.matched.sequences,
                  identity: summary.matched.identityColumns,
                })}
              </Box>
              {summary.hazards.identityRecordMissing && (
                <Box variant="p">
                  {t('executionTask.validation.hazards.identityRecordMissing', {
                    db: dbIdentifier,
                  })}
                </Box>
              )}
              <ProblemTables summary={summary} />
            </SpaceBetween>
          </ExpandableSection>
        );
      })}
    </SpaceBetween>
  );
};
