#!/usr/bin/env bash

#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#

generate_self_signed_cert() {
    local domain="mat.internal"
    local cert_dir="packages/infra/certs"
    mkdir -p "$cert_dir"

    openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -nodes \
        -keyout "$cert_dir/private.key" \
        -out "$cert_dir/certificate.pem" \
        -subj "/CN=$domain" \
        -addext "subjectAltName=DNS:$domain"

    openssl x509 -in "$cert_dir/certificate.pem" -out "$cert_dir/certificate.pem" -outform PEM
}

import_certificate_to_acm() {
    local cert_dir="packages/infra/certs"
    local cert_file="$cert_dir/certificate.pem"
    local key_file="$cert_dir/private.key"

    CERTIFICATE_ARN=$(aws acm import-certificate \
        --certificate fileb://$cert_file \
        --private-key fileb://$key_file \
        --output text \
        --query 'CertificateArn')

    echo "Imported certificate with ARN: $CERTIFICATE_ARN"
}

read_cdk_context() {
    local context_file="packages/infra/cdk.context.json"

    # Defaults applied whether or not cdk.context.json exists, so pressing
    # enter to accept the default works on a fresh deploy with no context file.
    SAVED_INSTANCE_CLASS="t4g"
    SAVED_INSTANCE_SIZE="large"
    SAVED_EBS_VOLUME_SIZE="100"
    SAVED_DATA_STORAGE="ebs"
    SAVED_CHAT_AGENT="kiro"
    SAVED_CHAT_MODEL="global.anthropic.claude-sonnet-4-5-20250929-v1:0"

    if [ -f "$context_file" ]; then
        SAVED_HOSTED_ZONE_ID=$(jq -r '.hostedZoneId // empty' "$context_file")
        SAVED_HOSTED_ZONE_NAME=$(jq -r '.hostedZoneName // empty' "$context_file")
        SAVED_DOMAIN_NAME=$(jq -r '.domainName // empty' "$context_file")
        SAVED_USER_POOL_ID=$(jq -r '.cognitoUserPoolId // empty' "$context_file")
        SAVED_USER_POOL_DOMAIN=$(jq -r '.cognitoUserPoolDomain // empty' "$context_file")
        SAVED_ADMIN_USER_EMAIL=$(jq -r '.adminUserEmail // empty' "$context_file")
        SAVED_TLS_CERTIFICATE_ARN=$(jq -r '.tlsCertificateArn // empty' "$context_file")
        SAVED_INSTANCE_CLASS=$(jq -r '.instanceClass // "t4g"' "$context_file")
        SAVED_INSTANCE_SIZE=$(jq -r '.instanceSize // "large"' "$context_file")
        SAVED_EBS_VOLUME_SIZE=$(jq -r '.ebsVolumeSize // "100"' "$context_file")
        SAVED_DATA_STORAGE=$(jq -r '.dataStorage // "ebs"' "$context_file")
        SAVED_CHAT_AGENT=$(jq -r '.chatAgent // "kiro"' "$context_file")
        SAVED_CHAT_MODEL=$(jq -r '.chatModel // "global.anthropic.claude-sonnet-4-5-20250929-v1:0"' "$context_file")
    fi
}

