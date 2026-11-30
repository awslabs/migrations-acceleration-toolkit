#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#
LISTENER_ARN=$(cat /etc/mat/https-listener-arn 2>/dev/null || echo None)
[ "$LISTENER_ARN" = "None" ] || [ -z "$LISTENER_ARN" ] && { echo "No HTTPS listener recorded; skipping maintenance page"; exit 0; }
# The rule's payload is written here rather than in user data. The action
# carries the whole maintenance page as a fixed-response body (~1 KB of the
# 16 KB user-data budget), and this script is its only consumer — so it owns
# it, and the bytes are spent in an S3 asset where size does not matter.
#
# Written on every run rather than once at boot: it is a local heredoc with no
# network involved, so there is nothing gained by caching it, and a run that
# writes what it is about to read cannot be defeated by a half-provisioned
# instance. Substituted at synth from src/user-data/maintenance-page.html.
cat <<'ACTION' > /etc/mat-maintenance-action.json
{{MAINTENANCE_ACTION_JSON}}
ACTION
cat <<'CONDITIONS' > /etc/mat-maintenance-conditions.json
[{"Field":"path-pattern","PathPatternConfig":{"Values":["/*"]}}]
CONDITIONS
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
