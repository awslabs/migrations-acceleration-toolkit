-- Oracle Database Level Data Collection Script
-- Compatible with Oracle 11g and above
-- Based on aws_awr_miner.sql methodology
-- Run as SYSDBA or user with SELECT_CATALOG_ROLE
-- For CDB: Run in each PDB or use the loop at the end to iterate through all PDBs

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

-- Generate dynamic spool filename
COLUMN spool_filename NEW_VALUE spool_file
SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) || '_' || LOWER(d.NAME) || '_' || 
       LOWER(REPLACE(REPLACE(NVL(SYS_CONTEXT('USERENV', 'CON_NAME'), d.NAME), 'CDB$ROOT', 'CDB'), '$', '_')) || '_oracle_database_level_data.csv' AS spool_filename 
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
    v_db_version_num NUMBER;
    v_is_cdb VARCHAR2(3) := 'NO';
    v_is_pdb VARCHAR2(3) := 'NO';
    v_con_id NUMBER := 0;
    v_redo_rate_avg_99 NUMBER;
    v_redo_rate_max_50 NUMBER;
    v_rac_cluster VARCHAR2(1) := 'N';
    v_instance_count NUMBER := 0;
    -- Oracle-supplied schemas left out of every count below. PUBLIC is not a
    -- user (it owns the public synonyms). Each query also excludes
    -- ORACLE_MAINTAINED users with an ALL_USERS subquery, so accounts added in
    -- later releases (23ai's VECSYS, GGSHAREDCAP, REMOTE_SCHEDULER_AGENT) need
    -- no entry here; a subquery, unlike a literal IN-list, has no 1000-entry
    -- limit (ORA-01795) however many such accounts a database has. ALL_USERS
    -- rather than DBA_USERS: it lists every user without any grant, and it
    -- reads USER$ alone where DBA_USERS joins six tables into each query.
    v_exclude_schemas VARCHAR2(1000) := '''PUBLIC'',''SYS'',''SYSTEM'',''OUTLN'',''DBSNMP'',''APPQOSSYS'',''DBSFWUSER'',''GGSYS'',''ANONYMOUS'',''CTXSYS'',''DVF'',''DVSYS'',''GSMADMIN_INTERNAL'',''LBACSYS'',''MDSYS'',''OJVMSYS'',''OLAPSYS'',''ORDDATA'',''ORDSYS'',''WMSYS'',''XDB'',''RDSADMIN'',''AUDSYS'',''GSMUSER'',''DIP'',''GSMCATUSER'',''MDDATA'',''APEX_PUBLIC_USER'',''SYSRAC'',''SYSDG'',''SYSKM'',''XS$NULL'',''SPATIAL_CSW_ADMIN_USR''';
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
    -- database_features_collection.sql emits Feature Usage.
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
    -- Check if RAC and get server name accordingly
    SELECT COUNT(*) INTO v_instance_count FROM GV$INSTANCE;
    IF v_instance_count > 1 THEN
        v_rac_cluster := 'Y';
        -- Get comma-separated list of all hosts for RAC
        SELECT LISTAGG(HOST_NAME, ',') WITHIN GROUP (ORDER BY INSTANCE_NUMBER)
        INTO v_server_name
        FROM GV$INSTANCE;
    ELSE
        v_rac_cluster := 'N';
        -- Get single server name for non-RAC (use HOST_NAME for consistency with instance level)
        SELECT HOST_NAME INTO v_server_name FROM V$INSTANCE;
    END IF;
    
    -- Get CDB/DB Name
    SELECT NAME INTO v_cdb_name FROM V$DATABASE;
    
    -- Get DB Version
    SELECT TO_NUMBER(REGEXP_SUBSTR(VERSION, '[0-9]+')) INTO v_db_version_num FROM V$INSTANCE;
    
    -- Determine if CDB and get database/PDB name
    IF v_db_version_num >= 12 THEN
        BEGIN
            EXECUTE IMMEDIATE 'SELECT CDB FROM V$DATABASE' INTO v_is_cdb;
            EXECUTE IMMEDIATE 'SELECT SYS_CONTEXT(''USERENV'',''CON_ID'') FROM DUAL' INTO v_con_id;
            
            IF v_is_cdb = 'YES' AND v_con_id != 1 THEN
                -- Connected to PDB
                EXECUTE IMMEDIATE 'SELECT SYS_CONTEXT(''USERENV'',''CON_NAME'') FROM DUAL' INTO v_database_name;
                v_is_pdb := 'YES';
            ELSE
                -- Connected to CDB ROOT or non-CDB
                v_database_name := v_cdb_name;
                v_is_pdb := 'NO';
            END IF;
        EXCEPTION
            WHEN OTHERS THEN
                v_database_name := v_cdb_name;
                v_is_pdb := 'NO';
        END;
    ELSE
        v_database_name := v_cdb_name;
        v_is_pdb := 'NO';
    END IF;
    
    -- Get CPU 99th percentile average and 90th percentile maximum (convert to threads)
    -- For RAC: Sum CPU across all instances
    BEGIN
        IF v_is_pdb = 'YES' THEN
            -- PDB: Use V$CON_SYSMETRIC_SUMMARY with 'CPU Usage Per Sec'
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_cpu_avg)/100, 2) INTO v_cpu_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_cpu_avg
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'CPU Usage Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY total_cpu_max)/100, 2) INTO v_cpu_max_90
            FROM (
                SELECT SUM(MAXVAL) as total_cpu_max
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'CPU Usage Per Sec'
            );
        ELSE
            -- CDB/non-CDB: Use GV$SYSMETRIC_SUMMARY with 'Host CPU Utilization (%)'
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_cpu_avg)/100, 2) INTO v_cpu_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_cpu_avg
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Host CPU Utilization (%)'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY total_cpu_max)/100, 2) INTO v_cpu_max_90
            FROM (
                SELECT SUM(MAXVAL) as total_cpu_max
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Host CPU Utilization (%)'
            );
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_cpu_avg_99 := 0;
            v_cpu_max_90 := 0;
    END;
    
    -- Get IOPS 99th percentile average and 50th percentile maximum
    -- For RAC: Sum IOPS across all instances
    BEGIN
        IF v_is_pdb = 'YES' THEN
            -- PDB: Use V$CON_SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_iops_avg), 0) INTO v_iops_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_iops_avg
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_iops_max), 0) INTO v_iops_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_iops_max
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Write Total IO Requests Per Sec'
            );
        ELSE
            -- CDB/non-CDB: Use GV$SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_iops_avg), 0) INTO v_iops_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_iops_avg
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_iops_max), 0) INTO v_iops_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_iops_max
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Write Total IO Requests Per Sec'
            );
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_iops_avg_99 := 0;
            v_iops_max_50 := 0;
    END;
    
    -- Get Throughput 99th percentile average and 50th percentile maximum (MB/s with 3 decimal points)
    -- For RAC: Sum throughput across all instances
    BEGIN
        IF v_is_pdb = 'YES' THEN
            -- PDB: Use V$CON_SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_throughput_avg)/1024/1024, 3) INTO v_throughput_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_throughput_avg
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_throughput_max)/1024/1024, 3) INTO v_throughput_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_throughput_max
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Write Total Bytes Per Sec'
            );
        ELSE
            -- CDB/non-CDB: Use GV$SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_throughput_avg)/1024/1024, 3) INTO v_throughput_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_throughput_avg
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_throughput_max)/1024/1024, 3) INTO v_throughput_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_throughput_max
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Physical Write Total Bytes Per Sec'
            );
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_throughput_avg_99 := 0;
            v_throughput_max_50 := 0;
    END;
    
    -- Get SGA+PGA Total (GB)
    BEGIN
        SELECT ROUND((sga.VALUE + pga.VALUE)/1024/1024/1024, 1) INTO v_sga_pga_total
        FROM (SELECT SUM(SGA_SIZE) AS VALUE FROM GV$SGA_TARGET_ADVICE WHERE SGA_SIZE_FACTOR = 1) sga,
             (SELECT SUM(VALUE) AS VALUE FROM GV$PGASTAT WHERE NAME = 'aggregate PGA target parameter') pga;
    EXCEPTION
        WHEN OTHERS THEN
            BEGIN
                SELECT ROUND((sga_val + pga_val)/1024/1024/1024, 1) INTO v_sga_pga_total
                FROM (SELECT SUM(VALUE) AS sga_val FROM GV$SGA) sga,
                     (SELECT SUM(VALUE) AS pga_val FROM GV$PGASTAT WHERE NAME = 'aggregate PGA target parameter') pga;
            EXCEPTION
                WHEN OTHERS THEN
                    v_sga_pga_total := 0;
            END;
    END;
    
    -- Get Storage Allocated (GB)
    SELECT ROUND(SUM(BYTES)/1024/1024/1024, 0) INTO v_storage_allocated FROM DBA_DATA_FILES;
    
    -- Get Storage Used (GB) - from segments
    EXECUTE IMMEDIATE 
        'SELECT ROUND(NVL(SUM(BYTES),0)/1024/1024/1024, 0) 
         FROM DBA_SEGMENTS 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ')
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%'''
    INTO v_storage_used;
    
    -- Count Tables (excluding system schemas)
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_TABLES 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%'''
    INTO v_table_count;
    
    -- Count Views
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_VIEWS 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%'''
    INTO v_view_count;
    
    -- Count Indexes
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_INDEXES 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%'''
    INTO v_index_count;
    
    -- Count Stored Procedures
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_PROCEDURES 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%''
         AND OBJECT_TYPE = ''PROCEDURE'''
    INTO v_sp_count;
    
    -- Count Functions
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_PROCEDURES 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%''
         AND OBJECT_TYPE = ''FUNCTION'''
    INTO v_function_count;
    
    -- Count Triggers
    EXECUTE IMMEDIATE 
        'SELECT COUNT(*) FROM DBA_TRIGGERS 
         WHERE OWNER NOT IN (' || v_exclude_schemas || ') 
         AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
         AND OWNER NOT LIKE ''APEX%'''
    INTO v_trigger_count;
    
    -- Count and list Tables without Primary Key, one per OWNER.TABLE (two
    -- schemas' tables of the same name are two tables).
    DECLARE
        v_tables SYS_REFCURSOR;
        v_entry VARCHAR2(300);
    BEGIN
        v_table_no_pk := 0;
        OPEN v_tables FOR
            'SELECT t.OWNER || ''.'' || t.TABLE_NAME
             FROM DBA_TABLES t
             WHERE t.OWNER NOT IN (' || v_exclude_schemas || ')
             AND t.OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
             AND t.OWNER NOT LIKE ''APEX%''
             AND NOT EXISTS (
                 SELECT 1 FROM DBA_CONSTRAINTS c
                 WHERE c.OWNER = t.OWNER
                 AND c.TABLE_NAME = t.TABLE_NAME
                 AND c.CONSTRAINT_TYPE = ''P''
             )
             ORDER BY t.OWNER, t.TABLE_NAME';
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
    END;
    
    -- Get Redo Rate 99th percentile average and 50th percentile maximum (MB/s)
    -- For RAC: Sum redo rate across all instances
    BEGIN
        IF v_is_pdb = 'YES' THEN
            -- PDB: Use V$CON_SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_redo_avg)/1024/1024, 3) INTO v_redo_rate_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_redo_avg
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Redo Generated Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_redo_max)/1024/1024, 3) INTO v_redo_rate_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_redo_max
                FROM V$CON_SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Redo Generated Per Sec'
            );
        ELSE
            -- CDB/non-CDB: Use GV$SYSMETRIC_SUMMARY
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY total_redo_avg)/1024/1024, 3) INTO v_redo_rate_avg_99
            FROM (
                SELECT SUM(AVERAGE) as total_redo_avg
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Redo Generated Per Sec'
            );
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY total_redo_max)/1024/1024, 3) INTO v_redo_rate_max_50
            FROM (
                SELECT SUM(MAXVAL) as total_redo_max
                FROM GV$SYSMETRIC_SUMMARY 
                WHERE METRIC_NAME = 'Redo Generated Per Sec'
            );
        END IF;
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
    -- (DMS CDC constraint check; excludes system schemas)
    BEGIN
        EXECUTE IMMEDIATE
            'SELECT COUNT(*) FROM (
                 SELECT OWNER, TABLE_NAME AS IDENTIFIER FROM DBA_TABLES
                 WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OWNER NOT LIKE ''APEX%''
                 AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
                 AND LENGTHB(TABLE_NAME) > 30
                 UNION ALL
                 SELECT OWNER, COLUMN_NAME AS IDENTIFIER FROM DBA_TAB_COLUMNS
                 WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OWNER NOT LIKE ''APEX%''
                 AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
                 AND LENGTHB(COLUMN_NAME) > 30
             )'
        INTO v_identifiers_over_30_bytes;
    EXCEPTION
        WHEN OTHERS THEN
            v_identifiers_over_30_bytes := 0;
    END;

    -- Count LOB columns (LogMiner / Binary Reader selection input)
    BEGIN
        EXECUTE IMMEDIATE
            'SELECT COUNT(*) FROM DBA_TAB_COLUMNS
             WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OWNER NOT LIKE ''APEX%''
             AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
             AND DATA_TYPE IN (''BLOB'', ''CLOB'', ''NCLOB'', ''LONG'', ''LONG RAW'', ''BFILE'')'
        INTO v_lob_column_count;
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
    -- input). Accumulated in a loop rather than LISTAGG so a database with
    -- more owners than fit in the column is truncated at a schema boundary
    -- instead of raising ORA-01489 and losing the whole row; Review Inventory
    -- is where the operator confirms or edits the list either way.
    DECLARE
        v_owners SYS_REFCURSOR;
        v_owner VARCHAR2(128);
    BEGIN
        OPEN v_owners FOR
            'SELECT DISTINCT OWNER FROM DBA_OBJECTS
             WHERE OWNER NOT IN (' || v_exclude_schemas || ') AND OWNER NOT LIKE ''APEX%''
             AND OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
             ORDER BY OWNER';
        LOOP
            FETCH v_owners INTO v_owner;
            EXIT WHEN v_owners%NOTFOUND;
            IF v_migration_schemas IS NULL THEN
                v_migration_schemas := v_owner;
            ELSIF LENGTH(v_migration_schemas) + LENGTH(v_owner) + 2 <= 3000 THEN
                v_migration_schemas := v_migration_schemas || ', ' || v_owner;
            ELSE
                EXIT;
            END IF;
        END LOOP;
        CLOSE v_owners;
    EXCEPTION
        WHEN OTHERS THEN
            v_migration_schemas := NULL;
    END;

    -- Tables without a PK or a NOT NULL unique index (see the declaration).
    -- Same owner filter as the counts above. Temporary, nested, dropped
    -- (recycle bin) and IOT overflow segments are left out: DMS does not
    -- replicate them as tables. On any error both values stay NULL, which the
    -- engine reads as "not collected".
    DECLARE
        v_tables SYS_REFCURSOR;
        v_entry VARCHAR2(300);
    BEGIN
        v_keyless_count := 0;
        OPEN v_tables FOR
            'SELECT t.OWNER || ''.'' || t.TABLE_NAME
             FROM DBA_TABLES t
             WHERE t.OWNER NOT IN (' || v_exclude_schemas || ') AND t.OWNER NOT LIKE ''APEX%''
             AND t.OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
             AND t.TEMPORARY = ''N'' AND t.NESTED = ''NO'' AND t.DROPPED = ''NO''
             AND (t.IOT_TYPE IS NULL OR t.IOT_TYPE = ''IOT'')
             AND NOT EXISTS (
                 SELECT 1 FROM DBA_CONSTRAINTS c
                 WHERE c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME
                 AND c.CONSTRAINT_TYPE = ''P'' AND c.STATUS = ''ENABLED'')
             AND NOT EXISTS (
                 SELECT 1 FROM DBA_INDEXES i
                 WHERE i.TABLE_OWNER = t.OWNER AND i.TABLE_NAME = t.TABLE_NAME
                 AND i.UNIQUENESS = ''UNIQUE'' AND i.STATUS IN (''VALID'', ''N/A'')
                 AND i.INDEX_TYPE NOT LIKE ''FUNCTION-BASED%''
                 AND NOT EXISTS (
                     SELECT 1 FROM DBA_IND_COLUMNS ic, DBA_TAB_COLUMNS tc
                     WHERE ic.INDEX_OWNER = i.OWNER AND ic.INDEX_NAME = i.INDEX_NAME
                     AND tc.OWNER = ic.TABLE_OWNER AND tc.TABLE_NAME = ic.TABLE_NAME
                     AND tc.COLUMN_NAME = ic.COLUMN_NAME AND tc.NULLABLE = ''Y''))
             ORDER BY t.OWNER, t.TABLE_NAME';
        LOOP
            FETCH v_tables INTO v_entry;
            EXIT WHEN v_tables%NOTFOUND;
            v_keyless_count := v_keyless_count + 1;
            IF v_keyless_tables IS NULL THEN
                v_keyless_tables := v_entry;
            ELSIF LENGTHB(v_keyless_tables) + LENGTHB(v_entry) + 2 <= v_list_limit THEN
                v_keyless_tables := v_keyless_tables || ', ' || v_entry;
            END IF;
        END LOOP;
        CLOSE v_tables;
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
    DECLARE
        v_tables SYS_REFCURSOR;
        v_entry VARCHAR2(300);
    BEGIN
        v_dms_unsupported_count := 0;
        OPEN v_tables FOR
            'SELECT t.OWNER || ''.'' || t.TABLE_NAME
             FROM DBA_TABLES t
             WHERE t.OWNER NOT IN (' || v_exclude_schemas || ') AND t.OWNER NOT LIKE ''APEX%''
             AND t.OWNER NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = ''Y'')
             AND t.TEMPORARY = ''N'' AND t.NESTED = ''NO'' AND t.DROPPED = ''NO''
             AND (t.IOT_TYPE IS NULL OR t.IOT_TYPE = ''IOT'')
             AND EXISTS (
                 SELECT 1 FROM DBA_TAB_COLUMNS tc
                 WHERE tc.OWNER = t.OWNER AND tc.TABLE_NAME = t.TABLE_NAME
                 AND (tc.DATA_TYPE IN (''BFILE'', ''ROWID'', ''UROWID'', ''ANYDATA'')
                      OR tc.DATA_TYPE_MOD = ''REF''
                      OR (tc.DATA_TYPE_OWNER IS NOT NULL
                          AND tc.DATA_TYPE_OWNER NOT IN (''SYS'', ''PUBLIC'', ''MDSYS''))))
             ORDER BY t.OWNER, t.TABLE_NAME';
        LOOP
            FETCH v_tables INTO v_entry;
            EXIT WHEN v_tables%NOTFOUND;
            v_dms_unsupported_count := v_dms_unsupported_count + 1;
            IF v_dms_unsupported_tables IS NULL THEN
                v_dms_unsupported_tables := v_entry;
            ELSIF LENGTHB(v_dms_unsupported_tables) + LENGTHB(v_entry) + 2 <= v_list_limit THEN
                v_dms_unsupported_tables := v_dms_unsupported_tables || ', ' || v_entry;
            END IF;
        END LOOP;
        CLOSE v_tables;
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
        v_cpu_avg_99 || ',' ||
        v_cpu_max_90 || ',' ||
        v_iops_avg_99 || ',' ||
        v_iops_max_50 || ',' ||
        v_throughput_avg_99 || ',' ||
        v_throughput_max_50 || ',' ||
        v_sga_pga_total || ',' ||
        v_storage_allocated || ',' ||
        v_storage_used || ',' ||
        v_table_count || ',' ||
        v_view_count || ',' ||
        v_index_count || ',' ||
        v_sp_count || ',' ||
        v_function_count || ',' ||
        v_trigger_count || ',' ||
        v_table_no_pk || ',' ||
        v_redo_rate_avg_99 || ',' ||
        v_redo_rate_max_50 || ',' ||
        v_log_mode || ',' ||
        v_supp_log_min || ',' ||
        v_supp_log_pk || ',' ||
        v_supp_log_ui || ',' ||
        v_supp_log_all || ',' ||
        v_supp_log_group_count || ',' ||
        v_identifiers_over_30_bytes || ',' ||
        v_lob_column_count || ',' ||
        v_rman_retention_policy || ',' ||
        v_rman_deletion_policy || ',' ||
        v_fra_size_gb || ',' ||
        v_fra_used_gb || ',' ||
        v_oldest_archived_log_scn || ',' ||
        v_oldest_archived_log_age_days || ',' ||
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

SET FEEDBACK ON
SET VERIFY ON

EXIT