/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * What an Oracle `dbIdentifier` may hold. The execution tasks name things after it: the
 * DataPump dump file `<dbIdentifier>-<migrationId>.dmp` (an S3 object key and a
 * file in an Oracle DIRECTORY) and the database's own store directory. A `/`,
 * as in `ORCLCDB/PDB1`, fits neither.
 */
export const ORACLE_DB_IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * A CDB/PDB pair written with a slash, as the inventory template once
 * suggested (`ORCLCDB/PDB1`), with the slash turned into an underscore
 * (`ORCLCDB_PDB1`). Applied where an operator enters the identifier, and
 * stored that way, so the dump file and every page carry the same name. Only
 * the slash is rewritten: anything else the rule refuses is refused, since
 * quietly mending, say, a quote would let a wrong value through.
 */
export function normalizeOracleDbIdentifier(dbIdentifier: string): string {
  return dbIdentifier.replaceAll('/', '_');
}

/** {@link normalizeOracleDbIdentifier} for an inventory record; SQL Server
 * records are named differently and are left as they are. */
export function normalizeRecordDbIdentifier<
  T extends { dbIdentifier: string; sourceEngine?: string },
>(record: T): T {
  if (record.sourceEngine === 'sqlserver') return record;
  const dbIdentifier = normalizeOracleDbIdentifier(record.dbIdentifier);
  return dbIdentifier === record.dbIdentifier
    ? record
    : { ...record, dbIdentifier };
}

/**
 * Why `dbIdentifier` cannot be used for an Oracle database, or undefined when
 * it can. Checked where an operator enters it — the inventory CSV and the
 * record edits — after the slash is replaced, so the mistake shows up there,
 * not at A1 after Assessment and wave planning.
 */
export function oracleDbIdentifierProblem(
  dbIdentifier: string,
): string | undefined {
  if (ORACLE_DB_IDENTIFIER_RE.test(dbIdentifier)) return undefined;
  return (
    `Database Identifier '${dbIdentifier}' must be letters, digits, dots, underscores or hyphens, ` +
    'starting with a letter or digit, at most 128 characters, because the DataPump dump file this database is exported to is named after it. ' +
    'A slash is turned into an underscore (ORCLCDB/PDB1 becomes ORCLCDB_PDB1).'
  );
}

/** {@link oracleDbIdentifierProblem} for an inventory record; SQL Server
 * records are named differently and are not checked. */
export function recordDbIdentifierProblem(record: {
  dbIdentifier: string;
  sourceEngine?: string;
}): string | undefined {
  if (record.sourceEngine === 'sqlserver') return undefined;
  return oracleDbIdentifierProblem(record.dbIdentifier);
}

/**
 * The name execution gives a database's AWS resources and IaC project:
 * `<projectName>-rds`, `-migration`, `-network`, its secrets, executor role and
 * ExternalId. `dbIdentifier` lower-cased, with anything but letters, digits and
 * hyphens turned into a hyphen — so several identifiers map onto one name
 * (`ORCLCDB_PDB1`, `ORCLCDB-PDB1`, `orclcdb.pdb1`), and uniqueness is checked
 * on it as well as on the identifier.
 */
export function sanitizeProjectName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The longest name the IaC gives a stack: `<projectName>-migration-sync`.
 * CloudFormation caps a stack name at 128 characters. */
const LONGEST_STACK_SUFFIX = '-migration-sync';
const STACK_NAME_MAX_LENGTH = 128;
export const PROJECT_NAME_MAX_LENGTH =
  STACK_NAME_MAX_LENGTH - LONGEST_STACK_SUFFIX.length;

/**
 * Why `dbIdentifier`'s projectName cannot name the database's CloudFormation
 * stacks, or undefined when it can. A stack name must start with a letter and
 * fit 128 characters; the projectName already holds only letters, digits and
 * single hyphens. Checked at IaC generation for every database, Oracle or SQL
 * Server, since every one gets these stacks.
 */
export function projectNameProblem(dbIdentifier: string): string | undefined {
  const projectName = sanitizeProjectName(dbIdentifier);
  if (!/^[a-z]/.test(projectName)) {
    return (
      `Database Identifier '${dbIdentifier}' gives the project name '${projectName}', which does not start with a letter: ` +
      `its CloudFormation stacks are named after it (${projectName}-rds and others), and a stack name must start with one.`
    );
  }
  if (projectName.length > PROJECT_NAME_MAX_LENGTH) {
    return (
      `Database Identifier '${dbIdentifier}' gives a project name of ${projectName.length} characters: ` +
      `its CloudFormation stacks are named after it, and ${PROJECT_NAME_MAX_LENGTH} is the most that fits ` +
      `<project name>${LONGEST_STACK_SUFFIX} in the 128 a stack name may have.`
    );
  }
  return undefined;
}

