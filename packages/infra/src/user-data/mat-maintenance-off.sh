#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#
LISTENER_ARN=$(cat /etc/mat/https-listener-arn 2>/dev/null || echo None)
[ "$LISTENER_ARN" = "None" ] || [ -z "$LISTENER_ARN" ] && { echo "No HTTPS listener recorded"; exit 0; }
RULE=$(aws elbv2 describe-rules --listener-arn "$LISTENER_ARN" --region {{REGION}} --query "Rules[?Priority=='{{PRIORITY}}']|[0].RuleArn" --output text 2>/dev/null || echo None)
if [ "$RULE" != "None" ] && [ -n "$RULE" ]; then
  echo "Removing maintenance page rule $RULE"
  aws elbv2 delete-rule --rule-arn "$RULE" --region {{REGION}} || echo "Warning: failed to remove maintenance page"
fi
