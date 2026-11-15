#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#
TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
# Target groups are discovered via the ASG to avoid a dependency cycle
# between the hosting and the load balancer.
ASG_NAME=$(aws autoscaling describe-auto-scaling-instances --instance-ids $INSTANCE_ID --region {{REGION}} --query 'AutoScalingInstances[0].AutoScalingGroupName' --output text 2>/dev/null || echo None)
if [ "$ASG_NAME" != "None" ] && [ -n "$ASG_NAME" ]; then
  TARGET_GROUPS=$(aws autoscaling describe-load-balancer-target-groups --auto-scaling-group-name "$ASG_NAME" --region {{REGION}} --query 'LoadBalancerTargetGroups[].LoadBalancerTargetGroupARN' --output text 2>/dev/null || echo "")
  for TG in $TARGET_GROUPS; do
    echo "Deregistering $INSTANCE_ID from $TG"
    aws elbv2 deregister-targets --target-group-arn "$TG" --targets Id=$INSTANCE_ID --region {{REGION}} || true
  done
  echo "Waiting for in-flight requests to drain"
  sleep {{DRAIN_SECONDS}}
fi
systemctl stop mat-chat-agent || true
systemctl stop mat-backend || true
docker stop -t 30 mat-backend {{CHAT_AGENT_CONTAINER}} || true
sync
