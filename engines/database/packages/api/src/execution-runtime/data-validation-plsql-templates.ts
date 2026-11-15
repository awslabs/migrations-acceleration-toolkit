/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * PL/SQL block builders for Phase 9 Data Validation (§5.5 F3). Pure string
 * templates — no I/O. Run via sqlplus-executor.ts's runSqlInline against
 * the Target (always) or Source (Hybrid mode only, §6.7.4) connection.
 * Each block loops every table/sequence owned by any of `schemaOwners`
 * dynamically (via ALL_TAB_COLUMNS/ALL_TABLES/ALL_SEQUENCES) rather than
 * requiring a hardcoded table list — the same schema-wide approach
 * test-validate.ts's DBA guidance used manually (Stage 5), now automated.
 *
 * Every emitted object name is owner-qualified (`OWNER.TABLE`,
 * `OWNER.SEQUENCE`): the schemas come from the inventory record's
 * `migrationSchemas` (resolveMigrationSchemas) and a DataPump move commonly
 * carries several, where the same table name in two schemas would otherwise
 * collide into a single comparison key and silently hide a mismatch.
 */
import { SERVEROUTPUT_HEADER } from './datapump-plsql-templates.js';

/** Oracle identifiers as they appear in ALL_TABLES/ALL_SEQUENCES.OWNER — the
 * schema list is inventory data (CSV-editable, §Review Inventory) that lands
 * inside a literal IN-list, so anything that isn't a plain identifier is
 * rejected rather than concatenated into SQL. */
const ORACLE_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_$#]*$/;

function assertIdentifiers(schemaOwners: string[]): void {
  if (schemaOwners.length === 0) {
    throw new Error(
      'No schema owners given for a Data Validation query — at least one is required.',
    );
  }
  const invalid = schemaOwners.filter((s) => !ORACLE_IDENTIFIER_RE.test(s));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid Oracle schema name(s) for Data Validation: ${invalid.join(', ')}`,
    );
  }
}

/** `'A','B'` for an IN-list of OWNER values. */
export function ownerInList(schemaOwners: string[]): string {
  assertIdentifiers(schemaOwners);
  return schemaOwners.map((s) => `'${s}'`).join(',');
}

/** The tables a Data Validation query loops over. A nested table column's
 * storage table (`nested = 'YES'`) is left out: its rows are the parent
 * column's elements, which the parent table's checksum already covers, and
 * Oracle does not promise it can be queried on its own. */
function tableListSql(schemaOwners: string[]): string {
  return `SELECT owner, table_name FROM all_tables WHERE owner IN (${ownerInList(schemaOwners)}) AND nested = 'NO' ORDER BY owner, table_name`;
}

/** Row count for every table in the given schemas, printed as
 * `MAT_ROWCOUNT:<owner>.<table>=<count>` lines MAT parses with
 * parseRowCounts. */
export function buildRowCountSql(schemaOwners: string[]): string {
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_count NUMBER;
BEGIN
  FOR t IN (${tableListSql(schemaOwners)}) LOOP
    EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM "' || t.owner || '"."' || t.table_name || '"' INTO v_count;
    DBMS_OUTPUT.PUT_LINE('MAT_ROWCOUNT:' || t.owner || '.' || t.table_name || '=' || v_count);
  END LOOP;
END;
/
EXIT;
`.trim();
}

export function parseRowCounts(
  stdout: string,
): Array<{ tableName: string; count: number }> {
  const results: Array<{ tableName: string; count: number }> = [];
  const re = /MAT_ROWCOUNT:(\S+)=(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stdout)) !== null) {
    results.push({ tableName: match[1], count: parseInt(match[2], 10) });
  }
  return results;
}