update_cdk_context() {
    local context_file="packages/infra/cdk.context.json"
    # Create empty JSON if file doesn't exist
    if [ ! -f "$context_file" ]; then
        echo "{}" >"$context_file"
    fi

    # Update values if provided
    if [[ ! -z "$HOSTED_ZONE_ID" && ! -z "$HOSTED_ZONE_NAME" && ! -z "$DOMAIN_NAME" ]]; then
        jq --arg id "$HOSTED_ZONE_ID" --arg name "$HOSTED_ZONE_NAME" --arg domain "$DOMAIN_NAME" \
            '.hostedZoneId = $id | .hostedZoneName = $name | .domainName = $domain' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$CERTIFICATE_ARN" ]]; then
        jq --arg arn "$CERTIFICATE_ARN" \
            '.tlsCertificateArn = $arn' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$USER_POOL_ID" && ! -z "$USER_POOL_DOMAIN" ]]; then
        # adminUserEmail is written by its own guarded block below, so it is
        # intentionally omitted here to avoid clobbering a saved value with an
        # empty string.
        jq --arg id "$USER_POOL_ID" --arg domain "$USER_POOL_DOMAIN" \
            '.cognitoUserPoolId = $id | .cognitoUserPoolDomain = $domain' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$INSTANCE_CLASS" && ! -z "$INSTANCE_SIZE" ]]; then
        jq --arg instanceClass "$INSTANCE_CLASS" --arg instanceSize "$INSTANCE_SIZE" \
            '.instanceClass = $instanceClass | .instanceSize = $instanceSize' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$EBS_VOLUME_SIZE" ]]; then
        jq --arg ebsVolumeSize "$EBS_VOLUME_SIZE" \
            '.ebsVolumeSize = $ebsVolumeSize' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$DATA_STORAGE" ]]; then
        jq --arg dataStorage "$DATA_STORAGE" \
            '.dataStorage = $dataStorage' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$ADMIN_USER_EMAIL" ]]; then
        jq --arg email "$ADMIN_USER_EMAIL" \
            '.adminUserEmail = $email' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$CHAT_AGENT" ]]; then
        jq --arg chatAgent "$CHAT_AGENT" \
            '.chatAgent = $chatAgent' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi

    if [[ ! -z "$CHAT_MODEL" ]]; then
        jq --arg chatModel "$CHAT_MODEL" \
            '.chatModel = $chatModel' "$context_file" >"$context_file.tmp" && mv "$context_file.tmp" "$context_file"
    fi
}

echo "Migration Acceleration Toolkit Deployment"
echo "If Hosted Zone ID and Hosted Zone Name are not specified, the tool will be deployed with default Application Load Balancer domain name and use a self-signed certificate."

read_cdk_context

# Prompt for values, showing current values if they exist
if [[ ! -z "$SAVED_HOSTED_ZONE_ID" ]]; then
    echo -n "Hosted Zone ID (enter to use current value: $SAVED_HOSTED_ZONE_ID):"
else
    echo -n "Hosted Zone ID (enter to skip):"
fi
read HOSTED_ZONE_ID
HOSTED_ZONE_ID=${HOSTED_ZONE_ID:-$SAVED_HOSTED_ZONE_ID}

if [[ ! -z "$SAVED_HOSTED_ZONE_NAME" ]]; then
    echo -n "Hosted Zone Name (enter to use current value: $SAVED_HOSTED_ZONE_NAME):"
else
    echo -n "Hosted Zone Name (enter to skip):"
fi
read HOSTED_ZONE_NAME
HOSTED_ZONE_NAME=${HOSTED_ZONE_NAME:-$SAVED_HOSTED_ZONE_NAME}

if [[ ! -z "$HOSTED_ZONE_ID" && ! -z "$HOSTED_ZONE_NAME" ]]; then
    if [[ ! -z "$SAVED_DOMAIN_NAME" ]]; then
        echo -n "Domain Name (enter to use current value: $SAVED_DOMAIN_NAME):"
    else
        echo -n "Domain Name (enter to skip):"
    fi
    read DOMAIN_NAME
    DOMAIN_NAME=${DOMAIN_NAME:-$SAVED_DOMAIN_NAME}

    HOSTED_ZONE_PARAMS="-c hostedZoneId=$HOSTED_ZONE_ID -c hostedZoneName=$HOSTED_ZONE_NAME -c domainName=$DOMAIN_NAME"

    if [[ ! -z "$SAVED_USER_POOL_ID" ]]; then
        echo -n "Cognito User Pool ID (enter to use current value: $SAVED_USER_POOL_ID):"
    else
        echo -n "Cognito User Pool ID (enter to skip):"
    fi
    read USER_POOL_ID
    USER_POOL_ID=${USER_POOL_ID:-$SAVED_USER_POOL_ID}

    if [[ ! -z "$SAVED_USER_POOL_DOMAIN" ]]; then
        echo -n "Cognito User Pool Domain (enter to use current value: $SAVED_USER_POOL_DOMAIN):"
    else
        echo -n "Cognito User Pool Domain (enter to skip):"
    fi
    read USER_POOL_DOMAIN
    USER_POOL_DOMAIN=${USER_POOL_DOMAIN:-$SAVED_USER_POOL_DOMAIN}

    if [[ ! -z "$USER_POOL_ID" && ! -z "$USER_POOL_DOMAIN" ]]; then
        USER_POOL_PARAMS="-c cognitoUserPoolId=$USER_POOL_ID -c cognitoUserPoolDomain=$USER_POOL_DOMAIN"
    fi
