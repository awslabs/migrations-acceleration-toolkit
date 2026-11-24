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
# The loop has two phases, because the two halves fail differently:
#
#   * Before deregistering, nothing has changed, so *any* problem — a failed
#     lookup, a stale request, a partial deregistration — abandons the attempt
#     and keeps the lease. A deregistration that got part-way is undone.
#   * After deregistration is confirmed, this instance is already out of the
#     load balancer and the only acceptable end state is that it stops being
#     the writer. So the script is committed: it re-posts the release
#     instruction and keeps waiting, and it stops re-checking the preconditions
#     — notably the request's age — that only make sense before the point of no
#     return.
#
# It never re-registers after that point, and two review rounds disagreed about
# this, so the reasoning is worth stating. Once committed there are three
# possible states and they are not equally bad:
#
#   deregistered + writer      -> serves nobody, but writes nothing wrong, and
#                                 ends when the ASG terminates this instance
#   registered + writer        -> fine, but only reachable by undoing the
#                                 handoff, which flaps the load balancer
#   registered + NOT writer    -> actively refuses sticky-session users' writes
#
# The third is the only one that corrupts the user's experience, and it is
# exactly what re-registering after a release produces. So after the point of
# no return this script's job is to finish the handoff, not to restore traffic:
# the ASG removes the instance moments later, which is the real repair.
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
# Checked only before the first deregistration — see the phase note above.
REQUEST_TTL_SECONDS={{REQUEST_TTL_SECONDS}}
# Every AWS call is bounded: a hung CLI invocation would otherwise block the
# poll loop indefinitely and the handoff would never retry.
AWS_TIMEOUTS="--cli-connect-timeout 5 --cli-read-timeout 15"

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
  # Anchored to the start of a line (the backend writes one field per line with
  # JSON.stringify(_, null, 2)). An unanchored `.*"key"` could match a *value*
  # containing the same text, or a longer key such as `requester_at`.
  sed -n "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" 2>/dev/null | head -1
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

# Re-register whatever we already pulled out, so abandoning an attempt never
# leaves this instance out of some target groups while still holding the lease.
reregister() {
  for RG in $1; do
    echo "Re-registering $INSTANCE_ID into $RG after an abandoned handoff" >&2
    aws elbv2 register-targets --target-group-arn "$RG" \
      --targets "Id=$INSTANCE_ID" --region "$REGION" $AWS_TIMEOUTS || \
      echo "Lease handoff: could not re-register into $RG" >&2
  done
}

# Atomic, because the backend polls this directory: a plain redirect lets it
# read a partially written (or momentarily empty) file. rename(2) within one
# directory is all-or-nothing.
post_release() {
  # Both steps checked: a full disk or a missing /data/mat used to fail silently
  # here while the loop went on waiting for a release that had never been asked
  # for, leaving a .tmp behind each time.
  if ! printf '{\n  "instance": "%s",\n  "at": "%s"\n}\n' \
    "$INSTANCE_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$RELEASE.tmp"; then
    echo "Lease handoff: could not write the release instruction" >&2
    rm -f "$RELEASE.tmp"
    return 1
  fi
  if ! mv -f "$RELEASE.tmp" "$RELEASE"; then
    echo "Lease handoff: could not install the release instruction" >&2
    rm -f "$RELEASE.tmp"
    return 1
  fi
  return 0
}

# The backend drops its owner sentinel when it releases, so the sentinel
# disappearing — or naming somebody else — is the acknowledgement.
released() {
  local current
  # A missing file is an acknowledgement; an *empty or unreadable* one is not.
  # The backend could be mid-write, and treating that as released would clear
  # the request and go back to watching while this instance is still the writer
  # and already deregistered.
  [ -f "$OWNER" ] || return 0
  current=$(json_field "$OWNER" owner)
  [ -n "$current" ] || return 1
  [ "$current" = "$INSTANCE_ID" ] && return 1
  return 0
}

echo "Lease handoff watcher started on $INSTANCE_ID"

