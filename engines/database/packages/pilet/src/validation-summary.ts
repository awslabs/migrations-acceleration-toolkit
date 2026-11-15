/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * A database's "Compare source and target data" result, summarised for the
 * page that decides on cutover (UA3) and for the comparison's own page (06
 * §6.16). Kept apart from the components so the rules can be tested without a
 * DOM.
 *
 * Three verdicts, not two: a table whose checksum could not be computed (a
 * column no hash can read, such as LONG or an object type) fails the
 * comparison even when the data moved intact, so it is shown as not verified
 * rather than as a mismatch. Whether
 * the comparison passed is the engine's `overallPassed`, unchanged.
 */

/** The engine's DataValidationOutputSchema, as far as the page reads it. */
export interface ValidationOutput {
  overallPassed: boolean;
  rowCountResults: Array<{
    tableName: string;
    sourceCount: number | null;
    targetCount: number | null;
    match: boolean;
  }>;
  checksumResults: Array<{
    tableName: string;
    sourceChecksum: string | null;
    targetChecksum: string | null;
    sourceError?: string | null;
    targetError?: string | null;
    match: boolean;
  }>;
  sequenceAdjustments: Array<{
    sequenceName: string;
    /** A decimal string; a number in an output from before sequences
     * were carried as strings. */
    sourceLastNumber: string | number | null;
    targetLastNumberBefore: string | number | null;
    targetLastNumberAfter: string | number | null;
    missingOnTarget?: boolean;
    adjusted: boolean;
    skippedReason?: 'row-count-mismatch';
  }>;
  identityAdjustments?: Array<{
    tableName: string;
    columnName: string;
    recordedGenerationType: 'ALWAYS' | 'BY DEFAULT' | null;
    recordedDefaultOnNull: boolean | null;
    generationType: 'ALWAYS' | 'BY DEFAULT' | null;
    defaultOnNull: boolean | null;
    startWithBefore: number | null;
    startWithAfter: number | null;
    maxValue: number | null;
    restored: boolean;
    definitionMatches: boolean | null;
    nextValueClear: boolean;
    missingOnTarget: boolean;
  }>;
  identityRecordFound?: boolean;
  pkIntegrityResults: Array<{
    tableName: string;
    duplicatePkCount: number;
    constraintEnabled: boolean;
    indexValid: boolean;
  }>;
}

type RowCount = ValidationOutput['rowCountResults'][number];
type Checksum = ValidationOutput['checksumResults'][number];
type Sequence = ValidationOutput['sequenceAdjustments'][number];
type Identity = NonNullable<ValidationOutput['identityAdjustments']>[number];
type Pk = ValidationOutput['pkIntegrityResults'][number];

export type ValidationVerdict = 'passed' | 'unverified' | 'failed';

export interface ValidationSummary {
  verdict: ValidationVerdict;
  /** Only what did not match, per kind. */
  problems: {
    rowCount: RowCount[];
    checksum: Checksum[];
    checksumNotComputed: Checksum[];
    sequenceMissing: Sequence[];
    sequenceNotRestarted: Sequence[];
    identity: Identity[];
    pk: Pk[];
  };
  /** How much matched, so a page listing only problems still says how much
   * was compared. */
  matched: { tables: number; sequences: number; identityColumns: number };
  /** What makes inserts collide, or behave differently, once the application
   * is switched to the Target. */
  hazards: {
    sequencesNotRestarted: string[];
    identityNextTaken: string[];
    identityRecordMissing: boolean;
  };
}

export type ValidationProblemKind = keyof ValidationSummary['problems'];

/** The order the kinds are listed in. */
export const PROBLEM_KINDS: ValidationProblemKind[] = [
  'rowCount',
  'checksum',
  'checksumNotComputed',
  'sequenceMissing',
  'sequenceNotRestarted',
  'identity',
  'pk',
];

function notComputed(c: Checksum): boolean {
  return (
    !c.match &&
    (c.sourceChecksum === null || c.targetChecksum === null) &&
    !!(c.sourceError || c.targetError)
  );
}

function identityProblem(a: Identity): boolean {
  return (
    a.missingOnTarget || !a.nextValueClear || a.definitionMatches === false
  );
}

function pkProblem(p: Pk): boolean {
  return p.duplicatePkCount !== 0 || !p.constraintEnabled || !p.indexValid;
}

export function summarizeValidation(
  output: ValidationOutput,
): ValidationSummary {
  const identity = output.identityAdjustments ?? [];
  const problems: ValidationSummary['problems'] = {
    rowCount: output.rowCountResults.filter((r) => !r.match),
    checksum: output.checksumResults.filter((c) => !c.match && !notComputed(c)),
    checksumNotComputed: output.checksumResults.filter(notComputed),
    sequenceMissing: output.sequenceAdjustments.filter(
      (s) => s.missingOnTarget,
    ),
    sequenceNotRestarted: output.sequenceAdjustments.filter(
      (s) => !s.missingOnTarget && s.skippedReason === 'row-count-mismatch',
    ),
    identity: identity.filter(identityProblem),
    pk: output.pkIntegrityResults.filter(pkProblem),
  };
  const identityRecordMissing = output.identityRecordFound === false;

  const onlyUnverified =
    problems.checksumNotComputed.length > 0 &&
    !identityRecordMissing &&
    PROBLEM_KINDS.every(
      (kind) => kind === 'checksumNotComputed' || problems[kind].length === 0,
    );
  const verdict: ValidationVerdict = output.overallPassed
    ? 'passed'
    : onlyUnverified
      ? 'unverified'
      : 'failed';

  return {
    verdict,
    problems,
    matched: {
      tables: output.rowCountResults.filter((r) => r.match).length,
      sequences: output.sequenceAdjustments.filter(
        (s) => !s.missingOnTarget && !s.skippedReason,
      ).length,
      identityColumns: identity.filter((a) => !identityProblem(a)).length,
    },
    hazards: {
      sequencesNotRestarted: problems.sequenceNotRestarted.map(
        (s) => s.sequenceName,
      ),
      identityNextTaken: identity
        .filter((a) => !a.missingOnTarget && !a.nextValueClear)
        .map((a) => `${a.tableName}.${a.columnName}`),
      identityRecordMissing,
    },
  };
}

export function hasHazards(summary: ValidationSummary): boolean {
  const { hazards } = summary;
  return (
    hazards.sequencesNotRestarted.length > 0 ||
    hazards.identityNextTaken.length > 0 ||
    hazards.identityRecordMissing
  );
}

/** An identity column's kind as it would be written in DDL. */
export function identityKind(
  generationType: 'ALWAYS' | 'BY DEFAULT' | null,
  defaultOnNull: boolean | null,
): string {
  if (generationType === null) return '—';
  return generationType === 'BY DEFAULT' && defaultOnNull
    ? 'BY DEFAULT ON NULL'
    : generationType;
}

/** Whether an Async Task output is a comparison result (an AF3 output). */
export function isValidationOutput(value: unknown): value is ValidationOutput {
  const v = value as Partial<ValidationOutput> | null | undefined;
  return (
    !!v &&
    typeof v.overallPassed === 'boolean' &&
    Array.isArray(v.rowCountResults) &&
    Array.isArray(v.checksumResults) &&
    Array.isArray(v.sequenceAdjustments) &&
    Array.isArray(v.pkIntegrityResults)
  );
}