fi

if [[ ! -z "$SAVED_INSTANCE_CLASS" ]]; then
    echo -n "Instance Class of EC2 Instance t4g/m7g (enter to use current value: $SAVED_INSTANCE_CLASS):"
else
    echo -n "Instance Class of EC2 Instance t4g/m7g (enter to use default t4g):"
fi
read INSTANCE_CLASS
INSTANCE_CLASS=${INSTANCE_CLASS:-$SAVED_INSTANCE_CLASS}

if [[ $INSTANCE_CLASS != "t4g" && $INSTANCE_CLASS != "m7g" ]]; then
    echo "Instance Class must be either t4g or m7g"
    exit 1
fi

if [[ $INSTANCE_CLASS == "t4g" ]]; then
    INSTANCE_SIZE_LIST="large/xlarge/2xlarge"
else
    INSTANCE_SIZE_LIST="large/xlarge/2xlarge/4xlarge/8xlarge/12xlarge/16xlarge"
fi

if [[ ! -z "$SAVED_INSTANCE_SIZE" ]]; then
    echo -n "Instance Size of EC2 Instance $INSTANCE_CLASS $INSTANCE_SIZE_LIST (enter to use current value: $SAVED_INSTANCE_SIZE):"
else
    echo -n "Instance Class of EC2 Instance $INSTANCE_CLASS $INSTANCE_SIZE_LIST (enter to use default large):"
fi
read INSTANCE_SIZE
INSTANCE_SIZE=${INSTANCE_SIZE:-$SAVED_INSTANCE_SIZE}

echo -n "Data storage for /data: ebs (default; brief maintenance page during deploys) or efs (zero-downtime deploys) (enter to use current value: $SAVED_DATA_STORAGE):"
read DATA_STORAGE
DATA_STORAGE=${DATA_STORAGE:-$SAVED_DATA_STORAGE}

if [[ $DATA_STORAGE != "ebs" && $DATA_STORAGE != "efs" ]]; then
    echo "Data storage must be either ebs or efs"
    exit 1
fi

if [[ $DATA_STORAGE == "ebs" ]]; then
    if [[ ! -z "$SAVED_EBS_VOLUME_SIZE" ]]; then
        echo -n "EBS Volume Size for data storage in Gigabytes (enter to use current value: $SAVED_EBS_VOLUME_SIZE):"
    else
        echo -n "EBS Volume Size for data storage in Gigabytes (enter to use default 100):"
    fi
    read EBS_VOLUME_SIZE
    EBS_VOLUME_SIZE=${EBS_VOLUME_SIZE:-$SAVED_EBS_VOLUME_SIZE}

    if ! [[ "$EBS_VOLUME_SIZE" =~ ^[0-9]+$ ]]; then
        echo "EBS Volume Size must be an integer"
        exit 1
    fi
fi

echo -n "Chat agent: kiro (default; kiro-cli with a Kiro API key) or strands (Strands Agents on Amazon Bedrock via the instance role) (enter to use current value: $SAVED_CHAT_AGENT):"
read CHAT_AGENT
CHAT_AGENT=${CHAT_AGENT:-$SAVED_CHAT_AGENT}

if [[ $CHAT_AGENT != "kiro" && $CHAT_AGENT != "strands" ]]; then
    echo "Invalid chat agent: $CHAT_AGENT (expected kiro or strands)"
    exit 1
fi

# The database engine's report prose and IaC agent always run on Bedrock, so the
# model is asked for whichever chat agent is selected.
echo -n "Bedrock model / inference profile id for the database engine AI features and the strands chat agent (enter to use current value: $SAVED_CHAT_MODEL):"
read CHAT_MODEL
CHAT_MODEL=${CHAT_MODEL:-$SAVED_CHAT_MODEL}