# 0 = watching; 1 = deregistered and committed to completing the handoff.
#
# Persisted, because the state is about the *load balancer*, not about this
# process: if the unit restarts after deregistering (crash, OOM, systemd), an
# in-memory flag would send it back to phase 1, where the now-aged request is
# ignored as stale — leaving the instance deregistered and still the writer.
COMMIT_FLAG=/data/mat/lease.handoff-committed
# The groups this instance pulled itself out of. Persisted next to the flag,
# because they are what `reregister` needs and a resumed run has no memory of
# them — without this, re-registration after a restart silently did nothing.
COMMIT_GROUPS=/data/mat/lease.handoff-groups
COMMITTED=0
REQUESTER=""
DEREGISTERED_GROUPS=""
LAST_STALE=""
if [ -f "$COMMIT_FLAG" ]; then
  COMMITTED=1
  REQUESTER=$(cat "$COMMIT_FLAG" 2>/dev/null || echo "")
  DEREGISTERED_GROUPS=$(cat "$COMMIT_GROUPS" 2>/dev/null || echo "")
  echo "Lease handoff: resuming a committed handoff for ${REQUESTER:-the replacement}"
fi

while true; do
  sleep {{POLL_SECONDS}}

  if [ "$COMMITTED" -eq 0 ]; then
    # ---- Phase 1: nothing has changed yet, so any problem just aborts. ----

    # Only the holder has anything to hand over. The owner file is advisory, but
    # it is exactly the right guard here: without it a non-holding instance
    # would pull itself out of the load balancer for no reason.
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
    # Bounded on both sides: a future-dated request (a skewed clock, or a bad
    # file) has a negative age, which a `-gt TTL` test alone would accept.
    REQUEST_AGE=$(age_seconds "$(json_field "$REQUEST" at)" || echo "")
    if [ -z "$REQUEST_AGE" ] ||
       [ "$REQUEST_AGE" -gt "$REQUEST_TTL_SECONDS" ] ||
       [ "$REQUEST_AGE" -lt 0 ]; then
      # Logged once per distinct request rather than once per poll: a request
      # that is permanently stale would otherwise fill the log forever.
      if [ "$LAST_STALE" != "$REQUESTER" ]; then
        echo "Lease handoff: ignoring a stale, future-dated or undated request from $REQUESTER (age='${REQUEST_AGE:-unparseable}'s)"
        LAST_STALE="$REQUESTER"
      fi
      continue
    fi

    echo "Instance $REQUESTER is waiting for the write lease; handing over"

    # Leave the load balancer, so no further traffic arrives here. Every call is
    # checked: on any failure we abandon this attempt and keep the lease,
    # because releasing it while still registered is the one outcome worse than
    # handing over late.
    if ! ASG_NAME=$(aws autoscaling describe-auto-scaling-instances \
        --instance-ids "$INSTANCE_ID" --region "$REGION" \
        --query 'AutoScalingInstances[0].AutoScalingGroupName' --output text $AWS_TIMEOUTS); then
      echo "Lease handoff: ASG lookup failed; keeping the lease and retrying" >&2
      continue
    fi
    if [ -z "$ASG_NAME" ] || [ "$ASG_NAME" = "None" ]; then
      echo "Lease handoff: this instance is not in an ASG; keeping the lease" >&2
      continue
    fi

    if ! TARGET_GROUPS=$(aws autoscaling describe-load-balancer-target-groups \
        --auto-scaling-group-name "$ASG_NAME" --region "$REGION" \
        --query 'LoadBalancerTargetGroups[].LoadBalancerTargetGroupARN' --output text $AWS_TIMEOUTS); then
      echo "Lease handoff: target-group lookup failed; keeping the lease and retrying" >&2
      continue
    fi
    if [ -z "$TARGET_GROUPS" ]; then
      # No target groups means traffic may still reach this instance by a path
      # we cannot drain, so we must not stop being the writer.
      echo "Lease handoff: the ASG reports no target groups; keeping the lease" >&2
      continue
    fi

    # Persisted *before* the deregistration, not after the confirm loop and the
    # drain: a crash anywhere in that window used to leave the instance
    # deregistered with no record of it, so a restart returned to phase 1 where
    # the aged request is ignored and nothing re-registers. Groups first, then
    # the flag, so the flag is never present without them.
    printf '%s' "$TARGET_GROUPS" > "$COMMIT_GROUPS"
    printf '%s' "$REQUESTER" > "$COMMIT_FLAG"
    DEREGISTERED_GROUPS="$TARGET_GROUPS"

    DEREGISTERED=1
    DONE_GROUPS=""
    for TG in $TARGET_GROUPS; do
      echo "Deregistering $INSTANCE_ID from $TG"
      if ! aws elbv2 deregister-targets --target-group-arn "$TG" \
          --targets "Id=$INSTANCE_ID" --region "$REGION" $AWS_TIMEOUTS; then
        echo "Lease handoff: deregister-targets failed for $TG" >&2
        # Included in the re-register set: the CLI timeout is client-side, so a
        # call that timed out here may still have taken effect on the server.
        DONE_GROUPS="$DONE_GROUPS $TG"
        DEREGISTERED=0
        break
      fi
      DONE_GROUPS="$DONE_GROUPS $TG"
    done
    if [ "$DEREGISTERED" -ne 1 ]; then
      reregister "$DONE_GROUPS"
      rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
      DEREGISTERED_GROUPS=""
      echo "Lease handoff: deregistration incomplete; keeping the lease and retrying" >&2
      continue
    fi

    # Confirm it took effect rather than trusting the API call. Only an explicit
    # draining/unused counts: `--output text` prints "None" whenever the
    # description is absent, which also happens for a wrong arn or an empty
    # result, so treating that as "gone" would skip this check entirely.
    CONFIRMED=0
    for _ in $(seq 1 30); do
      PENDING=0
      for TG in $TARGET_GROUPS; do
        STATE=$(aws elbv2 describe-target-health --target-group-arn "$TG" \
          --targets "Id=$INSTANCE_ID" --region "$REGION" \
          --query 'TargetHealthDescriptions[0].TargetHealth.State' --output text $AWS_TIMEOUTS 2>/dev/null || echo unknown)
        case "$STATE" in
          draining|unused) ;;
          *) PENDING=1 ;;
        esac
      done
      if [ "$PENDING" -eq 0 ]; then CONFIRMED=1; break; fi
      sleep 2
    done
    if [ "$CONFIRMED" -ne 1 ]; then
      reregister "$TARGET_GROUPS"
      rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
      DEREGISTERED_GROUPS=""
      echo "Lease handoff: could not confirm deregistration; keeping the lease and retrying" >&2
      continue
    fi
    echo "Deregistration confirmed on all target groups"

    # Let in-flight requests finish before we stop being able to write. Done
    # once, here, rather than repeated on every retry below.
    echo "Waiting {{DRAIN_SECONDS}}s for in-flight requests"
    sleep {{DRAIN_SECONDS}}

    # Point of no return: from here the only acceptable outcome is that the
    # backend stops being the writer.
    COMMITTED=1
  fi

  # ---- Phase 2: committed. Keep asking until the backend actually releases. --
  #
  # Written as a file rather than sent as a signal: the container's PID 1 is
  # `/bin/sh -c "... & node backend/index.js & ... & wait -n"`, so
  # `docker kill -s HUP` goes to the shell and node never receives it. That was
  # verified on a deployed instance — the lease stayed held and the handler
  # never ran, which left the instance out of the load balancer but still the
  # writer: the one ordering worse than not handing over at all. The backend
  # already polls this directory, so it picks the file up within one poll.
  echo "Instructing the backend to release the write lease for ${REQUESTER:-the replacement}"
  if ! post_release; then
    echo "Lease handoff: will retry posting the release instruction" >&2
    continue
  fi

  RELEASED=0
  for _ in $(seq 1 30); do
    if released; then RELEASED=1; break; fi
    sleep 2
  done
  if [ "$RELEASED" -ne 1 ]; then
    # Keep asking, and change nothing else. Withdrawing the instruction races
    # the backend reading it, and re-registering produces the one state that
    # refuses users' writes (see the header). This instance has no traffic
    # either way; the ASG terminates it shortly.
    echo "Lease handoff: the backend has not released yet; re-posting the instruction on the next poll" >&2
    continue
  fi

  # Acknowledged only now that the release actually happened, so a restart of
  # this unit cannot replay a handoff — and cannot lose one either. Compared
  # first: a *different* requester may have written a new request during the
  # drain and release wait, and deleting that would lose their bid.
  if [ "$(json_field "$REQUEST" requester)" = "$REQUESTER" ]; then
    rm -f "$REQUEST"
  fi
  rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"

  # Deliberately NOT re-registered. This instance is no longer the writer, so
  # putting it back into the load balancer would hand sticky-session users an
  # instance that refuses their writes. It is out of service and stays out; the
  # backend's own release instruction also stands it down, so it will not take
  # the lease back before the ASG removes it.
  echo "Handoff complete; this instance is out of service pending termination"

  # Still watching rather than exiting, so that a *re-registered* instance
  # (only the phase-1 abort path does that) can hand over again later. After a
  # completed handoff there is nothing left to hand over: this instance is
  # deregistered and stood down.
  COMMITTED=0
  REQUESTER=""
  DEREGISTERED_GROUPS=""
done
