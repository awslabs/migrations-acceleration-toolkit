#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#

# Hand the SQLite write lease over to a replacement instance as soon as it asks,
# instead of making it wait out the load balancer's deregistration delay.
#
# Why this is a host script rather than backend code: the correct order is
# "leave the load balancer, *then* stop being the writer". An instance that
# released the lease while still registered would keep serving requests it can
# no longer write for, and with sticky sessions some users would have every
# write refused. Deregistering needs the AWS CLI and the instance role, which
# live out here — and mat-drain.sh already proves the pattern.
#
# Deliberately does NOT stop the backend. It stays up serving reads until the
# ASG terminates it, so a deploy that rolls back leaves a working, if
# deregistered, instance rather than a dead one.

REQUEST=/data/mat/lease.request
OWNER=/data/mat/lease.owner

TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")
INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)

# Reads one string field out of the small JSON files the backend writes.
json_field() {
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" 2>/dev/null | head -1
}

echo "Lease handoff watcher started on $INSTANCE_ID"

while true; do
  sleep {{POLL_SECONDS}}

  # Only the holder has anything to hand over. The owner file is advisory, but
  # it is exactly the right guard here: without it a non-holding instance would
  # pull itself out of the load balancer for no reason.
  [ -f "$OWNER" ] || continue
  [ "$(json_field "$OWNER" owner)" = "$INSTANCE_ID" ] || continue

  [ -f "$REQUEST" ] || continue
  REQUESTER=$(json_field "$REQUEST" requester)
  [ -n "$REQUESTER" ] || continue
  [ "$REQUESTER" != "$INSTANCE_ID" ] || continue

  echo "Instance $REQUESTER is waiting for the write lease; handing over"

  # 1. Leave the load balancer, so no further traffic arrives here.
  ASG_NAME=$(aws autoscaling describe-auto-scaling-instances --instance-ids "$INSTANCE_ID" --region {{REGION}} --query 'AutoScalingInstances[0].AutoScalingGroupName' --output text 2>/dev/null || echo None)
  if [ "$ASG_NAME" != "None" ] && [ -n "$ASG_NAME" ]; then
    TARGET_GROUPS=$(aws autoscaling describe-load-balancer-target-groups --auto-scaling-group-name "$ASG_NAME" --region {{REGION}} --query 'LoadBalancerTargetGroups[].LoadBalancerTargetGroupARN' --output text 2>/dev/null || echo "")
    for TG in $TARGET_GROUPS; do
      echo "Deregistering $INSTANCE_ID from $TG"
      aws elbv2 deregister-targets --target-group-arn "$TG" --targets "Id=$INSTANCE_ID" --region {{REGION}} || true
    done
  fi

  # 2. Let in-flight requests finish before we stop being able to write.
  echo "Waiting {{DRAIN_SECONDS}}s for in-flight requests"
  sleep {{DRAIN_SECONDS}}

  # 3. Stop being the writer, now that nothing is routed here any more.
  #
  #    Written as a file rather than sent as a signal: the container's PID 1 is
  #    `/bin/sh -c "... & node backend/index.js & ... & wait -n"`, so
  #    `docker kill -s HUP` goes to the shell and node never receives it. That
  #    was verified on a deployed instance -- the lease stayed held and the
  #    handler never ran, which left this instance out of the load balancer but
  #    still the writer: the one ordering worse than not handing over at all.
  #    The backend already polls this directory, so it picks the file up within
  #    one poll interval.
  echo "Instructing the backend to release the write lease for $REQUESTER"
  printf '{\n  "instance": "%s",\n  "at": "%s"\n}\n' \
    "$INSTANCE_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /data/mat/lease.release

  echo "Handoff complete"
  exit 0
done
