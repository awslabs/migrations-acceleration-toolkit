-- Oracle Database Features Collection Script
-- Compatible with Oracle 11g R2 (Non-CDB only)
-- Same aggregated output format as 12c+ version
-- Run as SYSDBA or user with SELECT ANY DICTIONARY

SET LINESIZE 500
SET PAGESIZE 1000
SET FEEDBACK OFF
SET VERIFY OFF
SET HEADING ON
SET SERVEROUTPUT ON SIZE UNLIMITED

-- Generate dynamic spool filename (11g compatible, no CON_NAME)
COLUMN spool_filename NEW_VALUE spool_file
SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) || '_' || LOWER(NAME) || '_oracle_database_features.csv' AS spool_filename
FROM V$DATABASE;

SPOOL &spool_file

-- CSV Header (same as 12c+ version)
PROMPT Server Name,CDB/DB Name,Database Name,Feature Usage,DB Link,SA privilege,Jobs,BI Components,HA Setup,Ent. Edition feature usage

-- Database Features Data Collection
DECLARE
    v_server_name VARCHAR2(100);
    v_cdb_name VARCHAR2(100);
    v_database_name VARCHAR2(100);
    v_feature_usage VARCHAR2(4000);
    v_db_link_count NUMBER;
    v_sa_privilege_count NUMBER;
    v_jobs_count NUMBER;
    v_bi_components VARCHAR2(200) := 'None';
    v_ha_setup VARCHAR2(100) := 'None';
    v_ee_features VARCHAR2(4000);
    v_dbid NUMBER;
    v_instance_count NUMBER;
    v_db_role VARCHAR2(30);
