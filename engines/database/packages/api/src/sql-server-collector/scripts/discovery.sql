-- SQL Server Environment Discovery Script
-- Compatible with SQL Server 2012 and above
-- Emits KEY=VALUE lines and DB=name|state|sizeMb rows for parsing.
-- Uses NOCOUNT and unadorned PRINT/SELECT so sqlcmd -h -1 output is stable.

SET NOCOUNT ON;

PRINT 'VERSION=' + CONVERT(VARCHAR(128), SERVERPROPERTY('ProductVersion'));
PRINT 'PRODUCT_LEVEL=' + CONVERT(VARCHAR(128), SERVERPROPERTY('ProductLevel'));
PRINT 'EDITION=' + CONVERT(VARCHAR(128), SERVERPROPERTY('Edition'));
PRINT 'ENGINE_EDITION=' + CONVERT(VARCHAR(32), SERVERPROPERTY('EngineEdition'));
PRINT 'INSTANCE_NAME=' + ISNULL(CONVERT(VARCHAR(128), SERVERPROPERTY('InstanceName')), 'MSSQLSERVER');
PRINT 'HOST_NAME=' + CONVERT(VARCHAR(128), SERVERPROPERTY('MachineName'));
PRINT 'IS_CLUSTERED=' + CONVERT(VARCHAR(8), ISNULL(SERVERPROPERTY('IsClustered'), 0));
PRINT 'IS_HADR_ENABLED=' + CONVERT(VARCHAR(8), ISNULL(SERVERPROPERTY('IsHadrEnabled'), 0));

-- User databases (exclude the four system databases).
-- COLLATE DATABASE_DEFAULT on each catalog column avoids "cannot resolve
-- collation conflict" errors when the instance and database collations differ.
SELECT 'DB=' + CONVERT(VARCHAR(256), d.name) COLLATE DATABASE_DEFAULT
       + '|' + CONVERT(VARCHAR(64), d.state_desc) COLLATE DATABASE_DEFAULT
       + '|' + CONVERT(VARCHAR(32), CONVERT(BIGINT, ISNULL(SUM(mf.size), 0)) * 8 / 1024)
FROM sys.databases d
LEFT JOIN sys.master_files mf ON mf.database_id = d.database_id
WHERE d.database_id > 4
GROUP BY d.name, d.state_desc
ORDER BY d.name;
GO
