---
title: Oracle to PostgreSQL Migration
description: Complete walkthrough of migrating from Oracle Database to Amazon Aurora PostgreSQL using MAT.
---

# Oracle to PostgreSQL Migration

This comprehensive guide walks through migrating an Oracle database to Amazon Aurora PostgreSQL using MAT's automated tools and best practices.

## Overview

**Migration Details:**
- **Source**: Oracle Database 19c Enterprise Edition
- **Target**: Amazon Aurora PostgreSQL 14.6
- **Database Size**: 500GB with 200 tables
- **Migration Type**: Heterogeneous with minimal downtime
- **Timeline**: 4 weeks (assessment to cutover)

## Prerequisites

### Environment Setup
```bash
# Install MAT CLI
npm install -g @aws/mat-cli

# Configure AWS credentials
aws configure set aws_access_key_id YOUR_ACCESS_KEY
aws configure set aws_secret_access_key YOUR_SECRET_KEY
aws configure set region us-west-2

# Verify MAT installation
mat --version
```

### Network Configuration
```bash
# Create VPC for Aurora cluster
mat network create-vpc \
  --cidr 10.0.0.0/16 \
  --name aurora-migration-vpc \
  --region us-west-2

# Set up security groups
mat security create-sg \
  --name aurora-sg \
  --description "Security group for Aurora PostgreSQL" \
  --vpc-id vpc-12345678 \
  --ingress-rules '[{"port": 5432, "protocol": "tcp", "source": "10.0.0.0/16"}]'
```

## Phase 1: Assessment and Planning

### Database Discovery
```bash
# Connect to Oracle database and run assessment
mat assess database \
  --engine oracle \
  --host oracle-prod.example.com \
  --port 1521 \
  --database PRODDB \
  --username mat_assessment_user \
  --password-file oracle-password.txt \
  --output oracle-assessment.json
```

**Assessment Results:**
- **Compatibility Score**: 85% (Good for migration)
- **Schema Objects**: 200 tables, 150 views, 75 procedures, 50 functions
- **Data Volume**: 500GB across 200 tables
- **Complex Objects**: 12 packages, 25 triggers requiring manual conversion
- **Estimated Migration Time**: 72 hours for full data migration

### Schema Analysis
```bash
# Generate detailed schema analysis
mat analyze schema \
  --assessment oracle-assessment.json \
  --target postgresql \
  --output schema-analysis.json

# Review conversion complexity
mat report schema-complexity \
  --analysis schema-analysis.json \
  --format html \
  --output schema-complexity-report.html
```

**Key Findings:**
- **Automatic Conversion**: 180 tables (90%)
- **Manual Review Required**: 20 tables with Oracle-specific features
- **Stored Procedures**: 60 procedures can be auto-converted, 15 need manual work
- **Data Types**: Most compatible, 5 custom types need mapping

### Cost Analysis
```bash
# Generate cost comparison
mat cost compare \
  --source-assessment oracle-assessment.json \
  --target aurora-postgresql \
  --instance-class db.r5.2xlarge \
  --storage-size 1000 \
  --region us-west-2 \
  --output cost-analysis.json
```

**Cost Comparison (Annual):**
- **Current Oracle**: $180,000 (licenses + infrastructure)
- **Aurora PostgreSQL**: $65,000 (compute + storage)
- **Estimated Savings**: $115,000 (64% reduction)

## Phase 2: Target Environment Setup

### Aurora PostgreSQL Cluster
```bash
# Create Aurora PostgreSQL cluster
mat aurora create \
  --cluster-identifier prod-aurora-postgresql \
  --engine aurora-postgresql \
  --engine-version 14.6 \
  --master-username postgres \
  --master-password-file aurora-password.txt \
  --database-name proddb \
  --vpc-security-group-ids sg-aurora123 \
  --db-subnet-group-name aurora-subnet-group \
  --storage-encrypted true \
  --backup-retention-period 7 \
  --preferred-backup-window "03:00-04:00" \
  --preferred-maintenance-window "sun:04:00-sun:05:00"

# Add Aurora replica for read scaling
mat aurora add-replica \
  --cluster prod-aurora-postgresql \
  --instance-identifier prod-aurora-postgresql-reader-1 \
  --instance-class db.r5.large \
  --publicly-accessible false
```

### Parameter Group Configuration
```bash
# Create custom parameter group
mat aurora create-parameter-group \
  --name prod-postgresql-params \
  --family aurora-postgresql14 \
  --description "Production PostgreSQL parameters"

# Configure parameters for Oracle compatibility
mat aurora modify-parameters \
  --parameter-group prod-postgresql-params \
  --parameters '[
    {"name": "shared_preload_libraries", "value": "pg_stat_statements,orafce"},
    {"name": "log_statement", "value": "mod"},
    {"name": "log_min_duration_statement", "value": "1000"},
    {"name": "max_connections", "value": "500"},
    {"name": "work_mem", "value": "32MB"}
  ]'
```

## Phase 3: Schema Conversion

