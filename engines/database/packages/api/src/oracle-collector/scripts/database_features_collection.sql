-- Oracle Database Features Collection Script
-- Compatible with Oracle 11g and above
-- Based on aws_awr_miner.sql DBA_FEATURE_USAGE_STATISTICS methodology
-- Run as SYSDBA or user with SELECT_CATALOG_ROLE

SET LINESIZE 500
SET PAGESIZE 1000
SET FEEDBACK OFF
SET VERIFY OFF
SET HEADING ON
SET SERVEROUTPUT ON SIZE UNLIMITED

-- Generate dynamic spool filename
COLUMN spool_filename NEW_VALUE spool_file
SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) || '_' || LOWER(NAME) || '_' || 
       LOWER(REPLACE(REPLACE(NVL(SYS_CONTEXT('USERENV', 'CON_NAME'), NAME), 'CDB$ROOT', 'CDB'), '$', '_')) || '_oracle_database_features.csv' AS spool_filename 
FROM V$DATABASE;

SPOOL &spool_file

-- CSV Header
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
    v_db_version_num NUMBER;
    v_is_cdb VARCHAR2(3) := 'NO';
    v_con_id NUMBER := 0;
    v_dbid NUMBER;
    v_instance_count NUMBER;
    v_db_role VARCHAR2(30);
    v_rac_cluster VARCHAR2(1) := 'N';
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
    
    -- Get CDB/DB Name and DBID
    SELECT NAME, DBID INTO v_cdb_name, v_dbid FROM V$DATABASE;
    
    -- Get DB Version
    SELECT TO_NUMBER(REGEXP_SUBSTR(VERSION, '[0-9]+')) INTO v_db_version_num FROM V$INSTANCE;
    
    -- Determine if CDB and get database/PDB name
    IF v_db_version_num >= 12 THEN
        BEGIN
            EXECUTE IMMEDIATE 'SELECT CDB FROM V$DATABASE' INTO v_is_cdb;
            EXECUTE IMMEDIATE 'SELECT SYS_CONTEXT(''USERENV'',''CON_ID'') FROM DUAL' INTO v_con_id;
            
            IF v_is_cdb = 'YES' AND v_con_id != 1 THEN
                EXECUTE IMMEDIATE 'SELECT SYS_CONTEXT(''USERENV'',''CON_NAME'') FROM DUAL' INTO v_database_name;
            ELSE
                v_database_name := v_cdb_name;
            END IF;
        EXCEPTION
            WHEN OTHERS THEN
                v_database_name := v_cdb_name;
        END;
    ELSE
        v_database_name := v_cdb_name;
    END IF;
    
    -- Get Feature Usage from DBA_FEATURE_USAGE_STATISTICS (all features from aws_awr_miner.sql)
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
                'In-Memory Column Store',
                'In-Memory Database',
                'Java Virtual Machine (user)',
                'Label Security',
                'Multitenant',
                'Online Redefinition',
                'One Node',
                'Oracle In-Database Hadoop',
                'Oracle Multitenant',
                'Partitioning',
                'Partitioning (user)',
                'Parallel SQL Query Execution',
                'RAC',
                'Real Application Cluster One Node',
                'Real Application Clusters',
                'Real Application Clusters (RAC)',
                'Real Application Security',
                'Resource Manager',
                'Shard Database',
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
            -- Try DBA_JOBS for older versions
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
    
    -- Get Enterprise Edition Feature Usage (features NOT available in Standard Edition)
    -- These features require Enterprise Edition and would need alternatives if downgrading to SE
    BEGIN
        SELECT LISTAGG(feature, '; ') WITHIN GROUP (ORDER BY feature)
        INTO v_ee_features
        FROM (
            -- Partitioning
            SELECT 'Partitioning' AS feature FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME IN ('Partitioning', 'Partitioning (user)')
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Advanced Compression
            SELECT 'Advanced Compression' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Advanced Compression'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Parallel SQL Query Execution
            SELECT 'Parallel SQL Query Execution' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Parallel SQL Query Execution'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Materialized Views with Query Rewrite
            SELECT 'Materialized Views with Query Rewrite' FROM DUAL 
            WHERE EXISTS (SELECT 1 FROM DBA_MVIEWS WHERE REWRITE_ENABLED = 'Y' AND ROWNUM = 1)
            UNION ALL
            -- Data Guard
            SELECT 'Data Guard' FROM DUAL 
            WHERE EXISTS (SELECT 1 FROM V$DATAGUARD_CONFIG WHERE ROWNUM = 1)
            UNION ALL
            -- Active Data Guard
            SELECT 'Active Data Guard' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME LIKE 'Active Data Guard%'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- RAC (Real Application Clusters)
            SELECT 'Real Application Clusters (RAC)' FROM DUAL 
            WHERE v_instance_count > 1
            UNION ALL
            -- Advanced Security / TDE
            SELECT 'Transparent Data Encryption' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Transparent Data Encryption'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Label Security
            SELECT 'Label Security' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Label Security'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Database Vault
            SELECT 'Database Vault' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Database Vault'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- In-Memory Database
            SELECT 'In-Memory Column Store' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME IN ('In-Memory Column Store', 'In-Memory Database')
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Multitenant (>3 PDBs requires EE)
            SELECT 'Multitenant (>3 PDBs)' FROM DUAL 
            WHERE v_db_version_num >= 12
            AND v_is_cdb = 'YES'
            AND (SELECT COUNT(*) FROM V$PDBS WHERE NAME != 'PDB$SEED') > 3
            UNION ALL
            -- Online Redefinition
            SELECT 'Online Redefinition' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Online Redefinition'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Fine Grained Audit
            SELECT 'Fine Grained Audit' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Fine Grained Audit'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Virtual Private Database
            SELECT 'Virtual Private Database (VPD)' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Virtual Private Database (VPD)'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Advanced Replication
            SELECT 'Advanced Replication' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Advanced Replication'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Spatial
            SELECT 'Spatial' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Spatial'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Data Mining
            SELECT 'Data Mining' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Data Mining'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Real Application Security
            SELECT 'Real Application Security' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Real Application Security'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Diagnostics Pack
            SELECT 'Diagnostics Pack' FROM DUAL 
            WHERE EXISTS (
                SELECT 1 FROM DBA_FEATURE_USAGE_STATISTICS 
                WHERE NAME = 'Diagnostics Pack'
                AND CURRENTLY_USED = 'TRUE'
                AND DBID = v_dbid
            )
            UNION ALL
            -- Tuning Pack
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
    
    -- Output CSV row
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