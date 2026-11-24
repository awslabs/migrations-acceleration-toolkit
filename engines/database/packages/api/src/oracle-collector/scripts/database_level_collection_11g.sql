-- Oracle Database Level Data Collection Script
-- Compatible with Oracle 11g (Non-CDB only)
-- Simplified version without CDB/PDB features

-- The CSV row is one DBMS_OUTPUT line, and SERVEROUTPUT wraps it at LINESIZE.
-- Migration Schemas alone may reach 3000 characters, and the CSV readers
-- split on newlines, so a wrapped row breaks the file. TRIMSPOOL drops the
-- trailing padding a wide LINESIZE would otherwise add. DBMS_OUTPUT itself
-- refuses a line over 32767 bytes (ORU-10028) and the row is lost, so each of
-- the three OWNER.TABLE lists stops at 9000 bytes: with Migration Schemas'
-- 3000 that leaves some 2700 for every other column.
SET LINESIZE 32767
SET TRIMSPOOL ON
SET PAGESIZE 1000
SET FEEDBACK OFF
SET VERIFY OFF
SET HEADING ON
SET SERVEROUTPUT ON SIZE UNLIMITED

-- Generate dynamic spool filename (11g compatible)
COLUMN spool_filename NEW_VALUE spool_file
SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) || '_' || LOWER(d.NAME) || '_oracle_database_level_data.csv' AS spool_filename 
FROM V$DATABASE d;

SPOOL &spool_file

-- CSV Header
PROMPT Server Name,CDB/DB Name,Database Name,CPU Average 99th Percentile,CPU Maximum 90th Percentile,IOPS Average 99th Percentile,IOPS Maximum 50th Percentile,Throughput Average 99th Percentile (MB/s),Throughput Maximum 50th Percentile (MB/s),SGA+PGA Total (GB),Storage Allocated (GB),Storage Used (GB),Table Count,Views Count,Index Count,SP Count,Function Count,Triggers Count,Table w/o PK,RedoRate Average 99th Percentile (MB/s),RedoRate Maximum 50th Percentile (MB/s),Log Mode,Supplemental Log Data Min,Supplemental Log Data PK,Supplemental Log Data UI,Supplemental Log Data All,Table Level Supplemental Log Group Count,Identifiers Over 30 Bytes,LOB Column Count,RMAN Retention Policy,RMAN Archivelog Deletion Policy,FRA Size (GB),FRA Used (GB),Oldest Archived Log SCN,Oldest Archived Log Age (Days),Migration Schemas,Tables w/o PK or UK,Tables w/o PK or UK List,Tables w/ DMS-Unsupported Types,Tables w/ DMS-Unsupported Types List,Table w/o PK List

