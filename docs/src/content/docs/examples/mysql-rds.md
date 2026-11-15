---
title: MySQL to Amazon RDS Migration
description: Step-by-step guide for migrating MySQL databases to Amazon RDS with minimal downtime.
---

# MySQL to Amazon RDS Migration

This guide demonstrates migrating a MySQL database to Amazon RDS MySQL with high availability, automated backups, and improved performance.

## Migration Overview

**Source Environment:**
- MySQL 8.0 Community Edition on EC2
- Database Size: 200GB
- Peak Connections: 150 concurrent
- Current Uptime Requirement: 99.5%

**Target Environment:**
- Amazon RDS MySQL 8.0
- Multi-AZ deployment for high availability
- Automated backups and maintenance
- Target Uptime: 99.9%

## Prerequisites

```bash
# Install MAT CLI
npm install -g @aws/mat-cli

# Verify MySQL connectivity
mat test connection \
  --engine mysql \
  --host mysql-server.example.com \
  --port 3306 \
  --database myapp \
  --username mat_user
```

## Phase 1: Assessment

### Database Assessment
```bash
# Run comprehensive MySQL assessment
mat assess database \
  --engine mysql \
  --host mysql-server.example.com \
  --port 3306 \
  --database myapp \
  --username assessment_user \
  --output mysql-assessment.json

# Analyze performance patterns
mat assess performance \
  --assessment mysql-assessment.json \
  --duration 7-days \
  --output performance-analysis.json
```

**Assessment Results:**
- **Compatibility**: 100% (homogeneous migration)
- **Tables**: 85 tables, 12 views
- **Storage Engines**: InnoDB (recommended for RDS)
- **Peak IOPS**: 2,500 read, 800 write
- **Recommended Instance**: db.r5.xlarge

## Phase 2: RDS Setup

### Create RDS Instance
```bash
# Create MySQL RDS instance
mat rds create \
  --db-instance-identifier myapp-prod-rds \
  --engine mysql \
  --engine-version 8.0.35 \
  --instance-class db.r5.xlarge \
  --allocated-storage 500 \
  --storage-type gp3 \
  --iops 3000 \
  --storage-encrypted true \
  --master-username admin \
  --master-password-file rds-password.txt \
  --vpc-security-group-ids sg-rds123 \
  --db-subnet-group-name rds-subnet-group \
  --multi-az true \
  --backup-retention-period 7 \
  --preferred-backup-window "03:00-04:00" \
  --preferred-maintenance-window "sun:04:00-sun:05:00" \
  --deletion-protection true
```

### Configure Parameter Group
```bash
# Create custom parameter group
mat rds create-parameter-group \
  --name myapp-mysql-params \
  --family mysql8.0 \
  --description "Production MySQL parameters"

# Optimize parameters
mat rds modify-parameters \
  --parameter-group myapp-mysql-params \
  --parameters '[
    {"name": "innodb_buffer_pool_size", "value": "{DBInstanceClassMemory*3/4}"},
    {"name": "max_connections", "value": "200"},
    {"name": "slow_query_log", "value": "1"},
    {"name": "long_query_time", "value": "2"},
    {"name": "binlog_format", "value": "ROW"}
  ]'
```

## Phase 3: Migration Setup

### DMS Configuration
```bash
# Create DMS replication instance
mat dms create-instance \
  --instance-identifier mysql-migration-repl \
  --instance-class dms.r5.large \
  --allocated-storage 200 \
  --vpc-security-group-ids sg-dms123 \
  --multi-az false

# Create source endpoint
mat dms create-endpoint \
  --endpoint-identifier mysql-source \
  --endpoint-type source \
  --engine-name mysql \
  --server-name mysql-server.example.com \
  --port 3306 \
  --database-name myapp \
  --username dms_user \
  --password-file mysql-password.txt

# Create target endpoint
mat dms create-endpoint \
  --endpoint-identifier rds-target \
  --endpoint-type target \
  --engine-name mysql \
  --server-name myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com \
  --port 3306 \
  --database-name myapp \
  --username admin \
  --password-file rds-password.txt
```

## Phase 4: Data Migration

### Full Load Migration
```bash
# Create migration task
mat dms create-task \
  --task-identifier mysql-full-load \
  --source-endpoint mysql-source \
  --target-endpoint rds-target \
  --replication-instance mysql-migration-repl \
  --migration-type full-load \
  --table-mappings file://table-mappings.json

# Start migration
mat dms start-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:mysql-full-load

# Monitor progress
mat dms monitor-task \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:mysql-full-load
```

### CDC Setup for Minimal Downtime
```bash
# Enable binary logging on source (if not already enabled)
mat mysql configure-binlog \
  --host mysql-server.example.com \
  --username admin \
  --log-bin mysql-bin \
  --binlog-format ROW

# Create CDC task
mat dms create-task \
  --task-identifier mysql-cdc \
  --source-endpoint mysql-source \
  --target-endpoint rds-target \
  --replication-instance mysql-migration-repl \
  --migration-type cdc \
  --table-mappings file://table-mappings.json \
  --cdc-start-time "2024-01-15T10:00:00Z"
```

## Phase 5: Validation

### Data Validation
```bash
# Validate row counts
mat validate row-counts \
  --source mysql://mysql-server.example.com:3306/myapp \
  --target mysql://myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com:3306/myapp \
  --output row-count-validation.json

# Validate data integrity
mat validate checksums \
  --source mysql://mysql-server.example.com:3306/myapp \
  --target mysql://myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com:3306/myapp \
  --sample-size 1000
```

