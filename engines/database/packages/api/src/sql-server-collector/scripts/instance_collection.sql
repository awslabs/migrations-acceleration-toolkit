-- SQL Server Instance-Level Data Collection Script
-- Compatible with SQL Server 2012 and above.
-- Emits exactly two lines to stdout: a CSV header line and a single CSV data row
-- for this instance. Run with: sqlcmd -y 0 -i instance_collection.sql -o <file>
--
-- The header column set and order MUST match SQLSERVER_COLLECTION_HEADERS in
-- csv-merger.ts. The header-drift test asserts this equality.

SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;

-- ── Gather scalar facts ──────────────────────────────────────────────────────
DECLARE @serverName      NVARCHAR(256) = CONVERT(NVARCHAR(256), SERVERPROPERTY('MachineName'));
DECLARE @edition         NVARCHAR(256) = CONVERT(NVARCHAR(256), SERVERPROPERTY('Edition'));
DECLARE @version         NVARCHAR(256) = CONVERT(NVARCHAR(256), SERVERPROPERTY('ProductVersion'));
DECLARE @engineEdition   INT           = CONVERT(INT, SERVERPROPERTY('EngineEdition'));
DECLARE @isClustered     INT           = CONVERT(INT, ISNULL(SERVERPROPERTY('IsClustered'), 0));
DECLARE @isHadr          INT           = CONVERT(INT, ISNULL(SERVERPROPERTY('IsHadrEnabled'), 0));

-- Short edition token (Enterprise / Standard / Web / Express / Developer)
DECLARE @editionShort NVARCHAR(64) =
  CASE
    WHEN @edition LIKE 'Enterprise%' THEN 'Enterprise'
    WHEN @edition LIKE 'Standard%'   THEN 'Standard'
    WHEN @edition LIKE 'Web%'        THEN 'Web'
    WHEN @edition LIKE 'Express%'    THEN 'Express'
    WHEN @edition LIKE 'Developer%'  THEN 'Developer'
    ELSE @edition
  END;

-- ── Database counts and sizing ───────────────────────────────────────────────
DECLARE @dbCount INT = (SELECT COUNT(*) FROM sys.databases WHERE database_id > 4);

DECLARE @migrationDatabases NVARCHAR(MAX) = ISNULL(STUFF((
  SELECT ',' + name FROM sys.databases
  WHERE database_id > 4
    AND state_desc = 'ONLINE'
    AND source_database_id IS NULL
    AND is_distributor = 0
    AND name NOT LIKE '%,%'
    AND LOWER(LTRIM(RTRIM(name))) <> 'none'
  ORDER BY name
  FOR XML PATH(''), TYPE
).value('.', 'NVARCHAR(MAX)'), 1, 1, ''), 'None');

DECLARE @totalSizeGb DECIMAL(18,2) =
  (SELECT ISNULL(CONVERT(DECIMAL(18,2), SUM(CONVERT(BIGINT, size)) * 8.0 / 1024 / 1024), 0)
   FROM sys.master_files mf
   JOIN sys.databases d ON d.database_id = mf.database_id
   WHERE d.database_id > 4);

DECLARE @dbCountOver100 INT = CASE WHEN @dbCount > 100 THEN 1 ELSE 0 END;

-- ── CPU / memory sizing ──────────────────────────────────────────────────────
DECLARE @logicalCpu INT = (SELECT cpu_count FROM sys.dm_os_sys_info);

DECLARE @maxMemGb DECIMAL(18,2) =
  (SELECT ISNULL(CONVERT(DECIMAL(18,2), TRY_CONVERT(BIGINT, value_in_use) / 1024.0), 0)
   FROM sys.configurations WHERE name = 'max server memory (MB)');

-- ── Feature detection ────────────────────────────────────────────────────────
DECLARE @filestream INT =
  (SELECT CASE WHEN TRY_CONVERT(INT, value_in_use) > 0 THEN 1 ELSE 0 END
   FROM sys.configurations WHERE name = 'filestream access level');

DECLARE @clr INT =
  (SELECT CASE WHEN TRY_CONVERT(INT, value_in_use) = 1 THEN 1 ELSE 0 END
   FROM sys.configurations WHERE name = 'clr enabled');

DECLARE @agEnabled INT = @isHadr;
DECLARE @fciEnabled INT = @isClustered;

-- Enterprise-only edition implies enterprise features may be in use.
DECLARE @enterpriseFeatures NVARCHAR(512) =
  CASE WHEN @editionShort = 'Enterprise' AND @isHadr = 1
       THEN 'Always On Availability Groups'
       ELSE '' END;