-- Database Level Data Collection
DECLARE
    v_server_name VARCHAR2(100);
    v_cdb_name VARCHAR2(100);
    v_database_name VARCHAR2(100);
    v_cpu_avg_99 NUMBER;
    v_cpu_max_90 NUMBER;
    v_iops_avg_99 NUMBER;
    v_iops_max_50 NUMBER;
    v_throughput_avg_99 NUMBER;
    v_throughput_max_50 NUMBER;
    v_sga_pga_total NUMBER;
    v_storage_allocated NUMBER;
    v_storage_used NUMBER;
    v_table_count NUMBER;
    v_view_count NUMBER;
    v_index_count NUMBER;
    v_sp_count NUMBER;
    v_function_count NUMBER;
    v_trigger_count NUMBER;
    v_table_no_pk NUMBER;
    v_redo_rate_avg_99 NUMBER;
    v_redo_rate_max_50 NUMBER;
    -- PUBLIC owns the public synonyms; there is no ORACLE_MAINTAINED column
    -- before 12.1, so this list is all the 11g script has.
    v_exclude_schemas VARCHAR2(1000) := '''PUBLIC'',''SYS'',''SYSTEM'',''OUTLN'',''DBSNMP'',''APPQOSSYS'',''DBSFWUSER'',''GGSYS'',''ANONYMOUS'',''CTXSYS'',''DVF'',''DVSYS'',''LBACSYS'',''MDSYS'',''OJVMSYS'',''OLAPSYS'',''ORDDATA'',''ORDSYS'',''WMSYS'',''XDB'',''RDSADMIN'',''AUDSYS'',''DIP'',''MDDATA'',''APEX_PUBLIC_USER'',''SYSRAC'',''SYSDG'',''SYSKM'',''XS$NULL'',''SPATIAL_CSW_ADMIN_USR''';
    -- DMS Pre-flight: archive log mode and supplemental logging, which DMS CDC needs
    v_log_mode VARCHAR2(20);
    v_supp_log_min VARCHAR2(3);
    v_supp_log_pk VARCHAR2(3);
    v_supp_log_ui VARCHAR2(3);
    v_supp_log_all VARCHAR2(3);
    v_supp_log_group_count NUMBER;
    v_identifiers_over_30_bytes NUMBER;
    v_lob_column_count NUMBER;
    v_rman_retention_policy VARCHAR2(200);
    v_rman_deletion_policy VARCHAR2(200);
    v_fra_size_gb NUMBER;
    v_fra_used_gb NUMBER;
    v_oldest_archived_log_scn NUMBER;
    v_oldest_archived_log_age_days NUMBER;
    -- Application schema owners the execution tasks export and validate (design §6.4.1
    -- B1's SCHEMA_EXPR, F3's row-count/checksum comparison). Same exclusion
    -- list as the object counts above, so what gets counted here is what gets
    -- migrated. Emitted comma-separated inside double quotes, the same way
    -- database_features_collection_11g.sql emits Feature Usage.
    v_migration_schemas VARCHAR2(3000);
    -- Tables with neither a primary key nor a unique index on NOT NULL
    -- columns: AWS DMS cannot identify their rows during CDC. Listed as
    -- OWNER.TABLE so they can be narrowed to the final migration schemas.
    -- The count is emitted separately so a list truncated at the column
    -- limit is detected rather than read as complete.
    v_keyless_count NUMBER;
    v_keyless_tables VARCHAR2(9000);
    v_dms_unsupported_count NUMBER;
    v_dms_unsupported_tables VARCHAR2(9000);
    -- Tables without a primary key (Table w/o PK), listed as OWNER.TABLE so
    -- the engine can narrow the count to the final migration schemas; the
    -- count above tells a truncated list from a complete one.
    v_table_no_pk_tables VARCHAR2(9000);
    v_list_limit CONSTANT PLS_INTEGER := 9000;