### Automated Schema Conversion
```bash
# Convert Oracle schema to PostgreSQL
mat convert schema \
  --source-engine oracle \
  --target-engine postgresql \
  --source-host oracle-prod.example.com \
  --source-port 1521 \
  --source-database PRODDB \
  --source-username mat_user \
  --target-host prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com \
  --target-port 5432 \
  --target-database proddb \
  --target-username postgres \
  --output-path schema-conversion/
```

### Review Conversion Report
```bash
# Generate conversion report
mat convert report \
  --conversion-path schema-conversion/ \
  --format html \
  --output conversion-report.html \
  --include-action-items true
```

**Conversion Summary:**
- **Tables**: 195/200 converted automatically (97.5%)
- **Views**: 140/150 converted automatically (93.3%)
- **Procedures**: 60/75 converted automatically (80%)
- **Functions**: 45/50 converted automatically (90%)
- **Manual Actions Required**: 25 items

### Manual Schema Adjustments
```sql
-- Example: Convert Oracle ROWNUM to PostgreSQL
-- Original Oracle query
SELECT * FROM (
  SELECT employee_id, name, ROWNUM as rn 
  FROM employees 
  ORDER BY hire_date
) WHERE rn <= 10;

-- Converted PostgreSQL query
SELECT employee_id, name, ROW_NUMBER() OVER (ORDER BY hire_date) as rn 
FROM employees 
LIMIT 10;
```

```bash
# Apply manual schema fixes
mat convert apply-fixes \
  --conversion-path schema-conversion/ \
  --fixes-file manual-fixes.sql \
  --target-host prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com
```

## Phase 4: Data Migration Setup

### DMS Replication Instance
```bash
# Create DMS replication instance
mat dms create-instance \
  --instance-identifier oracle-to-postgresql-repl \
  --instance-class dms.r5.xlarge \
  --allocated-storage 500 \
  --vpc-security-group-ids sg-dms123 \
  --multi-az true \
  --publicly-accessible false
```

### Source and Target Endpoints
```bash
# Create Oracle source endpoint
mat dms create-endpoint \
  --endpoint-identifier oracle-source \
  --endpoint-type source \
  --engine-name oracle \
  --server-name oracle-prod.example.com \
  --port 1521 \
  --database-name PRODDB \
  --username dms_user \
  --password-file oracle-dms-password.txt \
  --extra-connection-attributes "useLogminerReader=N;useBfile=Y"

# Create PostgreSQL target endpoint
mat dms create-endpoint \
  --endpoint-identifier postgresql-target \
  --endpoint-type target \
  --engine-name postgres \
  --server-name prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com \
  --port 5432 \
  --database-name proddb \
  --username postgres \
  --password-file aurora-dms-password.txt
```

### Test Connections
```bash
# Test source endpoint connection
mat dms test-connection \
  --replication-instance oracle-to-postgresql-repl \
  --endpoint oracle-source

# Test target endpoint connection
mat dms test-connection \
  --replication-instance oracle-to-postgresql-repl \
  --endpoint postgresql-target
```

## Phase 5: Data Migration Execution

### Table Mappings Configuration
```json
{
  "rules": [
    {
      "rule-type": "selection",
      "rule-id": "1",
      "rule-name": "include-all-tables",
      "object-locator": {
        "schema-name": "PRODSCHEMA",
        "table-name": "%"
      },
      "rule-action": "include"
    },
    {
      "rule-type": "transformation",
      "rule-id": "2",
      "rule-name": "convert-schema-name",
      "rule-target": "schema",
      "object-locator": {
        "schema-name": "PRODSCHEMA"
      },
      "rule-action": "rename",
      "value": "public"
    }
  ]
}
```

### Full Load Migration Task
```bash
# Create full load migration task
mat dms create-task \
  --task-identifier oracle-postgresql-full-load \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --replication-instance oracle-to-postgresql-repl \
  --migration-type full-load \
  --table-mappings file://table-mappings.json \
  --task-settings file://task-settings.json

# Start full load migration
mat dms start-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:oracle-postgresql-full-load
```

### Monitor Migration Progress
```bash
# Monitor task progress
mat dms monitor-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:oracle-postgresql-full-load \
  --refresh-interval 30

# Check table statistics
mat dms table-statistics \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:oracle-postgresql-full-load \
  --output table-stats.json
```

**Migration Progress:**
- **Tables Completed**: 180/200 (90%)
- **Data Migrated**: 450GB/500GB (90%)
- **Estimated Completion**: 6 hours remaining
- **Error Count**: 2 tables (data type issues)

### CDC (Change Data Capture) Setup
```bash
# Create CDC task for ongoing replication
mat dms create-task \
  --task-identifier oracle-postgresql-cdc \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --replication-instance oracle-to-postgresql-repl \
  --migration-type cdc \
  --table-mappings file://table-mappings.json \
  --cdc-start-time "2024-01-15T10:00:00Z"

# Start CDC replication
mat dms start-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:oracle-postgresql-cdc
```

## Phase 6: Data Validation

### Automated Data Validation
```bash
# Run comprehensive data validation
mat validate data \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --validation-mode full \
  --output validation-report.json

# Validate row counts
mat validate row-counts \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --schema-mapping PRODSCHEMA:public \
  --output row-count-validation.json

# Validate data integrity
mat validate checksums \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --sample-size 1000 \
  --output checksum-validation.json
```