/** What two databases of one inventory must not share: their projectName, or
 * the identifier itself when it has none (punctuation only). */
export function dbIdentifierKey(dbIdentifier: string): string {
  return sanitizeProjectName(dbIdentifier) || dbIdentifier;
}

/** Why `dbIdentifier` cannot sit beside `other`, a different identifier with
 * the same projectName. */
export function sharedProjectNameProblem(
  dbIdentifier: string,
  other: string,
): string {
  return (
    `Database Identifier '${dbIdentifier}' gives the same AWS resource name '${dbIdentifierKey(dbIdentifier)}' as '${other}': ` +
    "MAT names each database's stacks, secrets and role after it in lower case, with every character other than a letter, digit or hyphen turned into a hyphen, " +
    'so the second deployment would overwrite the first. Make the two differ by more than case or punctuation.'
  );
}

/**
 * Why `dbIdentifier` cannot be given to the record at `index`: another record
 * of the inventory already has it, or one that gives the same projectName.
 * Each database's dump file, DataPump job, stored values and place on a wave
 * are keyed by the identifier, and its AWS resources by the projectName, so
 * two records sharing either would overwrite each other.
 */
export function dbIdentifierInUse(
  records: ReadonlyArray<{ dbIdentifier: string }>,
  index: number,
  dbIdentifier: string,
): string | undefined {
  const key = dbIdentifierKey(dbIdentifier);
  const other = records.find(
    (r, i) => i !== index && dbIdentifierKey(r.dbIdentifier) === key,
  );
  if (!other) return undefined;
  if (other.dbIdentifier !== dbIdentifier) {
    return sharedProjectNameProblem(dbIdentifier, other.dbIdentifier);
  }
  return `Database Identifier '${dbIdentifier}' is already used by another database in this inventory. Give each database its own, e.g. <CDB>_<PDB>.`;
}

/**
 * The identifier rules of a record edit — the slash replaced, then
 * {@link recordDbIdentifierProblem} and {@link dbIdentifierInUse} — applied
 * only when the edit changes the identifier stored at `index`. An edit of
 * anything else, an include toggle among them, leaves a record saved before
 * these rules as it is: renaming it would quietly change the entity id a wave
 * already holds, and refusing it would leave the record impossible to edit or
 * exclude. IaC generation checks what was left (`generate-iac.ts`), before
 * anything is written.
 */
export function checkEditedDbIdentifier<
  T extends { dbIdentifier: string; sourceEngine?: string },
>(
  records: ReadonlyArray<{ dbIdentifier: string }>,
  index: number,
  edited: T,
): { record: T; problem?: undefined } | { problem: string } {
  const stored = records[index]?.dbIdentifier;
  if (edited.dbIdentifier === stored) return { record: edited };
  const record = normalizeRecordDbIdentifier(edited);
  // `ORCLCDB/PDB1` typed over a stored `ORCLCDB_PDB1` is no change either.
  if (record.dbIdentifier === stored) return { record };
  const problem =
    recordDbIdentifierProblem(record) ??
    dbIdentifierInUse(records, index, record.dbIdentifier);
  return problem ? { problem } : { record };
}

/**
 * The databases of `records` whose projectName another database of the
 * migration (`all`) shares under a different identifier: what IaC generation
 * refuses before writing anything, for an inventory saved before
 * {@link dbIdentifierInUse} compared projectNames. One identifier appearing
 * more than once in `all` is the same database seen from two scopes, not a
 * clash.
 */
export function projectNameClashes(
  records: ReadonlyArray<{ dbIdentifier: string }>,
  all: ReadonlyArray<{ dbIdentifier: string }>,
): string[] {
  const identifiersByKey = new Map<string, Set<string>>();
  for (const { dbIdentifier } of [...all, ...records]) {
    const key = dbIdentifierKey(dbIdentifier);
    const ids = identifiersByKey.get(key) ?? new Set<string>();
    ids.add(dbIdentifier);
    identifiersByKey.set(key, ids);
  }
  const problems: string[] = [];
  for (const { dbIdentifier } of records) {
    const others = [
      ...(identifiersByKey.get(dbIdentifierKey(dbIdentifier)) ?? []),
    ].filter((id) => id !== dbIdentifier);
    if (others.length > 0) {
      problems.push(
        sharedProjectNameProblem(dbIdentifier, others.join("', '")),
      );
    }
  }
  return problems;
}
