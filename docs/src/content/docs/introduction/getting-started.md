---
title: Getting started
description: Learn the basics of MAT and complete your first migration assessment in 15 minutes.
---

This guide will help you understand MAT fundamentals and complete your first migration assessment.

## Prerequisites

Before starting, ensure you have:

- **AWS Account** with appropriate permissions
- **Source system access** (database, application, or infrastructure)
- **Basic command-line knowledge**
- **15 minutes** to complete this guide

## Step 1: Install MAT

Choose your preferred installation method:

### npm (Recommended)
```bash
npm install -g @aws/mat-cli
mat --version
```

### Docker
```bash
docker run --rm -it awslabs/mat:latest mat --version
```

### Python pip
```bash
pip install aws-mat-cli
mat --version
```

## Step 2: Configure AWS Credentials

MAT uses your AWS credentials to access services:

```bash
# Configure AWS CLI (if not already done)
aws configure

# Test connectivity
mat aws test-connection
```

## Step 3: Initialize Your First Project

Create a new migration project:

```bash
# Create project directory
mkdir my-first-migration
cd my-first-migration

# Initialize MAT project
mat init --interactive
```

Follow the interactive prompts:
```
? Project name: my-first-migration
? Migration type: Database
? Source database: Oracle
? Target: Amazon RDS for Oracle
? AWS Region: us-east-1
✓ Project initialized!
```

## Step 4: Run Your First Assessment

Assess your source environment:

```bash
# Database assessment
mat assess database \
  --host your-db-host.com \
  --port 1521 \
  --database ORCL \
  --username readonly_user

# Application assessment
mat assess application \
  --path /path/to/app \
  --type java

# Infrastructure assessment
mat assess infrastructure \
  --vcenter vcenter.example.com \
  --username readonly_user
```

## Step 5: Review Results

Open the generated assessment report:

```bash
# Open in browser
mat report open assessment-report.html

# Or view summary in terminal
mat report summary
```

The assessment provides:
- **Compatibility analysis** for your workloads
- **Sizing recommendations** for AWS resources
- **Cost estimates** for the migration
- **Migration strategy** recommendations
- **Timeline estimates** for completion

## Understanding the Results

### Compatibility Score
- **Green (90-100%)**: Ready to migrate with minimal changes
- **Yellow (70-89%)**: Some modifications needed
- **Red (<70%)**: Significant refactoring required

### Migration Strategies
- **Rehost**: Fastest path, minimal changes
- **Replatform**: Moderate optimization during migration
- **Refactor**: Full modernization for cloud-native benefits

### Cost Analysis
- **Current state costs** (on-premises)
- **Target state costs** (AWS)
- **Migration costs** (one-time)
- **Potential savings** (annual)

## Common First Steps

Based on your assessment results:

### High Compatibility (>90%)
```bash
# Generate migration plan
mat plan create --strategy rehost

# Deploy test environment
mat deploy test-environment
```

### Medium Compatibility (70-89%)
```bash
# Review conversion requirements
mat report conversion-details

# Generate modernization plan
mat plan create --strategy replatform
```

### Low Compatibility (<70%)
```bash
# Get detailed recommendations
mat recommend modernization

# Explore refactoring options
mat plan create --strategy refactor
```

## Next Steps

Now that you've completed your first assessment:

<div class="next-steps">
  <a href="/userguide/quick-start/" class="next-step-card">
    <h3>Complete Quick Start →</h3>
    <p>Execute a full migration workflow from assessment to deployment</p>
  </a>
  <a href="/patterns/database/" class="next-step-card">
    <h3>Database Migration →</h3>
    <p>Deep dive into database migration patterns and best practices</p>
  </a>
  <a href="/tutorials/oracle-postgresql/" class="next-step-card">
    <h3>Follow a Tutorial →</h3>
    <p>Step-by-step guide for specific migration scenarios</p>
  </a>
</div>

## Getting Help

If you encounter issues:

- **Documentation**: Browse the [User Guide](/userguide/installation/)
- **Troubleshooting**: Check [common issues](/resources/troubleshooting/)
- **Community**: Join our [support channels](/resources/support/)
- **Examples**: See [real-world tutorials](/tutorials/oracle-postgresql/)

:::tip[Pro Tip]
Start with a small, non-critical workload for your first migration to gain experience with MAT before tackling production systems.
:::