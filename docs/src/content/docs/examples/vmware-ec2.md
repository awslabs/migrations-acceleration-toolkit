---
title: VMware to EC2 Migration
description: Complete guide for migrating VMware virtual machines to Amazon EC2 with Application Migration Service.
---

# VMware to EC2 Migration

This comprehensive guide walks through migrating VMware virtual machines to Amazon EC2 using AWS Application Migration Service (MGN) and MAT automation tools.

## Migration Overview

**Source Environment:**
- VMware vSphere 7.0
- 50 virtual machines across 3 hosts
- Mixed workloads: Windows Server 2019, RHEL 8, Ubuntu 20.04
- Total storage: 2TB across VMs

**Target Environment:**
- Amazon EC2 instances
- Multiple instance types optimized for workloads
- EBS storage with encryption
- Auto Scaling and Load Balancing where applicable

## Prerequisites

### Environment Setup
```bash
# Install MAT CLI
npm install -g @aws/mat-cli

# Configure AWS credentials
aws configure set region us-west-2

# Verify VMware connectivity
mat vmware test-connection \
  --vcenter vcenter.example.com \
  --username administrator@vsphere.local \
  --password-file vcenter-password.txt
```

### Network Preparation
```bash
# Create VPC for migrated instances
mat network create-vpc \
  --cidr 10.0.0.0/16 \
  --name vmware-migration-vpc \
  --enable-dns-hostnames true \
  --enable-dns-support true

# Create subnets
mat network create-subnets \
  --vpc-id vpc-12345678 \
  --subnets '[
    {"cidr": "10.0.1.0/24", "az": "us-west-2a", "type": "public"},
    {"cidr": "10.0.2.0/24", "az": "us-west-2b", "type": "public"},
    {"cidr": "10.0.11.0/24", "az": "us-west-2a", "type": "private"},
    {"cidr": "10.0.12.0/24", "az": "us-west-2b", "type": "private"}
  ]'
```

## Phase 1: Discovery and Assessment

### VMware Environment Discovery
```bash
# Discover VMware infrastructure
mat vmware discover \
  --vcenter vcenter.example.com \
  --username administrator@vsphere.local \
  --password-file vcenter-password.txt \
  --output vmware-inventory.json

# Generate detailed assessment
mat assess vmware \
  --inventory vmware-inventory.json \
  --duration 7-days \
  --output vmware-assessment.json
```

**Discovery Results:**
- **Total VMs**: 50 virtual machines
- **Operating Systems**: 
  - Windows Server 2019: 20 VMs
  - RHEL 8: 15 VMs  
  - Ubuntu 20.04: 15 VMs
- **Total vCPUs**: 200 cores
- **Total Memory**: 800GB RAM
- **Total Storage**: 2TB

### Right-Sizing Analysis
```bash
# Analyze resource utilization
mat analyze utilization \
  --assessment vmware-assessment.json \
  --period 30-days \
  --output utilization-analysis.json

# Generate EC2 instance recommendations
mat recommend instances \
  --utilization utilization-analysis.json \
  --target ec2 \
  --optimization cost-optimized \
  --output instance-recommendations.json
```

**Right-Sizing Results:**
- **Over-provisioned VMs**: 30 VMs (60%)
- **Recommended Downsizing**: Average 40% CPU, 25% memory reduction
- **Estimated Cost Savings**: 45% reduction in compute costs

## Phase 2: Migration Planning

### Wave Planning
```bash
# Create migration waves
mat plan waves \
  --inventory vmware-inventory.json \
  --dependencies dependency-map.json \
  --wave-size 10 \
  --output migration-waves.json

# Validate wave dependencies
mat validate waves \
  --waves migration-waves.json \
  --output wave-validation.json
```

**Migration Waves:**
- **Wave 1**: Development/Test environments (10 VMs)
- **Wave 2**: Non-critical applications (15 VMs)
- **Wave 3**: Business applications (15 VMs)
- **Wave 4**: Critical production systems (10 VMs)

### Security Group Configuration
```bash
# Create security groups based on VM roles
mat security create-groups \
  --vpc-id vpc-12345678 \
  --groups '[
    {
      "name": "web-tier-sg",
      "description": "Web tier security group",
      "rules": [
        {"type": "ingress", "port": 80, "protocol": "tcp", "source": "0.0.0.0/0"},
        {"type": "ingress", "port": 443, "protocol": "tcp", "source": "0.0.0.0/0"}
      ]
    },
    {
      "name": "app-tier-sg", 
      "description": "Application tier security group",
      "rules": [
        {"type": "ingress", "port": 8080, "protocol": "tcp", "source": "web-tier-sg"}
      ]
    },
    {
      "name": "db-tier-sg",
      "description": "Database tier security group", 
      "rules": [
        {"type": "ingress", "port": 3306, "protocol": "tcp", "source": "app-tier-sg"}
      ]
    }
  ]'
```

## Phase 3: Application Migration Service Setup