/** Checksum for every table in the given schemas — hashes every column per
 * row, joins the column hashes and sums ORA_HASH over the join, so no
 * hardcoded "critical columns" list is needed. Printed as
 * `MAT_CHECKSUM:<owner>.<table>=<hash>` lines, or
 * `MAT_CHECKSUM_ERROR:<owner>.<table>=<reason>` for a table whose checksum
 * could not be computed.
 *
 * Each column is hashed on its own, by type, before the join (E-6). The join
 * used to be of `TO_CHAR(column)`, which fails outright on RAW, ROWID and
 * UROWID (ORA-00932) and on a CLOB over 4000 bytes (ORA-22835), and whose
 * result is held to SQL's 4000-byte string limit — a single RAW(2000) as hex
 * is 4000 characters (ORA-01489). A RAW or LOB column therefore left every
 * table holding one unverified, and AF3 failed on a database that had moved
 * intact. Measured per type on Oracle 23ai Free:
 *  - ORA_HASH takes the scalar types, RAW, ROWID, UROWID and collections
 *    (VARRAY, nested table), so they go through it directly.
 *  - It refuses LOBs, which DBMS_CRYPTO.HASH reads to the end instead (SHA-1,
 *    `3`: SQL cannot name the package constant). Reading to the end is what
 *    catches a LOB DMS truncated during CDC (measured: limited LOB mode cut a
 *    100 KB CLOB to 32768 bytes without failing the task), where a prefix
 *    would match. A CLOB is converted to AL32UTF8 before it is hashed, so the
 *    two databases' character sets do not enter into it. MAT's Export user
 *    already needs EXECUTE on DBMS_CRYPTO for the dump's SHA-256, and the RDS
 *    master user has it. Without the grant the statement fails with ORA-00904,
 *    which is reported as NO_DBMS_CRYPTO for a table with a LOB column.
 *  - LONG, LONG RAW, BFILE, XMLTYPE, REF and object types take neither, and a
 *    single such column makes the whole statement fail. The table is reported
 *    as `UNSUPPORTED_TYPE:<type>` instead of an anonymous ORA-00932, and like
 *    any other error it counts as not verified.
 * The `|` between column hashes keeps `12`+`3` from reading as `1`+`23`.
 *
 * The expression buffer is VARCHAR2(32767) — a PL/SQL local, so it is not held
 * to SQL's 4000-byte VARCHAR2 limit. A failure there is reported as
 * EXPR_TOO_LONG so an expression that outgrows even 32767 bytes is legible
 * rather than anonymous; before, a bare MAT_CHECKSUM_ERROR line was dropped by
 * parseChecksums and the table read exactly like one that matched. The joined
 * hashes themselves still meet the 4000-byte limit at roughly 360 columns,
 * which surfaces as ORA-1489. */