BEGIN
    -- Get server name
    SELECT HOST_NAME INTO v_server_name FROM V$INSTANCE;
    
    -- Get DB Name
    SELECT NAME INTO v_cdb_name FROM V$DATABASE;
    v_database_name := v_cdb_name;
    
    -- Get CPU metrics (simplified for 11g)
    BEGIN
        SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/100, 2) INTO v_cpu_avg_99
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Host CPU Utilization (%)';
        
        SELECT ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY MAXVAL)/100, 2) INTO v_cpu_max_90
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Host CPU Utilization (%)';
    EXCEPTION
        WHEN OTHERS THEN
            v_cpu_avg_99 := 0;
            v_cpu_max_90 := 0;
    END;
    
    -- Get IOPS metrics (simplified for 11g)
    BEGIN
        SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE), 0) INTO v_iops_avg_99
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec';
        
        SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL), 0) INTO v_iops_max_50
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec';
    EXCEPTION
        WHEN OTHERS THEN
            v_iops_avg_99 := 0;
            v_iops_max_50 := 0;
    END;
    
    -- Get Throughput metrics (simplified for 11g)
    BEGIN
        SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE/1024/1024), 2) INTO v_throughput_avg_99
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec';
        
        SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL/1024/1024), 2) INTO v_throughput_max_50
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec';
    EXCEPTION
        WHEN OTHERS THEN
            v_throughput_avg_99 := 0;
            v_throughput_max_50 := 0;
    END;
    
    -- Get SGA + PGA Total (GB)
    BEGIN
        SELECT ROUND((sga.value + pga.value) / 1024 / 1024 / 1024, 2)
        INTO v_sga_pga_total
        FROM (SELECT SUM(value) as value FROM V$SGA) sga,
             (SELECT value FROM V$PGASTAT WHERE name = 'total PGA allocated') pga;
    EXCEPTION
        WHEN OTHERS THEN
            v_sga_pga_total := 0;
    END;
    
    -- Get Storage Allocated and Used (GB)
    BEGIN
        SELECT
            ROUND(SUM(df.bytes) / 1024 / 1024 / 1024, 2),
            ROUND(SUM(df.bytes - NVL(free.bytes, 0)) / 1024 / 1024 / 1024, 2)
        INTO v_storage_allocated, v_storage_used
        FROM DBA_DATA_FILES df
        LEFT JOIN (
            SELECT file_id, SUM(bytes) as bytes
            FROM DBA_FREE_SPACE
            GROUP BY file_id
        ) free ON df.file_id = free.file_id;
    EXCEPTION
        WHEN OTHERS THEN
            v_storage_allocated := 0;
            v_storage_used := 0;
    END;
    
    -- Get Object Counts (exclude system schemas)
    BEGIN
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_TABLES WHERE OWNER NOT IN (' || v_exclude_schemas || ')' INTO v_table_count;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_VIEWS WHERE OWNER NOT IN (' || v_exclude_schemas || ')' INTO v_view_count;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_INDEXES WHERE OWNER NOT IN (' || v_exclude_schemas || ')' INTO v_index_count;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_PROCEDURES WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OBJECT_TYPE = ''PROCEDURE''' INTO v_sp_count;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_PROCEDURES WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OBJECT_TYPE = ''FUNCTION''' INTO v_function_count;
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM DBA_TRIGGERS WHERE OWNER NOT IN (' || v_exclude_schemas || ')' INTO v_trigger_count;
    EXCEPTION
        WHEN OTHERS THEN
            v_table_count := 0;
            v_view_count := 0;
            v_index_count := 0;
            v_sp_count := 0;
            v_function_count := 0;
            v_trigger_count := 0;
    END;
    
    -- Get Tables without Primary Key, counted and listed as OWNER.TABLE
    DECLARE
        v_tables SYS_REFCURSOR;
        v_entry VARCHAR2(300);
    BEGIN
        v_table_no_pk := 0;
        OPEN v_tables FOR '
            SELECT t.OWNER || ''.'' || t.TABLE_NAME
            FROM DBA_TABLES t
            WHERE t.OWNER NOT IN (' || v_exclude_schemas || ')
              AND NOT EXISTS (
                  SELECT 1 FROM DBA_CONSTRAINTS c
                  WHERE c.OWNER = t.OWNER
                    AND c.TABLE_NAME = t.TABLE_NAME
                    AND c.CONSTRAINT_TYPE = ''P''
              )
            ORDER BY t.OWNER, t.TABLE_NAME
        ';
        LOOP
            FETCH v_tables INTO v_entry;
            EXIT WHEN v_tables%NOTFOUND;
            v_table_no_pk := v_table_no_pk + 1;
            IF v_table_no_pk_tables IS NULL THEN
                v_table_no_pk_tables := v_entry;
            ELSIF LENGTHB(v_table_no_pk_tables) + LENGTHB(v_entry) + 2 <= v_list_limit THEN
                v_table_no_pk_tables := v_table_no_pk_tables || ', ' || v_entry;
            END IF;
        END LOOP;
        CLOSE v_tables;
    EXCEPTION
        WHEN OTHERS THEN
            v_table_no_pk := 0;
            v_table_no_pk_tables := NULL;
    END;
    
    -- Get Redo Rate metrics (simplified for 11g)
    BEGIN
        SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE/1024/1024), 2) INTO v_redo_rate_avg_99
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Redo Generated Per Sec';
        
        SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL/1024/1024), 2) INTO v_redo_rate_max_50
        FROM V$SYSMETRIC_SUMMARY 
        WHERE METRIC_NAME = 'Redo Generated Per Sec';
    EXCEPTION
        WHEN OTHERS THEN
            v_redo_rate_avg_99 := 0;
            v_redo_rate_max_50 := 0;
    END;
    
    -- Get LOG_MODE and Supplemental Logging state (DMS pre-flight; non-Pack view)
    BEGIN
        SELECT LOG_MODE,
               NVL(SUPPLEMENTAL_LOG_DATA_MIN, 'NO'),
               NVL(SUPPLEMENTAL_LOG_DATA_PK, 'NO'),
               NVL(SUPPLEMENTAL_LOG_DATA_UI, 'NO'),
               NVL(SUPPLEMENTAL_LOG_DATA_ALL, 'NO')
        INTO v_log_mode, v_supp_log_min, v_supp_log_pk, v_supp_log_ui, v_supp_log_all
        FROM V$DATABASE;
    EXCEPTION
        WHEN OTHERS THEN
            v_log_mode := 'UNKNOWN';
            v_supp_log_min := 'NO';
            v_supp_log_pk := 'NO';
            v_supp_log_ui := 'NO';
            v_supp_log_all := 'NO';
    END;

    -- Count table-level Supplemental Log Groups (DBA_LOG_GROUPS, non-Pack view)
    BEGIN
        SELECT COUNT(*) INTO v_supp_log_group_count FROM DBA_LOG_GROUPS;
    EXCEPTION
        WHEN OTHERS THEN
            v_supp_log_group_count := 0;
    END;

    -- Count identifiers (table/column names) exceeding 30 bytes
    BEGIN
        EXECUTE IMMEDIATE '
            SELECT COUNT(*) FROM (
                SELECT OWNER, TABLE_NAME AS IDENTIFIER FROM DBA_TABLES
                WHERE OWNER NOT IN (' || v_exclude_schemas || ')
                AND LENGTHB(TABLE_NAME) > 30
                UNION ALL
                SELECT OWNER, COLUMN_NAME AS IDENTIFIER FROM DBA_TAB_COLUMNS
                WHERE OWNER NOT IN (' || v_exclude_schemas || ')
                AND LENGTHB(COLUMN_NAME) > 30
            )
        ' INTO v_identifiers_over_30_bytes;
    EXCEPTION
        WHEN OTHERS THEN
            v_identifiers_over_30_bytes := 0;
    END;

    -- Count LOB columns (LogMiner / Binary Reader selection input)
    BEGIN
        EXECUTE IMMEDIATE '
            SELECT COUNT(*) FROM DBA_TAB_COLUMNS
            WHERE OWNER NOT IN (' || v_exclude_schemas || ')
            AND DATA_TYPE IN (''BLOB'', ''CLOB'', ''NCLOB'', ''LONG'', ''LONG RAW'', ''BFILE'')
        ' INTO v_lob_column_count;
    EXCEPTION
        WHEN OTHERS THEN
            v_lob_column_count := 0;
    END;

    -- Archive log retention window (Path B SLA bound; non-Pack views only)
    BEGIN
        SELECT NVL(MAX(REGEXP_SUBSTR(VALUE, 'TO RECOVERY WINDOW OF (\d+) DAYS', 1, 1, NULL, 1)), 'NOT CONFIGURED')
        INTO v_rman_retention_policy
        FROM V$RMAN_CONFIGURATION
        WHERE NAME = 'RETENTION POLICY';
    EXCEPTION
        WHEN OTHERS THEN
            v_rman_retention_policy := 'NOT CONFIGURED';
    END;

    BEGIN
        SELECT VALUE INTO v_rman_deletion_policy
        FROM V$RMAN_CONFIGURATION
        WHERE NAME = 'ARCHIVELOG DELETION POLICY';
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            v_rman_deletion_policy := 'NOT CONFIGURED';
        WHEN OTHERS THEN
            v_rman_deletion_policy := 'NOT CONFIGURED';
    END;

    BEGIN
        SELECT ROUND(SPACE_LIMIT / 1024 / 1024 / 1024, 2),
               ROUND(SPACE_USED / 1024 / 1024 / 1024, 2)
        INTO v_fra_size_gb, v_fra_used_gb
        FROM V$RECOVERY_FILE_DEST;
    EXCEPTION
        WHEN OTHERS THEN
            v_fra_size_gb := 0;
            v_fra_used_gb := 0;
    END;

    BEGIN
        SELECT MIN(FIRST_CHANGE#), ROUND(MIN(SYSDATE - COMPLETION_TIME), 1)
        INTO v_oldest_archived_log_scn, v_oldest_archived_log_age_days
        FROM V$ARCHIVED_LOG
        WHERE DELETED = 'NO';
    EXCEPTION
        WHEN OTHERS THEN
            v_oldest_archived_log_scn := 0;
            v_oldest_archived_log_age_days := 0;
    END;

    -- Application schema owners to migrate (execution SCHEMA_EXPR / validation
    -- input). Accumulated in a loop rather than LISTAGG (unavailable before
    -- 11.2 in this form, and it would raise ORA-01489 on a database with more
    -- owners than fit) so an over-long list truncates at a schema boundary
    -- instead of losing the whole row; Review Inventory is where the operator
    -- confirms or edits the list either way.
    BEGIN
        FOR s IN (
            SELECT OWNER FROM (
                SELECT DISTINCT OWNER FROM DBA_OBJECTS
            )
            WHERE OWNER NOT IN (
                'PUBLIC','SYS','SYSTEM','OUTLN','DBSNMP','APPQOSSYS','DBSFWUSER','GGSYS','ANONYMOUS',
                'CTXSYS','DVF','DVSYS','LBACSYS','MDSYS','OJVMSYS','OLAPSYS','ORDDATA','ORDSYS',
                'WMSYS','XDB','RDSADMIN','AUDSYS','DIP','MDDATA','APEX_PUBLIC_USER','SYSRAC',
                'SYSDG','SYSKM','XS$NULL','SPATIAL_CSW_ADMIN_USR'
            )
            AND OWNER NOT LIKE 'APEX%'
            ORDER BY OWNER
        ) LOOP
            IF v_migration_schemas IS NULL THEN
                v_migration_schemas := s.OWNER;
            ELSIF LENGTH(v_migration_schemas) + LENGTH(s.OWNER) + 2 <= 3000 THEN
                v_migration_schemas := v_migration_schemas || ', ' || s.OWNER;
            ELSE
                EXIT;
            END IF;
        END LOOP;
    EXCEPTION
        WHEN OTHERS THEN
            v_migration_schemas := NULL;
    END;

    -- Tables without a PK or a NOT NULL unique index (see the declaration).
    -- Same owner list as Migration Schemas above. Temporary, nested, dropped
    -- (recycle bin) and IOT overflow segments are left out: DMS does not
    -- replicate them as tables. On any error both values stay NULL, which the
    -- engine reads as "not collected".
    BEGIN
        v_keyless_count := 0;
        FOR k IN (
            SELECT t.OWNER || '.' || t.TABLE_NAME AS ENTRY
            FROM DBA_TABLES t
            WHERE t.OWNER NOT IN (
                'PUBLIC','SYS','SYSTEM','OUTLN','DBSNMP','APPQOSSYS','DBSFWUSER','GGSYS','ANONYMOUS',
                'CTXSYS','DVF','DVSYS','LBACSYS','MDSYS','OJVMSYS','OLAPSYS','ORDDATA','ORDSYS',
                'WMSYS','XDB','RDSADMIN','AUDSYS','DIP','MDDATA','APEX_PUBLIC_USER','SYSRAC',
                'SYSDG','SYSKM','XS$NULL','SPATIAL_CSW_ADMIN_USR'
            )
            AND t.OWNER NOT LIKE 'APEX%'
            AND t.TEMPORARY = 'N' AND t.NESTED = 'NO' AND t.DROPPED = 'NO'
            AND (t.IOT_TYPE IS NULL OR t.IOT_TYPE = 'IOT')
            AND NOT EXISTS (
                SELECT 1 FROM DBA_CONSTRAINTS c
                WHERE c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME
                AND c.CONSTRAINT_TYPE = 'P' AND c.STATUS = 'ENABLED')
            AND NOT EXISTS (
                SELECT 1 FROM DBA_INDEXES i
                WHERE i.TABLE_OWNER = t.OWNER AND i.TABLE_NAME = t.TABLE_NAME
                AND i.UNIQUENESS = 'UNIQUE' AND i.STATUS IN ('VALID', 'N/A')
                AND i.INDEX_TYPE NOT LIKE 'FUNCTION-BASED%'
                AND NOT EXISTS (
                    SELECT 1 FROM DBA_IND_COLUMNS ic, DBA_TAB_COLUMNS tc
                    WHERE ic.INDEX_OWNER = i.OWNER AND ic.INDEX_NAME = i.INDEX_NAME
                    AND tc.OWNER = ic.TABLE_OWNER AND tc.TABLE_NAME = ic.TABLE_NAME
                    AND tc.COLUMN_NAME = ic.COLUMN_NAME AND tc.NULLABLE = 'Y'))
            ORDER BY t.OWNER, t.TABLE_NAME
        ) LOOP
            v_keyless_count := v_keyless_count + 1;
            IF v_keyless_tables IS NULL THEN
                v_keyless_tables := k.ENTRY;
            ELSIF LENGTHB(v_keyless_tables) + LENGTHB(k.ENTRY) + 2 <= v_list_limit THEN
                v_keyless_tables := v_keyless_tables || ', ' || k.ENTRY;
            END IF;
        END LOOP;
    EXCEPTION
        WHEN OTHERS THEN
            v_keyless_count := NULL;
            v_keyless_tables := NULL;
    END;

    -- Tables with a column type AWS DMS does not replicate: BFILE, ROWID,
    -- UROWID, ANYDATA, REF and user-defined types (object types, VARRAY,
    -- nested tables). DMS writes NULL to such a column for every row it
    -- applies during CDC, without failing the task, so the engine keeps
    -- Hybrid off for these databases. Types owned by SYS, PUBLIC and MDSYS
    -- other than ANYDATA (XMLTYPE, SDO_GEOMETRY) are ones DMS does carry.
    -- Same owner list and table filter as the keyless tables above. On any
    -- error both values stay NULL, which the engine reads as "not collected".
    BEGIN
        v_dms_unsupported_count := 0;
        FOR k IN (
            SELECT t.OWNER || '.' || t.TABLE_NAME AS ENTRY
            FROM DBA_TABLES t
            WHERE t.OWNER NOT IN (
                'PUBLIC','SYS','SYSTEM','OUTLN','DBSNMP','APPQOSSYS','DBSFWUSER','GGSYS','ANONYMOUS',
                'CTXSYS','DVF','DVSYS','LBACSYS','MDSYS','OJVMSYS','OLAPSYS','ORDDATA','ORDSYS',
                'WMSYS','XDB','RDSADMIN','AUDSYS','DIP','MDDATA','APEX_PUBLIC_USER','SYSRAC',
                'SYSDG','SYSKM','XS$NULL','SPATIAL_CSW_ADMIN_USR'
            )
            AND t.OWNER NOT LIKE 'APEX%'
            AND t.TEMPORARY = 'N' AND t.NESTED = 'NO' AND t.DROPPED = 'NO'
            AND (t.IOT_TYPE IS NULL OR t.IOT_TYPE = 'IOT')
            AND EXISTS (
                SELECT 1 FROM DBA_TAB_COLUMNS tc
                WHERE tc.OWNER = t.OWNER AND tc.TABLE_NAME = t.TABLE_NAME
                AND (tc.DATA_TYPE IN ('BFILE', 'ROWID', 'UROWID', 'ANYDATA')
                     OR tc.DATA_TYPE_MOD = 'REF'
                     OR (tc.DATA_TYPE_OWNER IS NOT NULL
                         AND tc.DATA_TYPE_OWNER NOT IN ('SYS', 'PUBLIC', 'MDSYS'))))
            ORDER BY t.OWNER, t.TABLE_NAME
        ) LOOP
            v_dms_unsupported_count := v_dms_unsupported_count + 1;
            IF v_dms_unsupported_tables IS NULL THEN
                v_dms_unsupported_tables := k.ENTRY;
            ELSIF LENGTHB(v_dms_unsupported_tables) + LENGTHB(k.ENTRY) + 2 <= v_list_limit THEN
                v_dms_unsupported_tables := v_dms_unsupported_tables || ', ' || k.ENTRY;
            END IF;
        END LOOP;
    EXCEPTION
        WHEN OTHERS THEN
            v_dms_unsupported_count := NULL;
            v_dms_unsupported_tables := NULL;
    END;

    -- Output CSV row
    DBMS_OUTPUT.PUT_LINE(
        v_server_name || ',' ||
        v_cdb_name || ',' ||
        v_database_name || ',' ||
        NVL(TO_CHAR(v_cpu_avg_99), '0') || ',' ||
        NVL(TO_CHAR(v_cpu_max_90), '0') || ',' ||
        NVL(TO_CHAR(v_iops_avg_99), '0') || ',' ||
        NVL(TO_CHAR(v_iops_max_50), '0') || ',' ||
        NVL(TO_CHAR(v_throughput_avg_99), '0') || ',' ||
        NVL(TO_CHAR(v_throughput_max_50), '0') || ',' ||
        NVL(TO_CHAR(v_sga_pga_total), '0') || ',' ||
        NVL(TO_CHAR(v_storage_allocated), '0') || ',' ||
        NVL(TO_CHAR(v_storage_used), '0') || ',' ||
        NVL(TO_CHAR(v_table_count), '0') || ',' ||
        NVL(TO_CHAR(v_view_count), '0') || ',' ||
        NVL(TO_CHAR(v_index_count), '0') || ',' ||
        NVL(TO_CHAR(v_sp_count), '0') || ',' ||
        NVL(TO_CHAR(v_function_count), '0') || ',' ||
        NVL(TO_CHAR(v_trigger_count), '0') || ',' ||
        NVL(TO_CHAR(v_table_no_pk), '0') || ',' ||
        NVL(TO_CHAR(v_redo_rate_avg_99), '0') || ',' ||
        NVL(TO_CHAR(v_redo_rate_max_50), '0') || ',' ||
        v_log_mode || ',' ||
        v_supp_log_min || ',' ||
        v_supp_log_pk || ',' ||
        v_supp_log_ui || ',' ||
        v_supp_log_all || ',' ||
        NVL(TO_CHAR(v_supp_log_group_count), '0') || ',' ||
        NVL(TO_CHAR(v_identifiers_over_30_bytes), '0') || ',' ||
        NVL(TO_CHAR(v_lob_column_count), '0') || ',' ||
        v_rman_retention_policy || ',' ||
        v_rman_deletion_policy || ',' ||
        NVL(TO_CHAR(v_fra_size_gb), '0') || ',' ||
        NVL(TO_CHAR(v_fra_used_gb), '0') || ',' ||
        NVL(TO_CHAR(v_oldest_archived_log_scn), '0') || ',' ||
        NVL(TO_CHAR(v_oldest_archived_log_age_days), '0') || ',' ||
        '"' || NVL(v_migration_schemas, '') || '"' || ',' ||
        TO_CHAR(v_keyless_count) || ',' ||
        '"' || NVL(v_keyless_tables, '') || '"' || ',' ||
        TO_CHAR(v_dms_unsupported_count) || ',' ||
        '"' || NVL(v_dms_unsupported_tables, '') || '"' || ',' ||
        '"' || NVL(v_table_no_pk_tables, '') || '"'
    );
END;
/

SPOOL OFF
EXIT;