### MGN Service Initialization
```bash
# Initialize Application Migration Service
mat mgn initialize \
  --region us-west-2 \
  --replication-settings file://replication-settings.json

# Create replication template
mat mgn create-template \
  --name vmware-migration-template \
  --instance-type m5.large \
  --security-groups sg-mgn123 \
  --subnet-id subnet-12345678 \
  --ebs-encryption true
```

### Install Replication Agents
```bash
# Generate agent installation commands for Linux VMs
mat mgn generate-agent-commands \
  --os linux \
  --region us-west-2 \
  --output linux-agent-install.sh

# Generate agent installation commands for Windows VMs  
mat mgn generate-agent-commands \
  --os windows \
  --region us-west-2 \
  --output windows-agent-install.ps1
```

**Agent Installation (Linux):**
```bash
# Run on each Linux VM
sudo wget -O ./aws-replication-installer-init.py https://aws-application-migration-service-us-west-2.s3.us-west-2.amazonaws.com/latest/linux/aws-replication-installer-init.py
sudo python3 aws-replication-installer-init.py --region us-west-2 --aws-access-key-id <YOUR_ACCESS_KEY_ID> --aws-secret-access-key <YOUR_SECRET_ACCESS_KEY>
```

**Agent Installation (Windows):**
```powershell
# Run on each Windows VM as Administrator
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri "https://aws-application-migration-service-us-west-2.s3.us-west-2.amazonaws.com/latest/windows/AwsReplicationWindowsInstaller.exe" -OutFile "AwsReplicationWindowsInstaller.exe"
.\AwsReplicationWindowsInstaller.exe --region us-west-2 --aws-access-key-id <YOUR_ACCESS_KEY_ID> --aws-secret-access-key <YOUR_SECRET_ACCESS_KEY>
```

## Phase 4: Replication and Testing

### Monitor Replication Progress
```bash
# Check replication status for all source servers
mat mgn status \
  --output replication-status.json

# Monitor specific server replication
mat mgn monitor \
  --source-server-id s-1234567890abcdef0 \
  --refresh-interval 30
```

### Launch Test Instances
```bash
# Launch test instances for Wave 1
mat mgn launch-test \
  --source-servers file://wave1-servers.json \
  --launch-template lt-test123 \
  --subnet-id subnet-12345678

# Validate test instances
mat test validate-instances \
  --instances file://test-instances.json \
  --tests connectivity,application,performance \
  --output test-validation.json
```

**Test Results:**
- **Connectivity**: 100% success
- **Application Functionality**: 95% success (2 applications need minor config changes)
- **Performance**: Within 5% of source performance

## Phase 5: Cutover Execution

### Wave 1 Cutover (Development/Test)
```bash
# Stop applications on source VMs
mat vmware stop-applications \
  --vms file://wave1-vms.json \
  --graceful-shutdown true

# Launch cutover instances
mat mgn launch-cutover \
  --source-servers file://wave1-servers.json \
  --launch-template lt-prod123 \
  --subnet-id subnet-87654321

# Update DNS records
mat dns update-records \
  --zone-id Z123456789 \
  --mappings file://dns-mappings.json \
  --ttl 300
```

### Application Configuration Updates
```bash
# Update load balancer targets
mat elb update-targets \
  --load-balancer my-app-lb \
  --old-targets file://vmware-targets.json \
  --new-targets file://ec2-targets.json

# Update monitoring configurations
mat monitoring update-targets \
  --old-hosts file://vmware-hosts.json \
  --new-hosts file://ec2-hosts.json \
  --monitoring-system cloudwatch
```

## Phase 6: Post-Migration Optimization

### Instance Right-Sizing
```bash
# Analyze post-migration performance
mat analyze post-migration \
  --instances file://migrated-instances.json \
  --duration 7-days \
  --output post-migration-analysis.json

# Apply right-sizing recommendations
mat optimize instances \
  --analysis post-migration-analysis.json \
  --apply-changes true \
  --schedule-maintenance true
```

### Storage Optimization
```bash
# Optimize EBS volumes
mat optimize ebs \
  --instances file://migrated-instances.json \
  --target-type gp3 \
  --optimize-iops true \
  --output storage-optimization.json

# Implement backup strategy
mat backup setup \
  --instances file://migrated-instances.json \
  --schedule "cron(0 2 * * ? *)" \
  --retention 30-days
```

### Auto Scaling Configuration
```bash
# Set up Auto Scaling for web tier
mat autoscaling setup \
  --launch-template lt-web123 \
  --min-size 2 \
  --max-size 10 \
  --desired-capacity 4 \
  --target-group-arn arn:aws:elasticloadbalancing:us-west-2:123456789012:targetgroup/web-tier/1234567890123456

# Configure scaling policies
mat autoscaling create-policies \
  --asg-name web-tier-asg \
  --scale-up-threshold 70 \
  --scale-down-threshold 30 \
  --cooldown 300
```

## Phase 7: Monitoring and Alerting

