-- Oracle Instance Level Data Collection Script (Without AWR)
-- Compatible with Oracle 11g and above
-- Uses V$SYSMETRIC_HISTORY for recent performance data (last hour)
-- Run as SYSDBA or user with SELECT_CATALOG_ROLE
-- Run against non-CDB database or CDB Container database
-- For RAC: Generates one CSV with all instances as rows plus cluster aggregation

SET LINESIZE 32767
SET PAGESIZE 0
SET FEEDBACK OFF
SET VERIFY OFF
SET HEADING OFF
SET TRIMSPOOL ON
SET SERVEROUTPUT ON SIZE UNLIMITED
SET WRAP OFF

-- Generate dynamic spool filename
COLUMN spool_filename NEW_VALUE spool_file
SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) || '_' || LOWER(NAME) || '_oracle_instance_level_data.csv' AS spool_filename FROM V$DATABASE;

SPOOL &spool_file

-- CSV Header
SELECT 'Server Name,CDB/Instance Name,Database Version,Database Edition,RAC Cluster,Nodes,Total PDB Count,vCPU Count,Total Memory (GB),Free Memory (GB),Total Storage (GB),CPU Average 99th Percentile,CPU Maximum 90th Percentile,IOPS Average 99th Percentile,IOPS Maximum 50th Percentile,Throughput Average 99th Percentile (MB/s),Throughput Maximum 50th Percentile (MB/s),Network Throughput Average (MB/s),Network Throughput Maximum (MB/s)' AS header FROM DUAL;

-- Instance Level Data Collection
DECLARE
    v_cdb_name VARCHAR2(100);
    v_db_version VARCHAR2(20);
    v_db_edition VARCHAR2(50);
    v_rac_cluster VARCHAR2(1) := 'N';
    v_nodes NUMBER := 1;
    v_total_pdb_count NUMBER := 0;
    v_vcpu_count NUMBER;
    v_total_memory NUMBER;
    v_total_storage NUMBER;
    v_cpu_avg_99 NUMBER;
    v_cpu_max_90 NUMBER;
    v_free_memory NUMBER;
    v_iops_avg_99 NUMBER;
    v_iops_max_50 NUMBER;
    v_throughput_avg_99 NUMBER;
    v_throughput_max_50 NUMBER;
    v_network_avg NUMBER;
    v_network_max NUMBER;
    v_is_cdb VARCHAR2(3) := 'NO';
    v_db_version_num NUMBER;
