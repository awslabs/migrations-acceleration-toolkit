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
# Because that ordering is the whole point, every step before the release is
# *confirmed* rather than attempted: if the ASG lookup, the target-group lookup
# or the deregistration fails — throttling, missing IAM, a transient error — the
# handoff is abandoned and retried on the next poll. Releasing the lease after a
# silently-skipped deregistration would produce exactly the state this script
# exists to prevent.
#
# Deliberately does NOT stop the backend. It stays up serving reads until the
# ASG terminates it, so a deploy that rolls back leaves a working, if
# deregistered, instance rather than a dead one.

set -u

REQUEST=/data/mat/lease.request
OWNER=/data/mat/lease.owner
RELEASE=/data/mat/lease.release
REGION={{REGION}}
# A request older than this is from a deploy that never arrived. Acting on it
# would deregister and silence the only writer with nobody waiting to take over.
REQUEST_TTL_SECONDS={{REQUEST_TTL_SECONDS}}

# IMDS can be briefly unavailable at boot. `-f` so an error body is never
# mistaken for a value, a timeout so a hang does not wedge the unit, and a few
# retries so a slow start is not a failure.
imds() {
  local attempt token
  for attempt in 1 2 3 4 5; do
    token=$(curl -fsS --max-time 5 -X PUT \
      "http://169.254.169.254/latest/api/token" \
      -H "X-aws-ec2-metadata-token-ttl-seconds: 21600" 2>/dev/null) || token=""
    if [ -n "$token" ]; then
      curl -fsS --max-time 5 -H "X-aws-ec2-metadata-token: $token" \
        "http://169.254.169.254/latest/meta-data/$1" 2>/dev/null && return 0
    fi
    sleep $((attempt * 2))
  done
  return 1
}

INSTANCE_ID=$(imds instance-id || echo "")
# An empty or junk id is worse than no id at all: the owner check below compares
# strings, and "" == "" would make a non-holder believe it holds the lease.
case "$INSTANCE_ID" in
  i-[0-9a-f]*) ;;
  *)
    echo "Lease handoff: could not read a valid instance id from IMDS (got '$INSTANCE_ID'); exiting for systemd to retry" >&2
    exit 1
    ;;
esac

# Reads one string field out of the small JSON files the backend writes.
json_field() {
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" 2>/dev/null | head -1
}

# Seconds since an ISO-8601 timestamp, or empty when it cannot be parsed. An
# unparseable timestamp is treated as stale by the caller rather than as fresh.
age_seconds() {
  local when epoch now
  when=$1
  [ -n "$when" ] || return 1
  epoch=$(date -u -d "$when" +%s 2>/dev/null) || return 1
  now=$(date -u +%s)
  echo $((now - epoch))
}

echo "Lease handoff watcher started on $INSTANCE_ID"