### CloudWatch Setup
```bash
# Install CloudWatch agent on all instances
mat monitoring install-agent \
  --instances file://migrated-instances.json \
  --config file://cloudwatch-config.json

# Create custom dashboards
mat monitoring create-dashboard \
  --name "VMware Migration Dashboard" \
  --widgets cpu,memory,disk,network \
  --instances file://migrated-instances.json

# Set up alarms
mat monitoring create-alarms \
  --instances file://migrated-instances.json \
  --thresholds cpu:80,memory:85,disk:90 \
  --sns-topic arn:aws:sns:us-west-2:123456789012:migration-alerts
```

### Application Performance Monitoring
```bash
# Set up X-Ray tracing for applications
mat monitoring setup-xray \
  --applications web-app,api-service \
  --instances file://app-instances.json

# Configure log aggregation
mat logging setup \
  --instances file://migrated-instances.json \
  --log-groups application,system,security \
  --retention 30-days
```

## Migration Results

### Performance Metrics
- **CPU Performance**: 15% improvement due to newer hardware
- **Network Latency**: 20% reduction with optimized networking
- **Storage IOPS**: 3x improvement with gp3 volumes
- **Application Response Time**: 25% improvement

### Cost Analysis
- **Compute Costs**: 45% reduction through right-sizing
- **Storage Costs**: 30% reduction with optimized EBS volumes
- **Operational Costs**: 60% reduction in infrastructure management
- **Total Savings**: $180,000 annually

### Availability Improvements
- **Uptime**: Improved from 99.5% to 99.9%
- **Recovery Time**: Reduced from 4 hours to 30 minutes
- **Backup Frequency**: Increased from weekly to daily
- **Disaster Recovery**: Cross-region backup capability added

## Best Practices Applied

### Security Enhancements
```bash
# Enable encryption at rest
--ebs-encryption true

# Configure IAM roles for instances
mat iam create-instance-roles \
  --roles file://instance-roles.json \
  --policies file://security-policies.json

# Enable VPC Flow Logs
mat network enable-flow-logs \
  --vpc-id vpc-12345678 \
  --log-destination cloudwatch \
  --traffic-type ALL
```

### Operational Excellence
```bash
# Implement Systems Manager for patch management
mat ssm setup-patch-management \
  --instances file://migrated-instances.json \
  --patch-group production \
  --maintenance-window "sun:03:00-sun:05:00"

# Set up automated backups
mat backup create-plan \
  --name production-backup \
  --resources ec2,ebs \
  --schedule daily \
  --retention 30-days
```

## Troubleshooting Common Issues

### Replication Issues
```bash
# Check replication agent status
mat mgn check-agent \
  --source-server-id s-1234567890abcdef0

# Restart replication if needed
mat mgn restart-replication \
  --source-server-id s-1234567890abcdef0

# Check network connectivity
mat network test-connectivity \
  --source vmware-vm.example.com \
  --target replication-server.us-west-2.amazonaws.com \
  --port 1500
```

### Application Issues
```bash
# Check application logs
mat logs tail \
  --instance i-1234567890abcdef0 \
  --log-group /var/log/application \
  --follow true

# Test application connectivity
mat test application \
  --url http://migrated-app.example.com/health \
  --expected-status 200
```

## Decommissioning VMware Environment

### Validation Before Decommission
```bash
# Validate all applications are running on AWS
mat validate migration-complete \
  --vmware-inventory vmware-inventory.json \
  --aws-instances migrated-instances.json \
  --output validation-report.json

# Check for any remaining dependencies
mat analyze dependencies \
  --vmware-vms file://vmware-vms.json \
  --output dependency-check.json
```

### Gradual Decommission
```bash
# Power off non-critical VMs first
mat vmware power-off \
  --vms file://non-critical-vms.json \
  --wait-period 7-days

# Remove VM snapshots and backups
mat vmware cleanup \
  --vms file://decommission-vms.json \
  --remove-snapshots true \
  --remove-backups true
```

## Lessons Learned

### Success Factors
1. **Thorough Assessment**: Detailed discovery prevented migration surprises
2. **Wave Approach**: Phased migration reduced risk and allowed learning
3. **Automated Tools**: MAT automation reduced manual effort by 70%
4. **Testing Strategy**: Comprehensive testing ensured application functionality
5. **Team Training**: AWS training prepared team for new environment

### Areas for Improvement
1. **Application Dependencies**: Better dependency mapping needed upfront
2. **Network Planning**: More detailed network design would have prevented connectivity issues
3. **Change Management**: Better communication with application teams needed

## Next Steps

1. **Cost Optimization**: Implement Reserved Instances and Savings Plans
2. **Modernization**: Evaluate containerization opportunities
3. **Disaster Recovery**: Implement cross-region DR strategy
4. **Automation**: Expand automation for operational tasks

## Resources

- [AWS Application Migration Service User Guide](https://docs.aws.amazon.com/mgn/latest/ug/)
- [VMware Migration Best Practices](https://aws.amazon.com/blogs/enterprise-strategy/vmware-cloud-on-aws-migration-best-practices/)
- [EC2 Instance Types Guide](https://aws.amazon.com/ec2/instance-types/)