export function buildChecksumSql(schemaOwners: string[]): string {
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_checksum NUMBER;
  v_concat_expr VARCHAR2(32767);
  v_unsupported VARCHAR2(128);
  v_uses_crypto BOOLEAN;
BEGIN
  FOR t IN (${tableListSql(schemaOwners)}) LOOP
    BEGIN
      v_concat_expr := '';
      v_unsupported := NULL;
      v_uses_crypto := FALSE;
      FOR c IN (SELECT tc.column_name, tc.data_type, tc.data_type_mod, tc.data_type_owner, ty.typecode
                  FROM all_tab_columns tc
                  LEFT JOIN all_types ty ON ty.owner = tc.data_type_owner AND ty.type_name = tc.data_type
                 WHERE tc.owner = t.owner AND tc.table_name = t.table_name ORDER BY tc.column_id) LOOP
        IF c.data_type IN ('LONG', 'LONG RAW', 'BFILE', 'XMLTYPE') OR c.data_type_mod IS NOT NULL
           OR (c.data_type_owner IS NOT NULL AND NVL(c.typecode, 'OBJECT') <> 'COLLECTION') THEN
          v_unsupported := REPLACE(c.data_type, ' ', '_');
          EXIT;
        END IF;
        IF v_concat_expr IS NOT NULL AND LENGTH(v_concat_expr) > 0 THEN
          v_concat_expr := v_concat_expr || ' || ''|'' || ';
        END IF;
        IF c.data_type IN ('CLOB', 'NCLOB', 'BLOB') THEN
          v_concat_expr := v_concat_expr || 'CASE WHEN "' || c.column_name || '" IS NULL THEN ''-'' ELSE RAWTOHEX(DBMS_CRYPTO.HASH("' || c.column_name || '", 3)) END';
          v_uses_crypto := TRUE;
        ELSE
          v_concat_expr := v_concat_expr || 'NVL(TO_CHAR(ORA_HASH("' || c.column_name || '")), ''-'')';
        END IF;
      END LOOP;
      IF v_unsupported IS NOT NULL THEN
        DBMS_OUTPUT.PUT_LINE('MAT_CHECKSUM_ERROR:' || t.owner || '.' || t.table_name || '=UNSUPPORTED_TYPE:' || v_unsupported);
        CONTINUE;
      END IF;
      IF v_concat_expr IS NULL OR LENGTH(v_concat_expr) = 0 THEN
        CONTINUE;
      END IF;
      EXECUTE IMMEDIATE 'SELECT SUM(ORA_HASH(' || v_concat_expr || ')) FROM "' || t.owner || '"."' || t.table_name || '"' INTO v_checksum;
      DBMS_OUTPUT.PUT_LINE('MAT_CHECKSUM:' || t.owner || '.' || t.table_name || '=' || NVL(TO_CHAR(v_checksum), '0'));
    EXCEPTION
      WHEN VALUE_ERROR THEN
        DBMS_OUTPUT.PUT_LINE('MAT_CHECKSUM_ERROR:' || t.owner || '.' || t.table_name || '=EXPR_TOO_LONG');
      WHEN OTHERS THEN
        IF SQLCODE = -904 AND v_uses_crypto THEN
          DBMS_OUTPUT.PUT_LINE('MAT_CHECKSUM_ERROR:' || t.owner || '.' || t.table_name || '=NO_DBMS_CRYPTO');
        ELSE
          DBMS_OUTPUT.PUT_LINE('MAT_CHECKSUM_ERROR:' || t.owner || '.' || t.table_name || '=ORA' || SQLCODE);
        END IF;
    END;
  END LOOP;
END;
/
EXIT;
`.trim();
}

export function parseChecksums(
  stdout: string,
): Array<{ tableName: string; checksum: string }> {
  const results: Array<{ tableName: string; checksum: string }> = [];
  const re = /MAT_CHECKSUM:(\S+)=(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stdout)) !== null) {
    results.push({ tableName: match[1], checksum: match[2] });
  }
  return results;
}

/**
 * Tables whose checksum could not be computed, from buildChecksumSql's
 * `MAT_CHECKSUM_ERROR:<owner>.<table>=<reason>` lines.
 *
 * These are read alongside parseChecksums rather than ignored: a table that
 * errored on both sides produces no MAT_CHECKSUM line at all, so without this
 * it would drop out of the comparison entirely and count as verified. The
 * reason defaults to `UNKNOWN` for the older bare form of the line, which
 * carried no `=<reason>` suffix.
 */
export function parseChecksumErrors(
  stdout: string,
): Array<{ tableName: string; error: string }> {
  const results: Array<{ tableName: string; error: string }> = [];
  const re = /MAT_CHECKSUM_ERROR:([^\s=]+)(?:=(\S+))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stdout)) !== null) {
    results.push({ tableName: match[1], error: match[2] ?? 'UNKNOWN' });
  }
  return results;
}

/** Sequence last_number and increment for every sequence in the given
 * schemas, printed as `MAT_SEQUENCE:<owner>.<name>=<lastNumber>,<incrementBy>`
 * lines. The increment says which way "one past" lies (sequenceRestartValue).
 *
 * Identity columns' sequences are left out: DataPump recreates them under new
 * `ISEQ$$_*` names, so they never pair up by name, and `ALTER SEQUENCE`
 * refuses them (ORA-32793). identity-columns.ts handles them through the
 * table instead. An identity sequence belongs to the table's owner. */
export function buildSequenceLastNumberSql(schemaOwners: string[]): string {
  const owners = ownerInList(schemaOwners);
  return `
${SERVEROUTPUT_HEADER}
BEGIN
  FOR s IN (
    SELECT sequence_owner, sequence_name, last_number, increment_by FROM all_sequences
     WHERE sequence_owner IN (${owners})
       AND (sequence_owner, sequence_name) NOT IN (
             SELECT owner, sequence_name FROM all_tab_identity_cols WHERE owner IN (${owners}))
     ORDER BY sequence_owner, sequence_name
  ) LOOP
    DBMS_OUTPUT.PUT_LINE('MAT_SEQUENCE:' || s.sequence_owner || '.' || s.sequence_name || '=' || s.last_number || ',' || s.increment_by);
  END LOOP;
END;
/
EXIT;
`.trim();
}

/** `lastNumber` is a bigint: an Oracle sequence reaches 28 digits, and a JS
 * number rounds past 2^53, which would restart the Target below the Source.
 * Both numbers may be negative: a descending sequence, or one that started
 * below zero, would otherwise not match and drop out of the comparison
 * without a word. */
export function parseSequenceLastNumbers(
  stdout: string,
): Array<{ sequenceName: string; lastNumber: bigint; incrementBy: bigint }> {
  const results: Array<{
    sequenceName: string;
    lastNumber: bigint;
    incrementBy: bigint;
  }> = [];
  const re = /MAT_SEQUENCE:(\S+)=(-?\d+),(-?\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stdout)) !== null) {
    results.push({
      sequenceName: match[1],
      lastNumber: BigInt(match[2]),
      incrementBy: BigInt(match[3]),
    });
  }
  return results;
}

/** Where a Target sequence restarts: one past the Source's `last_number`, in
 * the sequence's own direction. `last_number` is the end of the cache the
 * sequence has not issued yet, so one past it has never been issued. For a
 * descending sequence that end is the low one: `last_number + 1` would land
 * back inside the Source's cache (measured on 26ai Free: CACHE 20 after
 * issuing 1000 to 998 shows 980, and 981 is still cached). */
export function sequenceRestartValue(
  lastNumber: bigint,
  incrementBy: bigint,
): bigint {
  return incrementBy < 0n ? lastNumber - 1n : lastNumber + 1n;
}

/** Restarts a Target sequence at `startWith` (§5.5 F3's "sequence-value
 * re-set"): `ALTER SEQUENCE … RESTART START WITH`, one statement that keeps the
 * sequence's INCREMENT BY, CACHE, MAXVALUE and ORDER (measured on 26ai Free,
 * 07 §7.4). The caller passes sequenceRestartValue: the Source's last_number
 * + 1 for an ascending sequence, as the AWS cutover procedure does, and - 1 for
 * a descending one.
 *
 * This replaced an INCREMENT BY <delta> / NEXTVAL / INCREMENT BY 1 sequence,
 * which always left the sequence at INCREMENT BY 1 whatever it had been, and
 * left it at the delta if the middle statement failed. */
export function buildRestartSequenceSql(
  schemaOwner: string,
  sequenceName: string,
  startWith: bigint,
): string {
  assertIdentifiers([schemaOwner, sequenceName]);
  return `
WHENEVER SQLERROR EXIT FAILURE
ALTER SEQUENCE "${schemaOwner}"."${sequenceName}" RESTART START WITH ${startWith};
EXIT;
`.trim();
}

/** Target-only PK integrity check (§5.5 F3's "PK consistency") — for every
 * table with a PRIMARY KEY constraint, reports duplicate PK values (a DMS
 * CDC apply anomaly) and whether the constraint + its supporting index
 * are ENABLED/VALID (a post-Import constraint-state regression). Printed
 * as `MAT_PK:<owner>.<table>=<dupCount>,<constraintEnabled>,<indexValid>`
 * lines. */
export function buildPkIntegritySql(schemaOwners: string[]): string {
  return `
${SERVEROUTPUT_HEADER}
DECLARE
  v_dup_count NUMBER;
  v_pk_cols VARCHAR2(4000);
  v_constraint_status VARCHAR2(10);
  v_index_name VARCHAR2(128);
  v_index_status VARCHAR2(10);
BEGIN
  FOR pk IN (
    SELECT c.owner, c.table_name, c.constraint_name, c.status
    FROM all_constraints c
    WHERE c.owner IN (${ownerInList(schemaOwners)}) AND c.constraint_type = 'P'
    ORDER BY c.owner, c.table_name
  ) LOOP
    v_constraint_status := pk.status;

    SELECT LISTAGG('"' || column_name || '"', ',') WITHIN GROUP (ORDER BY position)
    INTO v_pk_cols
    FROM all_cons_columns
    WHERE owner = pk.owner AND constraint_name = pk.constraint_name;

    BEGIN
      EXECUTE IMMEDIATE
        'SELECT COUNT(*) FROM (SELECT ' || v_pk_cols || ', COUNT(*) c FROM "' || pk.owner || '"."' || pk.table_name || '"' ||
        ' GROUP BY ' || v_pk_cols || ' HAVING COUNT(*) > 1)'
      INTO v_dup_count;
    EXCEPTION WHEN OTHERS THEN
      v_dup_count := -1;
    END;

    BEGIN
      SELECT index_name, status INTO v_index_name, v_index_status
      FROM all_indexes
      WHERE table_owner = pk.owner AND table_name = pk.table_name
        AND index_name = (
          SELECT index_name FROM all_constraints
          WHERE owner = pk.owner AND constraint_name = pk.constraint_name
        );
    EXCEPTION WHEN NO_DATA_FOUND THEN
      v_index_status := 'UNKNOWN';
    END;

    DBMS_OUTPUT.PUT_LINE('MAT_PK:' || pk.owner || '.' || pk.table_name || '=' || v_dup_count || ',' ||
      CASE WHEN v_constraint_status = 'ENABLED' THEN '1' ELSE '0' END || ',' ||
      CASE WHEN v_index_status = 'VALID' THEN '1' ELSE '0' END);
  END LOOP;
END;
/
EXIT;
`.trim();
}

export function parsePkIntegrityResults(stdout: string): Array<{
  tableName: string;
  duplicatePkCount: number;
  constraintEnabled: boolean;
  indexValid: boolean;
}> {
  const results: Array<{
    tableName: string;
    duplicatePkCount: number;
    constraintEnabled: boolean;
    indexValid: boolean;
  }> = [];
  const re = /MAT_PK:(\S+)=(-?\d+),([01]),([01])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stdout)) !== null) {
    results.push({
      tableName: match[1],
      duplicatePkCount: parseInt(match[2], 10),
      constraintEnabled: match[3] === '1',
      indexValid: match[4] === '1',
    });
  }
  return results;
}