BEGIN
    -- Get CDB/DB Name
    SELECT NAME INTO v_cdb_name FROM V$DATABASE;
    
    -- Get DB Version
    SELECT VERSION INTO v_db_version FROM V$INSTANCE;
    SELECT TO_NUMBER(REGEXP_SUBSTR(VERSION, '[0-9]+')) INTO v_db_version_num FROM V$INSTANCE;
    
    -- Get DB Edition
    SELECT CASE
        WHEN UPPER(BANNER) LIKE '%ENTERPRISE%' THEN 'Enterprise Edition'
        WHEN UPPER(BANNER) LIKE '%STANDARD EDITION 2%' THEN 'Standard Edition 2'
        WHEN UPPER(BANNER) LIKE '%STANDARD%' THEN 'Standard Edition'
        WHEN UPPER(BANNER) LIKE '%FREE%' THEN 'Free Edition'
        ELSE 'Unknown Edition'
    END INTO v_db_edition
    FROM V$VERSION WHERE BANNER LIKE 'Oracle%' AND ROWNUM = 1;
    
    -- Check if RAC
    BEGIN
        SELECT CASE WHEN VALUE = 'TRUE' THEN 'Y' ELSE 'N' END INTO v_rac_cluster
        FROM V$PARAMETER WHERE NAME = 'cluster_database';
        
        IF v_rac_cluster = 'Y' THEN
            SELECT COUNT(*) INTO v_nodes FROM GV$INSTANCE;
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            v_rac_cluster := 'N';
            v_nodes := 1;
    END;
    
    -- Get Total PDB Count
    IF v_db_version_num >= 12 THEN
        BEGIN
            EXECUTE IMMEDIATE 'SELECT CDB FROM V$DATABASE' INTO v_is_cdb;
            IF v_is_cdb = 'YES' THEN
                EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM V$PDBS WHERE NAME != ''PDB$SEED''' INTO v_total_pdb_count;
            END IF;
        EXCEPTION
            WHEN OTHERS THEN
                v_total_pdb_count := 0;
        END;
    END IF;
    
    -- Get Total Storage (GB)
    SELECT ROUND(SUM(BYTES)/1024/1024/1024, 0) INTO v_total_storage FROM DBA_DATA_FILES;
    
    -- Loop through each instance (for RAC) or single instance
    FOR inst IN (SELECT INSTANCE_NUMBER, INSTANCE_NAME, HOST_NAME FROM GV$INSTANCE ORDER BY INSTANCE_NUMBER) LOOP
        
        -- Get vCPU Count for this instance
        SELECT VALUE INTO v_vcpu_count
        FROM GV$OSSTAT
        WHERE STAT_NAME = 'NUM_CPUS'
        AND INST_ID = inst.INSTANCE_NUMBER;
        
        -- Get Total Memory (GB) for this instance
        SELECT ROUND(VALUE/1024/1024/1024, 2) INTO v_total_memory
        FROM GV$OSSTAT
        WHERE STAT_NAME = 'PHYSICAL_MEMORY_BYTES'
        AND INST_ID = inst.INSTANCE_NUMBER;
        
        -- Get Free Memory (GB) for this instance
        BEGIN
            SELECT ROUND(VALUE/1024/1024/1024, 2) INTO v_free_memory
            FROM GV$OSSTAT
            WHERE STAT_NAME = 'FREE_MEMORY_BYTES'
            AND INST_ID = inst.INSTANCE_NUMBER;
        EXCEPTION
            WHEN OTHERS THEN
                v_free_memory := 0;
        END;
        
        -- Get CPU metrics (convert from % to threads by dividing by 100)
        BEGIN
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/100, 2) INTO v_cpu_avg_99
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Host CPU Utilization (%)'
            AND INST_ID = inst.INSTANCE_NUMBER;
            
            SELECT ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY MAXVAL)/100, 2) INTO v_cpu_max_90
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Host CPU Utilization (%)'
            AND INST_ID = inst.INSTANCE_NUMBER;
        EXCEPTION
            WHEN OTHERS THEN
                v_cpu_avg_99 := 0;
                v_cpu_max_90 := 0;
        END;
        
        -- Get IOPS metrics
        BEGIN
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE), 0) INTO v_iops_avg_99
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL), 0) INTO v_iops_max_50
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Physical Write Total IO Requests Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
        EXCEPTION
            WHEN OTHERS THEN
                v_iops_avg_99 := 0;
                v_iops_max_50 := 0;
        END;
        
        -- Get Throughput metrics (MB/s with 3 decimal points)
        BEGIN
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/1024/1024, 3) INTO v_throughput_avg_99
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL)/1024/1024, 3) INTO v_throughput_max_50
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Physical Write Total Bytes Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
        EXCEPTION
            WHEN OTHERS THEN
                v_throughput_avg_99 := 0;
                v_throughput_max_50 := 0;
        END;
        
        -- Get Network Throughput (MB/s with 3 decimal points)
        BEGIN
            SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/1024/1024, 3) INTO v_network_avg
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Network Traffic Volume Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
            
            SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL)/1024/1024, 3) INTO v_network_max
            FROM GV$SYSMETRIC_SUMMARY
            WHERE METRIC_NAME = 'Network Traffic Volume Per Sec'
            AND INST_ID = inst.INSTANCE_NUMBER;
        EXCEPTION
            WHEN OTHERS THEN
                v_network_avg := 0;
                v_network_max := 0;
        END;
        
        -- Output CSV row for this instance
        DBMS_OUTPUT.PUT_LINE(
            inst.HOST_NAME || ',' ||
            v_cdb_name || ',' ||
            v_db_version || ',' ||
            v_db_edition || ',' ||
            v_rac_cluster || ',' ||
            v_nodes || ',' ||
            v_total_pdb_count || ',' ||
            v_vcpu_count || ',' ||
            v_total_memory || ',' ||
            v_free_memory || ',' ||
            v_total_storage || ',' ||
            v_cpu_avg_99 || ',' ||
            v_cpu_max_90 || ',' ||
            v_iops_avg_99 || ',' ||
            v_iops_max_50 || ',' ||
            v_throughput_avg_99 || ',' ||
            v_throughput_max_50 || ',' ||
            v_network_avg || ',' ||
            v_network_max
        );
    END LOOP;
    
    -- RAC Cluster Level Aggregation (if RAC)
    IF v_rac_cluster = 'Y' THEN
        DECLARE
            v_cluster_hosts VARCHAR2(4000);
            v_cluster_vcpu NUMBER := 0;
            v_cluster_memory NUMBER := 0;
            v_cluster_free_memory NUMBER := 0;
            v_cluster_cpu_avg_99 NUMBER := 0;
            v_cluster_cpu_max_90 NUMBER := 0;
            v_cluster_iops_avg_99 NUMBER := 0;
            v_cluster_iops_max_50 NUMBER := 0;
            v_cluster_throughput_avg_99 NUMBER := 0;
            v_cluster_throughput_max_50 NUMBER := 0;
            v_cluster_network_avg NUMBER := 0;
            v_cluster_network_max NUMBER := 0;
        BEGIN
            -- Get comma-separated list of all hosts
            SELECT LISTAGG(HOST_NAME, ',') WITHIN GROUP (ORDER BY INSTANCE_NUMBER)
            INTO v_cluster_hosts
            FROM GV$INSTANCE;
            
            -- Sum vCPU and memory across all instances
            SELECT SUM(VALUE) INTO v_cluster_vcpu
            FROM GV$OSSTAT
            WHERE STAT_NAME = 'NUM_CPUS';
            
            SELECT ROUND(SUM(VALUE)/1024/1024/1024, 2) INTO v_cluster_memory
            FROM GV$OSSTAT
            WHERE STAT_NAME = 'PHYSICAL_MEMORY_BYTES';
            
            SELECT ROUND(AVG(VALUE)/1024/1024/1024, 2) INTO v_cluster_free_memory
            FROM GV$OSSTAT
            WHERE STAT_NAME = 'FREE_MEMORY_BYTES';
            
            -- Get cluster-level CPU metrics (no INST_ID filter, convert to threads)
            BEGIN
                SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/100, 2) INTO v_cluster_cpu_avg_99
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Host CPU Utilization (%)';
                
                SELECT ROUND(PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY MAXVAL)/100, 2) INTO v_cluster_cpu_max_90
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Host CPU Utilization (%)';
            EXCEPTION
                WHEN OTHERS THEN
                    v_cluster_cpu_avg_99 := 0;
                    v_cluster_cpu_max_90 := 0;
            END;
            
            -- Get cluster-level IOPS metrics
            BEGIN
                SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE), 0) INTO v_cluster_iops_avg_99
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Physical Read Total IO Requests Per Sec';
                
                SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL), 0) INTO v_cluster_iops_max_50
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Physical Write Total IO Requests Per Sec';
            EXCEPTION
                WHEN OTHERS THEN
                    v_cluster_iops_avg_99 := 0;
                    v_cluster_iops_max_50 := 0;
            END;
            
            -- Get cluster-level Throughput metrics
            BEGIN
                SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/1024/1024, 3) INTO v_cluster_throughput_avg_99
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Physical Read Total Bytes Per Sec';
                
                SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL)/1024/1024, 3) INTO v_cluster_throughput_max_50
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Physical Write Total Bytes Per Sec';
            EXCEPTION
                WHEN OTHERS THEN
                    v_cluster_throughput_avg_99 := 0;
                    v_cluster_throughput_max_50 := 0;
            END;
            
            -- Get cluster-level Network metrics
            BEGIN
                SELECT ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY AVERAGE)/1024/1024, 3) INTO v_cluster_network_avg
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Network Traffic Volume Per Sec';
                
                SELECT ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY MAXVAL)/1024/1024, 3) INTO v_cluster_network_max
                FROM GV$SYSMETRIC_SUMMARY
                WHERE METRIC_NAME = 'Network Traffic Volume Per Sec';
            EXCEPTION
                WHEN OTHERS THEN
                    v_cluster_network_avg := 0;
                    v_cluster_network_max := 0;
            END;
            
            -- Output cluster-level aggregated row
            DBMS_OUTPUT.PUT_LINE(
                v_cluster_hosts || ',' ||
                v_cdb_name || ',' ||
                v_db_version || ',' ||
                v_db_edition || ',' ||
                v_rac_cluster || ',' ||
                v_nodes || ',' ||
                v_total_pdb_count || ',' ||
                v_cluster_vcpu || ',' ||
                v_cluster_memory || ',' ||
                v_cluster_free_memory || ',' ||
                v_total_storage || ',' ||
                v_cluster_cpu_avg_99 || ',' ||
                v_cluster_cpu_max_90 || ',' ||
                v_cluster_iops_avg_99 || ',' ||
                v_cluster_iops_max_50 || ',' ||
                v_cluster_throughput_avg_99 || ',' ||
                v_cluster_throughput_max_50 || ',' ||
                v_cluster_network_avg || ',' ||
                v_cluster_network_max
            );
        END;
    END IF;
END;
/

SPOOL OFF

SET FEEDBACK ON
SET VERIFY ON

EXIT