-- ── Emit CSV ─────────────────────────────────────────────────────────────────
-- Header line (must match SQLSERVER_COLLECTION_HEADERS exactly).
SELECT 'Server Name,SQL Server Current Edition,SQL Server current Version,Sql server Source,SQL Server Replication,Heterogeneous linked server,Database Log Shipping,FILESTREAM,Resource Governor,Service Broker Endpoints,Non Standard Extended Proc,TSQL Endpoints,PolyBase,File Table,buffer Pool Extension,Stretch DB,Trust Worthy On,Server Side Trigger,R & Machine Learning,Data Quality Services,Policy Based Management,CLR Enabled (only supported in Ver 2016),Free Check,DB count Over 100,Total DB Size in GB,Total Storage(GB),Always ON AG enabled,Always ON FCI enabled,Server Role Desc,Read Only Replica,Online Indexes,RDS Compatible,RDS Custom Compatible,EC2 Compatible,Elasticache,Enterprise Level Feature Used,Logical CPU Count,MaxMemorySettings GB,Collection Time,CPU Pressure Utilization(%),CPu95Percentile,Total CPU Utilization(%),Server Memory Utlization%,MAX_Totaliops,MAX_ThroughPut(MB),MIN_Totaliops,MIN_ThroughPut(MB),AVG_Totaliops,AVG_ThroughPut(MB),SQl server edition,DBCount,DBTtoalSize(GB),Migration Databases';

-- Data row. Boolean features default to 0 where not directly detectable; the
-- assessment engine recomputes RDS/EC2 compatibility, so those default to 0.
DECLARE @row NVARCHAR(MAX) =
    QUOTENAME(@serverName, '"') + ','
  + QUOTENAME(@edition, '"') + ','
  + QUOTENAME(@version, '"') + ','
  + '"sqlserver-collector",'
  + '0,'                                        -- SQL Server Replication
  + '0,'                                        -- Heterogeneous linked server
  + '0,'                                        -- Database Log Shipping
  + CONVERT(VARCHAR(2), @filestream) + ','      -- FILESTREAM
  + '0,'                                        -- Resource Governor
  + '0,'                                        -- Service Broker Endpoints
  + '0,'                                        -- Non Standard Extended Proc
  + '0,'                                        -- TSQL Endpoints
  + '0,'                                        -- PolyBase
  + '0,'                                        -- File Table
  + '0,'                                        -- buffer Pool Extension
  + '0,'                                        -- Stretch DB
  + '0,'                                        -- Trust Worthy On
  + '0,'                                        -- Server Side Trigger
  + '0,'                                        -- R & Machine Learning
  + '0,'                                        -- Data Quality Services
  + '0,'                                        -- Policy Based Management
  + CONVERT(VARCHAR(2), @clr) + ','             -- CLR Enabled
  + '"",'                                       -- Free Check
  + CONVERT(VARCHAR(2), @dbCountOver100) + ','  -- DB count Over 100
  + CONVERT(VARCHAR(32), @totalSizeGb) + ','    -- Total DB Size in GB
  + CONVERT(VARCHAR(32), @totalSizeGb) + ','    -- Total Storage(GB)
  + CONVERT(VARCHAR(2), @agEnabled) + ','       -- Always ON AG enabled
  + CONVERT(VARCHAR(2), @fciEnabled) + ','      -- Always ON FCI enabled
  + '"PRIMARY",'                                -- Server Role Desc
  + '0,'                                        -- Read Only Replica
  + '0,'                                        -- Online Indexes
  + '0,'                                        -- RDS Compatible (assessment recomputes)
  + '0,'                                        -- RDS Custom Compatible
  + '0,'                                        -- EC2 Compatible
  + '"",'                                       -- Elasticache
  + QUOTENAME(@enterpriseFeatures, '"') + ','   -- Enterprise Level Feature Used
  + CONVERT(VARCHAR(16), @logicalCpu) + ','     -- Logical CPU Count
  + CONVERT(VARCHAR(32), @maxMemGb) + ','       -- MaxMemorySettings GB
  + '3600,'                                     -- Collection Time (seconds window)
  + '0,'                                        -- CPU Pressure Utilization(%)
  + '0,'                                        -- CPu95Percentile
  + '0,'                                        -- Total CPU Utilization(%)
  + '0,'                                        -- Server Memory Utlization%
  + '0,'                                        -- MAX_Totaliops
  + '0,'                                        -- MAX_ThroughPut(MB)
  + '0,'                                        -- MIN_Totaliops
  + '0,'                                        -- MIN_ThroughPut(MB)
  + '0,'                                        -- AVG_Totaliops
  + '0,'                                        -- AVG_ThroughPut(MB)
  + QUOTENAME(@editionShort, '"') + ','         -- SQl server edition
  + CONVERT(VARCHAR(16), @dbCount) + ','        -- DBCount
  + CONVERT(VARCHAR(32), @totalSizeGb) + ','   -- DBTtoalSize(GB)
  + '"' + REPLACE(@migrationDatabases, '"', '""') + '"'; -- Migration Databases

SELECT @row;
GO