**Validation Results:**
- **Row Count Match**: 198/200 tables (99%)
- **Data Integrity**: 99.8% match
- **Issues Found**: 2 tables with timestamp precision differences

### Performance Validation
```bash
# Run performance comparison
mat validate performance \
  --source-endpoint oracle-source \
  --target-endpoint postgresql-target \
  --workload-file production-queries.sql \
  --duration 3600 \
  --output performance-comparison.json
```

**Performance Results:**
- **Average Query Time**: 15% improvement
- **Throughput**: 20% increase
- **Resource Utilization**: 30% reduction in CPU usage

## Phase 7: Application Migration

### Connection String Updates
```bash
# Generate new connection strings
mat app update-connections \
  --config-files app-config/ \
  --old-connection "oracle://oracle-prod.example.com:1521/PRODDB" \
  --new-connection "postgresql://prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com:5432/proddb" \
  --output updated-configs/
```

### Application Code Changes
```java
// Before: Oracle-specific code
String sql = "SELECT * FROM (SELECT *, ROWNUM rn FROM employees ORDER BY hire_date) WHERE rn <= ?";

// After: PostgreSQL-compatible code
String sql = "SELECT * FROM employees ORDER BY hire_date LIMIT ?";
```

### Testing Application Changes
```bash
# Run application tests against PostgreSQL
mat test application \
  --config updated-configs/ \
  --test-suite integration-tests/ \
  --database-url postgresql://prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com:5432/proddb \
  --output app-test-results.json
```

## Phase 8: Cutover Planning

### Cutover Checklist
```bash
# Generate cutover checklist
mat cutover generate-checklist \
  --migration-plan migration-plan.json \
  --output cutover-checklist.json

# Validate cutover readiness
mat cutover validate-readiness \
  --checklist cutover-checklist.json \
  --output readiness-report.json
```

### Cutover Execution
```bash
# Stop application traffic
mat cutover stop-traffic \
  --load-balancer my-app-lb \
  --maintenance-page maintenance.html

# Final data sync
mat dms stop-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:oracle-postgresql-cdc

# Switch application to PostgreSQL
mat app deploy \
  --config updated-configs/ \
  --environment production \
  --health-check-url /health

# Resume traffic
mat cutover resume-traffic \
  --load-balancer my-app-lb \
  --target-group postgresql-app-tg
```

## Phase 9: Post-Migration Optimization

### Performance Tuning
```bash
# Analyze query performance
mat optimize analyze-queries \
  --database postgresql://prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com:5432/proddb \
  --duration 24-hours \
  --output query-analysis.json

# Generate optimization recommendations
mat optimize recommend \
  --analysis query-analysis.json \
  --output optimization-recommendations.json

# Apply recommended indexes
mat optimize apply-indexes \
  --recommendations optimization-recommendations.json \
  --database postgresql://prod-aurora-postgresql.cluster-xyz.us-west-2.rds.amazonaws.com:5432/proddb
```

### Monitoring Setup
```bash
# Set up CloudWatch monitoring
mat monitoring setup-cloudwatch \
  --cluster prod-aurora-postgresql \
  --metrics cpu,memory,connections,read-latency,write-latency \
  --alarms monitoring-alarms.json

# Configure Performance Insights
mat monitoring enable-performance-insights \
  --cluster prod-aurora-postgresql \
  --retention-period 7
```

## Results and Benefits

### Migration Metrics
- **Total Migration Time**: 3 weeks (1 week ahead of schedule)
- **Downtime**: 2 hours (during cutover)
- **Data Accuracy**: 99.9%
- **Performance Improvement**: 20% faster queries
- **Cost Savings**: 64% reduction in database costs

### Key Success Factors
1. **Comprehensive Assessment**: Detailed analysis identified all potential issues upfront
2. **Automated Tools**: MAT automation reduced manual effort by 80%
3. **Thorough Testing**: Extensive validation ensured data integrity
4. **Phased Approach**: Incremental migration reduced risk
5. **Team Training**: PostgreSQL training for operations team

## Lessons Learned

### What Worked Well
- **MAT Automation**: Significantly reduced migration complexity
- **CDC Replication**: Minimized downtime during cutover
- **Performance Testing**: Identified optimization opportunities early
- **Comprehensive Validation**: Ensured data integrity throughout

### Areas for Improvement
- **Custom Function Migration**: Required more manual effort than expected
- **Application Testing**: Needed more comprehensive test coverage
- **Team Coordination**: Better communication protocols for cutover

## Next Steps

- **Decommission Oracle**: Plan Oracle database decommissioning
- **Cost Optimization**: Implement Reserved Instances for Aurora
- **Disaster Recovery**: Set up cross-region Aurora replica
- **Advanced Features**: Explore PostgreSQL-specific optimizations

## Resources

- [Database Migration Guide](/migration/database/)
- [Aurora PostgreSQL Best Practices](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraPostgreSQL.BestPractices.html)
- [DMS Troubleshooting Guide](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Troubleshooting.html)