if [[ ! -z "$SAVED_ADMIN_USER_EMAIL" ]]; then
    echo -n "Admin User Email (enter to use current value: $SAVED_ADMIN_USER_EMAIL):"
else
    echo -n "Admin User Email (required):"
fi
read ADMIN_USER_EMAIL
ADMIN_USER_EMAIL=${ADMIN_USER_EMAIL:-$SAVED_ADMIN_USER_EMAIL}
if [[ ! -z "$ADMIN_USER_EMAIL" ]]; then
    ADMIN_EMAIL_PARAMS="-c adminUserEmail=$ADMIN_USER_EMAIL"
fi

echo "Deploying Migration Accleration Toolkit to your AWS Account with the following configuration:"
if [[ -z "$HOSTED_ZONE_PARAMS" ]]; then
    echo "Hosted Zone: NOT CONFIGURED"
    if [[ ! -z "$SAVED_TLS_CERTIFICATE_ARN" ]]; then
        echo "Using existing TLS certificate: $SAVED_TLS_CERTIFICATE_ARN"
        TLS_CERTIFICATE_PARAMS="-c tlsCertificateArn=$SAVED_TLS_CERTIFICATE_ARN"
    else
        echo "Generating self-signed certificate..."
        generate_self_signed_cert
        echo "Importing certificate to ACM..."
        import_certificate_to_acm
        TLS_CERTIFICATE_PARAMS="-c tlsCertificateArn=$CERTIFICATE_ARN"
    fi
else
    echo "Hosted Zone ID: $HOSTED_ZONE_ID"
    echo "Hosted Zone Name: $HOSTED_ZONE_NAME"
    echo "Domain Name: $DOMAIN_NAME"
fi
if [[ -z "$USER_POOL_PARAMS" ]]; then
    echo "Authentication: NEW COGNITO USER POOL"
else
    echo "Cognito User Pool ID: $USER_POOL_ID"
    echo "Cognito User Pool Domain: $USER_POOL_DOMAIN"
fi

echo "Instance Class: $INSTANCE_CLASS"
echo "Instance Size: $INSTANCE_SIZE"
echo "Chat Agent: $CHAT_AGENT"
echo "Bedrock Model: $CHAT_MODEL"
echo "Data Storage: $DATA_STORAGE"
if [[ $DATA_STORAGE == "ebs" ]]; then
    echo "EBS Volume Size: $EBS_VOLUME_SIZE GB"
fi

if [[ -z "$ADMIN_EMAIL_PARAMS" ]]; then
    echo "Admin User Email: MUST BE PROVIDED"
    exit 1
else
    echo "Admin User Email: $ADMIN_USER_EMAIL"
fi

echo -n "Please confirm (y/n):"
read CONFIRMATION

if [[ ! "$CONFIRMATION" == "y" ]]; then
    echo "Aborted."
    exit 0
fi

update_cdk_context

# build
echo -n "Press enter key to continue to build or type s and press enter key to skip the build process and start deployment. (enter/s):"
read CONFIRM_NO_BUILD

if [[ ! "$CONFIRM_NO_BUILD" == "s" ]]; then
    echo "Start building Migration Accleration Toolkit".
    # Run the build steps as a single &&-chain so a failure in ANY step
    # (not just the last one) falls through to the error handling below.
    # The engine build runs in a subshell so its `cd` is scoped and a failed
    # `cd` cannot cause later steps to run in the wrong directory.
    if (cd engines/database && npm ci && npm run build) \
        && pnpm install --frozen-lockfile \
        && pnpm build:all; then
        echo "Migration Accleration Toolkit built successfully."
    else
        echo -n "Build failed. Please confirm if you still want to proceed with the deployment (y/n):"
        read CONFIRM_DEPLOYMENT
        if [[ ! "$CONFIRM_DEPLOYMENT" == "y" ]]; then
            echo "Aborted."
            exit 0
        fi
    fi
fi

# deploy
echo "Start deploying Migration Accleration Toolkit"
pnpm nx run infra:deploy
echo "Deployment completed"