BEGIN
    -- Check if RAC and get server name accordingly
    SELECT COUNT(*) INTO v_instance_count FROM GV$INSTANCE;
    IF v_instance_count > 1 THEN
        SELECT LISTAGG(HOST_NAME, ',') WITHIN GROUP (ORDER BY INSTANCE_NUMBER)
        INTO v_server_name
        FROM GV$INSTANCE;
    ELSE
        SELECT HOST_NAME INTO v_server_name FROM V$INSTANCE;
    END IF;

    -- Get DB Name and DBID (11g has no CDB, so DB name = database name)
    SELECT NAME, DBID INTO v_cdb_name, v_dbid FROM V$DATABASE;
    v_database_name := v_cdb_name;

    -- Get Feature Usage from DBA_FEATURE_USAGE_STATISTICS
    BEGIN
        SELECT LISTAGG(NAME, ', ') WITHIN GROUP (ORDER BY NAME)
        INTO v_feature_usage
        FROM (
            SELECT DISTINCT NAME
            FROM DBA_FEATURE_USAGE_STATISTICS
            WHERE DETECTED_USAGES > 0
            AND CURRENTLY_USED = 'TRUE'
            AND DBID = v_dbid
            AND NAME IN (
                'Active Data Guard',
                'Active Data Guard - Real-Time Query on Physical Standby',
                'Advanced Compression',
                'Advanced Replication',
                'Advanced Security',
                'Application Express',
                'Data Guard',
                'Data Mining',
                'Data Redaction',
                'Database Vault',
                'Diagnostics Pack',
                'Editioning Views',
                'Exadata',
                'Fine Grained Audit',
                'GoldenGate',
                'Hybrid Columnar Compression',
                'Java Virtual Machine (user)',
                'Label Security',
                'Online Redefinition',
                'One Node',
                'Partitioning',
                'Partitioning (user)',
                'Parallel SQL Query Execution',
                'RAC',
                'Real Application Cluster One Node',
                'Real Application Clusters',
                'Real Application Clusters (RAC)',
                'Real Application Security',
                'Resource Manager',
                'Spatial',
                'Transparent Data Encryption',
                'Tuning Pack',
                'Virtual Private Database (VPD)'
            )
        );
    EXCEPTION
        WHEN OTHERS THEN
            v_feature_usage := NULL;
    END;

    -- Count DB Links
    SELECT COUNT(*) INTO v_db_link_count FROM DBA_DB_LINKS;

    -- Count SA privileges (users with DBA, SYSDBA, SYSOPER roles)
    BEGIN
        SELECT COUNT(DISTINCT GRANTEE)
        INTO v_sa_privilege_count
        FROM DBA_ROLE_PRIVS
        WHERE GRANTED_ROLE IN ('SYSDBA', 'SYSOPER') AND GRANTEE NOT IN ('SYS','SYSTEM');
    EXCEPTION
        WHEN OTHERS THEN
            v_sa_privilege_count := 0;
    END;

    -- Count Active Jobs
    BEGIN
        SELECT COUNT(*) INTO v_jobs_count
        FROM DBA_SCHEDULER_JOBS
        WHERE ENABLED = 'TRUE';
    EXCEPTION
        WHEN OTHERS THEN
            BEGIN
                SELECT COUNT(*) INTO v_jobs_count FROM DBA_JOBS WHERE BROKEN = 'N';
            EXCEPTION
                WHEN OTHERS THEN
                    v_jobs_count := 0;
            END;
    END;

    -- Check for Oracle Fusion Middleware schemas
    BEGIN
        v_bi_components := 'None';
        BEGIN
            SELECT 'Oracle Fusion Middleware' INTO v_bi_components
            FROM DBA_USERS
            WHERE USERNAME IN ('SOAINFRA', 'MDS', 'ORASDPM', 'WLS_RUNTIME', 'STB', 'OPSS', 'IAU', 'IAU_APPEND', 'IAU_VIEWER')
            AND ROWNUM = 1;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN
                v_bi_components := 'None';
        END;
    EXCEPTION
        WHEN OTHERS THEN
            v_bi_components := 'None';
    END;

    -- Determine HA Setup
    BEGIN
        v_ha_setup := 'None';
        SELECT DATABASE_ROLE INTO v_db_role FROM V$DATABASE;
        SELECT COUNT(*) INTO v_instance_count FROM GV$INSTANCE;

        IF v_instance_count > 1 THEN
            v_ha_setup := 'RAC';
        ELSIF v_db_role IN ('PHYSICAL STANDBY', 'LOGICAL STANDBY') THEN
            v_ha_setup := 'Data Guard';
        ELSE
            BEGIN
                SELECT 'Data Guard' INTO v_ha_setup
                FROM V$DATAGUARD_CONFIG WHERE ROWNUM = 1;
            EXCEPTION
                WHEN NO_DATA_FOUND THEN
                    BEGIN
                        SELECT 'Active Data Guard' INTO v_ha_setup
                        FROM DBA_FEATURE_USAGE_STATISTICS
                        WHERE NAME = 'Active Data Guard'
                        AND CURRENTLY_USED = 'TRUE'
                        AND DBID = v_dbid
                        AND ROWNUM = 1;
                    EXCEPTION
                        WHEN NO_DATA_FOUND THEN
                            v_ha_setup := 'None';
                    END;
            END;
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_ha_setup := 'None';
    END;

    -- Get Enterprise Edition Feature Usage
    -- 11g: no Multitenant/In-Memory (12c+ features), rest is identical
    BEGIN
        SELECT LISTAGG(feature, '; ') WITHIN GROUP (ORDER BY feature)
        INTO v_ee_features
        FROM (
            SELECT 'Partitioning' AS feature FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME IN ('Partitioning', 'Partitioning (user)')
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Advanced Compression' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Advanced Compression'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Parallel SQL Query Execution' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Parallel SQL Query Execution'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Materialized Views with Query Rewrite' FROM DUAL
            WHERE EXISTS (SELECT 1 FROM DBA_MVIEWS WHERE REWRITE_ENABLED = 'Y' AND ROWNUM = 1)
            UNION ALL
            SELECT 'Data Guard' FROM DUAL
            WHERE EXISTS (SELECT 1 FROM V$DATAGUARD_CONFIG WHERE ROWNUM = 1)
            UNION ALL
            SELECT 'Active Data Guard' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME LIKE 'Active Data Guard%'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Real Application Clusters (RAC)' FROM DUAL
            WHERE v_instance_count > 1
            UNION ALL
            SELECT 'Transparent Data Encryption' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Transparent Data Encryption'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Label Security' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Label Security'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Database Vault' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Database Vault'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Online Redefinition' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Online Redefinition'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Fine Grained Audit' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Fine Grained Audit'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Virtual Private Database (VPD)' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Virtual Private Database (VPD)'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Advanced Replication' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Advanced Replication'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Spatial' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Spatial'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Data Mining' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Data Mining'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Real Application Security' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Real Application Security'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Diagnostics Pack' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Diagnostics Pack'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            SELECT 'Tuning Pack' FROM DUAL
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS
                WHERE NAME = 'Tuning Pack'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
        );
    EXCEPTION
        WHEN OTHERS THEN
            v_ee_features := NULL;
    END;

    -- Output CSV row (same format as 12c+)
    DBMS_OUTPUT.PUT_LINE(
        v_server_name || ',' ||
        v_cdb_name || ',' ||
        v_database_name || ',' ||
        '"' || NVL(v_feature_usage, '') || '",' ||
        v_db_link_count || ',' ||
        v_sa_privilege_count || ',' ||
        v_jobs_count || ',' ||
        v_bi_components || ',' ||
        v_ha_setup || ',' ||
        '"' || NVL(v_ee_features, '') || '"'
    );
END;
/

SPOOL OFF

SET FEEDBACK ON
SET VERIFY ON
EXIT
