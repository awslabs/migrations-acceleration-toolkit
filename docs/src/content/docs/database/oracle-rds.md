---
title: Oracle to RDS migration
description: Migrate Oracle databases to Amazon RDS for Oracle with minimal changes and enhanced management.
---

Migrate Oracle databases to Amazon RDS for Oracle to benefit from managed database services while maintaining compatibility with existing applications.

## Overview

Oracle to RDS migration provides a like-for-like migration path that preserves Oracle-specific features while gaining the benefits of AWS managed database services.

## Migration benefits

- **Reduced Management**: Automated backups, patching, and monitoring
- **High Availability**: Multi-AZ deployments with automatic failover
- **Scalability**: Easy vertical and horizontal scaling
- **Security**: Encryption at rest and in transit
- **Cost Optimization**: Pay-as-you-go pricing model

## Prerequisites

- Oracle source database version 11g or higher
- Network connectivity between source and target
- Sufficient privileges for schema export/import
- AWS RDS subnet group configured

## Migration steps

### 1. Assessment and planning
```bash
# Assess Oracle database
mat assess oracle \
  --host oracle.example.com \
  --port 1521 \
  --database PRODDB \
  --username system

# Generate sizing recommendations
mat plan rds-sizing \
  --source-db oracle-assessment.json \
  --target-engine oracle-ee \
  --performance-insights enabled
```

### 2. Create target RDS instance
```bash
# Create RDS Oracle instance
aws rds create-db-instance \
  --db-instance-identifier prod-oracle-rds \
  --db-instance-class db.r5.xlarge \
  --engine oracle-ee \
  --master-username admin \
  --master-user-password SecurePassword123 \
  --allocated-storage 500 \
  --storage-type gp2 \
  --vpc-security-group-ids sg-12345678 \
  --db-subnet-group-name oracle-subnet-group \
  --multi-az \
  --storage-encrypted
```

### 3. Schema migration
```bash
# Export schema using Data Pump
expdp system/password@source \
  schemas=MYAPP \
  directory=DATA_PUMP_DIR \
  dumpfile=myapp_schema.dmp \
  logfile=export.log

# Import to RDS Oracle
impdp admin/password@rds-oracle \
  schemas=MYAPP \
  directory=DATA_PUMP_DIR \
  dumpfile=myapp_schema.dmp \
  logfile=import.log \
  remap_schema=MYAPP:MYAPP_RDS
```

### 4. Data migration with DMS
```bash
# Create DMS replication instance
mat dms create-instance \
  --instance-id oracle-to-rds \
  --instance-class dms.r5.large \
  --vpc-security-groups sg-87654321

# Create source and target endpoints
mat dms create-endpoints \
  --source-oracle oracle.example.com:1521/PRODDB \
  --target-rds prod-oracle-rds.cluster-xyz.us-east-1.rds.amazonaws.com:1521/ORCL

# Start full load and CDC
mat dms create-task \
  --task-id oracle-migration \
  --source-endpoint oracle-source \
  --target-endpoint rds-target \
  --migration-type full-load-and-cdc
```

## Best practices

- Use Oracle Data Pump for schema migration
- Enable Multi-AZ for production workloads
- Configure automated backups with appropriate retention
- Use Parameter Groups for Oracle-specific settings
- Monitor performance with Performance Insights

## Common issues

### Character set compatibility
Ensure source and target use compatible character sets (AL32UTF8 recommended).

### Tablespace management
RDS manages tablespaces automatically - adjust application scripts accordingly.

### Oracle features
Some Oracle Enterprise features may not be available in RDS Standard Edition.

## Next steps

- [Data Validation](/database/validation/) - Verify migrated data integrity
- [Performance Tuning](/database/performance/) - Optimize RDS Oracle performance
- [Monitoring Setup](/database/monitoring/) - Configure CloudWatch monitoring