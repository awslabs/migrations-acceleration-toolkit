#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#
LISTENER_ARN=$(cat /etc/mat/https-listener-arn 2>/dev/null || echo None)
[ "$LISTENER_ARN" = "None" ] || [ -z "$LISTENER_ARN" ] && { echo "No HTTPS listener recorded; skipping maintenance page"; exit 0; }
# Idempotent: clear any stale rule first. Priority is a string in the ELB
# API, so the JMESPath literal must be quoted; a number literal matches nothing.
EXISTING=$(aws elbv2 describe-rules --listener-arn "$LISTENER_ARN" --region {{REGION}} --query "Rules[?Priority=='{{PRIORITY}}']|[0].RuleArn" --output text 2>/dev/null || echo None)
if [ "$EXISTING" != "None" ] && [ -n "$EXISTING" ]; then
  # A failed delete leaves the stale rule holding the priority, so the
  # create below would fail too; exit non-zero so callers know the page
  # was not raised.
  if ! aws elbv2 delete-rule --rule-arn "$EXISTING" --region {{REGION}}; then
    echo "Error: failed to remove stale maintenance rule $EXISTING" >&2
    exit 1
  fi
fi
echo "Raising maintenance page on $LISTENER_ARN"
if ! aws elbv2 create-rule --listener-arn "$LISTENER_ARN" --priority {{PRIORITY}} --conditions file:///etc/mat-maintenance-conditions.json --actions file:///etc/mat-maintenance-action.json --region {{REGION}}; then
  echo "Error: failed to raise maintenance page" >&2
  exit 1
fi