### Performance Testing
```bash
# Run performance comparison
mat test performance \
  --source mysql://mysql-server.example.com:3306/myapp \
  --target mysql://myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com:3306/myapp \
  --workload production-queries.sql \
  --duration 1800
```

## Phase 6: Application Migration

### Connection Pool Configuration
```java
// Update application configuration
// Before
spring.datasource.url=jdbc:mysql://mysql-server.example.com:3306/myapp
spring.datasource.username=app_user
spring.datasource.password=${DB_PASSWORD}

// After
spring.datasource.url=jdbc:mysql://myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com:3306/myapp
spring.datasource.username=app_user
spring.datasource.password=${DB_PASSWORD}
spring.datasource.hikari.maximum-pool-size=20
spring.datasource.hikari.connection-timeout=30000
```

### Blue-Green Deployment
```bash
# Deploy application with new database configuration
mat app deploy \
  --environment staging \
  --config-file app-config-rds.yml \
  --health-check /health

# Run integration tests
mat test integration \
  --environment staging \
  --test-suite integration-tests/ \
  --output integration-test-results.json
```

## Phase 7: Cutover

### Cutover Execution
```bash
# Stop application writes
mat app maintenance-mode \
  --enable true \
  --message "Database maintenance in progress"

# Wait for CDC to catch up
mat dms wait-for-sync \
  --task-arn arn:aws:dms:us-west-2:123456789012:task:mysql-cdc \
  --timeout 300

# Switch application to RDS
mat app switch-database \
  --config app-config-rds.yml \
  --restart-required true

# Disable maintenance mode
mat app maintenance-mode \
  --enable false
```

**Cutover Results:**
- **Downtime**: 5 minutes
- **Data Loss**: 0 transactions
- **Application Startup**: 30 seconds

## Phase 8: Post-Migration Optimization

### Performance Tuning
```bash
# Enable Performance Insights
mat rds enable-performance-insights \
  --db-instance myapp-prod-rds \
  --retention-period 7

# Analyze slow queries
mat rds analyze-slow-queries \
  --db-instance myapp-prod-rds \
  --duration 24-hours \
  --output slow-query-analysis.json

# Optimize indexes
mat mysql optimize-indexes \
  --host myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com \
  --database myapp \
  --analysis slow-query-analysis.json
```

### Monitoring Setup
```bash
# Set up CloudWatch alarms
mat monitoring create-alarms \
  --resource rds \
  --instance myapp-prod-rds \
  --metrics cpu,connections,read-latency,write-latency \
  --thresholds cpu:80,connections:150,read-latency:0.2,write-latency:0.2 \
  --sns-topic arn:aws:sns:us-west-2:123456789012:rds-alerts
```

## Benefits Achieved

### Performance Improvements
- **Query Performance**: 25% improvement in average response time
- **Connection Handling**: Better connection pooling and management
- **Storage Performance**: Consistent IOPS with gp3 storage

### Operational Benefits
- **Automated Backups**: Point-in-time recovery up to 35 days
- **Multi-AZ**: Automatic failover for high availability
- **Maintenance Windows**: Automated patching and updates
- **Monitoring**: Enhanced monitoring with Performance Insights

### Cost Optimization
- **Infrastructure**: 40% reduction in database infrastructure costs
- **Operations**: Reduced DBA overhead for routine maintenance
- **Licensing**: No MySQL Enterprise license fees

## Best Practices Applied

### Security
```bash
# Enable encryption at rest
--storage-encrypted true

# Configure security groups
mat security configure-rds \
  --instance myapp-prod-rds \
  --allowed-sources app-tier-sg,admin-sg

# Enable SSL connections
mat rds configure-ssl \
  --instance myapp-prod-rds \
  --require-ssl true
```

### Backup and Recovery
```bash
# Configure automated backups
--backup-retention-period 7
--preferred-backup-window "03:00-04:00"

# Create manual snapshot before major changes
mat rds create-snapshot \
  --instance myapp-prod-rds \
  --snapshot-id myapp-pre-upgrade-snapshot
```

## Troubleshooting Common Issues

### Connection Issues
```bash
# Test connectivity
mat test connection \
  --host myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com \
  --port 3306 \
  --timeout 30

# Check security group rules
mat security audit-rds \
  --instance myapp-prod-rds \
  --source-ips app-server-ips.txt
```

### Performance Issues
```bash
# Analyze performance metrics
mat rds performance-analysis \
  --instance myapp-prod-rds \
  --period 24-hours \
  --output performance-report.json

# Check for blocking queries
mat mysql show-processlist \
  --host myapp-prod-rds.cluster-xyz.us-west-2.rds.amazonaws.com \
  --filter-state "Waiting for table metadata lock"
```

## Next Steps

1. **Read Replicas**: Set up read replicas for read scaling
2. **Cross-Region Backup**: Configure cross-region automated backups
3. **Aurora Migration**: Consider migrating to Aurora MySQL for better performance
4. **Cost Optimization**: Implement Reserved Instances for predictable workloads

## Resources

- [Amazon RDS User Guide](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/)
- [MySQL to RDS Migration Best Practices](https://aws.amazon.com/blogs/database/best-practices-for-migrating-mysql-databases-to-amazon-rds/)
- [DMS MySQL Migration Guide](https://docs.aws.amazon.com/dms/latest/userguide/CHAP_Source.MySQL.html)