while true; do
  sleep {{POLL_SECONDS}}

  # Only the holder has anything to hand over. The owner file is advisory, but
  # it is exactly the right guard here: without it a non-holding instance would
  # pull itself out of the load balancer for no reason.
  [ -f "$OWNER" ] || continue
  OWNER_ID=$(json_field "$OWNER" owner)
  [ -n "$OWNER_ID" ] || continue
  [ "$OWNER_ID" = "$INSTANCE_ID" ] || continue

  [ -f "$REQUEST" ] || continue
  REQUESTER=$(json_field "$REQUEST" requester)
  [ -n "$REQUESTER" ] || continue
  [ "$REQUESTER" != "$INSTANCE_ID" ] || continue

  # A stale request means the requester is long gone. Handing over to nobody
  # would deregister this instance and leave the deployment with no writer.
  REQUEST_AGE=$(age_seconds "$(json_field "$REQUEST" at)" || echo "")
  if [ -z "$REQUEST_AGE" ] || [ "$REQUEST_AGE" -gt "$REQUEST_TTL_SECONDS" ]; then
    echo "Lease handoff: ignoring a stale or undated request from $REQUESTER (age='${REQUEST_AGE:-unparseable}'s)"
    continue
  fi

  echo "Instance $REQUESTER is waiting for the write lease; handing over"

  # 1. Leave the load balancer, so no further traffic arrives here. Every call
  #    is checked: on any failure we abandon this attempt and keep the lease,
  #    because releasing it while still registered is the one outcome worse
  #    than handing over late.
  if ! ASG_NAME=$(aws autoscaling describe-auto-scaling-instances \
      --instance-ids "$INSTANCE_ID" --region "$REGION" \
      --query 'AutoScalingInstances[0].AutoScalingGroupName' --output text); then
    echo "Lease handoff: ASG lookup failed; keeping the lease and retrying" >&2
    continue
  fi
  if [ -z "$ASG_NAME" ] || [ "$ASG_NAME" = "None" ]; then
    echo "Lease handoff: this instance is not in an ASG; keeping the lease" >&2
    continue
  fi

  if ! TARGET_GROUPS=$(aws autoscaling describe-load-balancer-target-groups \
      --auto-scaling-group-name "$ASG_NAME" --region "$REGION" \
      --query 'LoadBalancerTargetGroups[].LoadBalancerTargetGroupARN' --output text); then
    echo "Lease handoff: target-group lookup failed; keeping the lease and retrying" >&2
    continue
  fi
  if [ -z "$TARGET_GROUPS" ]; then
    # No target groups means traffic may still reach this instance by a path we
    # cannot drain, so we must not stop being the writer.
    echo "Lease handoff: the ASG reports no target groups; keeping the lease" >&2
    continue
  fi

  DEREGISTERED=1
  for TG in $TARGET_GROUPS; do
    echo "Deregistering $INSTANCE_ID from $TG"
    if ! aws elbv2 deregister-targets --target-group-arn "$TG" \
        --targets "Id=$INSTANCE_ID" --region "$REGION"; then
      echo "Lease handoff: deregister-targets failed for $TG" >&2
      DEREGISTERED=0
      break
    fi
  done
  if [ "$DEREGISTERED" -ne 1 ]; then
    echo "Lease handoff: deregistration incomplete; keeping the lease and retrying" >&2
    continue
  fi

  # Confirm it actually took effect rather than trusting the API call: the
  # target must be draining or gone from every group before we give up writing.
  CONFIRMED=0
  for _ in $(seq 1 30); do
    PENDING=0
    for TG in $TARGET_GROUPS; do
      # Only an explicit draining/unused counts as deregistered. `--output text`
      # prints "None" whenever the description is absent, which also happens for
      # a wrong target-group arn or an empty result — so treating None (or an
      # empty string, or a failed call) as "gone" would skip the very check this
      # loop exists to perform. Those all count as pending, and the attempt is
      # abandoned if they never resolve.
      STATE=$(aws elbv2 describe-target-health --target-group-arn "$TG" \
        --targets "Id=$INSTANCE_ID" --region "$REGION" \
        --query 'TargetHealthDescriptions[0].TargetHealth.State' --output text 2>/dev/null || echo unknown)
      case "$STATE" in
        draining|unused) ;;
        *) PENDING=1 ;;
      esac
    done
    if [ "$PENDING" -eq 0 ]; then CONFIRMED=1; break; fi
    sleep 2
  done
  if [ "$CONFIRMED" -ne 1 ]; then
    echo "Lease handoff: could not confirm deregistration; keeping the lease and retrying" >&2
    continue
  fi
  echo "Deregistration confirmed on all target groups"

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
  # Written to a temp file and renamed: the backend polls this directory, and a
  # plain redirect lets it read a partially written (or momentarily empty) file.
  # rename(2) within one directory is atomic, so it sees all or nothing.
  printf '{\n  "instance": "%s",\n  "at": "%s"\n}\n' \
    "$INSTANCE_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$RELEASE.tmp"
  mv -f "$RELEASE.tmp" "$RELEASE"

  # Wait for the backend to actually stop being the writer before declaring the
  # handoff done. It drops its owner sentinel on release, so that disappearing
  # (or naming someone else) is the acknowledgement. Removing the request before
  # this — as an earlier version did — meant that if the backend never released,
  # the instance was left deregistered, still the writer, with nothing retrying
  # and no request left to retry from.
  RELEASED=0
  for _ in $(seq 1 30); do
    CURRENT=$(json_field "$OWNER" owner 2>/dev/null || echo "")
    if [ ! -f "$OWNER" ] || [ "$CURRENT" != "$INSTANCE_ID" ]; then
      RELEASED=1
      break
    fi
    sleep 2
  done
  if [ "$RELEASED" -ne 1 ]; then
    # Leave the request in place and keep looping: the backend may be slow, and
    # the next pass re-posts the instruction. Nothing here can un-deregister
    # this instance, so retrying is the only way forward.
    echo "Lease handoff: the backend has not released the lease yet; will retry" >&2
    continue
  fi

  # Acknowledged only now that the release actually happened, so a restart of
  # this unit cannot replay a handoff — and cannot lose one either.
  rm -f "$REQUEST"

  echo "Handoff complete"
  exit 0
done
