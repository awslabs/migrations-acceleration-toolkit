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
# The backend's positive acknowledgement that it has stopped being the writer.
RELEASED_ACK=/data/mat/lease.released
REGION={{REGION}}
# A request older than this is from a deploy that never arrived. Acting on it
# would deregister and silence the only writer with nobody waiting to take over.
# Checked only before the first deregistration — see the phase note above.
REQUEST_TTL_SECONDS={{REQUEST_TTL_SECONDS}}
# Every AWS call is bounded: a hung CLI invocation would otherwise block the
# poll loop indefinitely and the handoff would never retry.
AWS_TIMEOUTS="--cli-connect-timeout 5 --cli-read-timeout 15"
# How long to wait, after withdrawing a release instruction, before concluding
# the backend will not act on it. Must comfortably exceed the backend's own poll
# interval, since deleting the file cannot unread it.
RELEASE_SETTLE_SECONDS={{RELEASE_SETTLE_SECONDS}}
# How old a release instruction may get before it is re-posted. Must stay
# comfortably below the backend's own instruction TTL, or the backend stops
# honouring the file while this script still believes it is live.
RELEASE_REFRESH_SECONDS={{RELEASE_REFRESH_SECONDS}}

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
# Returns non-zero if any group failed, so the caller can keep the persisted
# record: deleting it after a failed re-registration would leave the instance
# out of the load balancer with nothing left that knows to put it back.
reregister() {
  local rc=0
  for RG in $1; do
    echo "Re-registering $INSTANCE_ID into $RG after an abandoned handoff" >&2
    if ! aws elbv2 register-targets --target-group-arn "$RG" \
      --targets "Id=$INSTANCE_ID" --region "$REGION" $AWS_TIMEOUTS; then
      echo "Lease handoff: could not re-register into $RG" >&2
      rc=1
    fi
  done
  return $rc
}

# Deregisters every group and waits for the load balancer to agree. Idempotent,
# so it is safe to re-run against groups that are already out — which is what
# the resume path relies on.
#
# Only an explicit draining/unused counts: `--output text` prints "None"
# whenever the description is absent, which also happens for a wrong arn or an
# empty result, so treating that as "gone" would skip the check entirely.
ensure_deregistered() {
  local groups="$1" tg state pending attempt
  for tg in $groups; do
    echo "Deregistering $INSTANCE_ID from $tg"
    if ! aws elbv2 deregister-targets --target-group-arn "$tg" \
        --targets "Id=$INSTANCE_ID" --region "$REGION" $AWS_TIMEOUTS; then
      echo "Lease handoff: deregister-targets failed for $tg" >&2
      return 1
    fi
  done
  for attempt in $(seq 1 30); do
    pending=0
    for tg in $groups; do
      state=$(aws elbv2 describe-target-health --target-group-arn "$tg" \
        --targets "Id=$INSTANCE_ID" --region "$REGION" \
        --query 'TargetHealthDescriptions[0].TargetHealth.State' --output text $AWS_TIMEOUTS 2>/dev/null || echo unknown)
      case "$state" in
        draining|unused) ;;
        *) pending=1 ;;
      esac
    done
    if [ "$pending" -eq 0 ]; then
      echo "Deregistration confirmed on all target groups"
      return 0
    fi
    sleep 2
  done
  echo "Lease handoff: could not confirm deregistration" >&2
  return 1
}

# Writes one of the small state files, checked. A silent failure here (a full
# disk, a missing /data/mat) used to let the script deregister with no record
# to resume from, so this is checked *before* anything is deregistered.
write_state() {
  if ! printf '%s' "$2" > "$1.tmp" || ! mv -f "$1.tmp" "$1"; then
    echo "Lease handoff: could not persist $1" >&2
    rm -f "$1.tmp"
    return 1
  fi
  return 0
}

# Atomic, because the backend polls this directory: a plain redirect lets it
# read a partially written (or momentarily empty) file. rename(2) within one
# directory is all-or-nothing.
post_release() {
  local existing existing_at
  # Idempotent. The instruction used to be rewritten with a fresh timestamp on
  # every poll of the committed phase, which combined badly with the freshness
  # test below in two ways:
  #
  #   * a *late* acknowledgement — the backend releasing after the 60s wait but
  #     before the next re-post — was deleted by that re-post, and since the
  #     backend was no longer the holder it would never write another one, so
  #     the script waited for an ack that could not arrive, forever;
  #   * a valid ack from before the latest re-post was older than the new
  #     instruction and so read as stale.
  #
  # So an instruction naming this instance is left exactly as it is, and only a
  # genuinely new one clears the previous ack.
  if [ -f "$RELEASE" ]; then
    existing=$(json_field "$RELEASE" instance)
    existing_at=$(json_field "$RELEASE" at)
    existing_age=$(age_seconds "$existing_at" || echo "")
    # Left alone only while the backend will still honour it. The backend
    # ignores an instruction older than its own TTL, so a never-refreshed one
    # silently stops working — and the loop would then wait forever with this
    # instance deregistered and still the writer, which is the worst available
    # outcome. Refreshed well before that point rather than at it.
    if [ "$existing" = "$INSTANCE_ID" ] && [ -n "$existing_age" ] &&
       [ "$existing_age" -ge 0 ] &&
       [ "$existing_age" -lt "$RELEASE_REFRESH_SECONDS" ]; then
      return 0
    fi
  fi
  # The old acknowledgement is deliberately *not* deleted here any more. Since
  # `released` always compares an ack against the instruction's own timestamp,
  # a stale one is already rejected on its date — the deletion added nothing,
  # and it raced the check: if the backend wrote its ack and dropped its owner
  # sentinel between the `released` test above and this point, deleting the ack
  # destroyed the only evidence of a release that had actually happened. The
  # backend is no longer the holder at that point, so it would never write
  # another, and the loop re-posted forever with the instance deregistered and
  # still the writer. The backend removes its own ack when it next acquires the
  # lease, which is the right owner for that cleanup.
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
# Requires *positive* evidence. Absence proves nothing: a holder can
# legitimately have no owner sentinel — the write that creates it can fail on a
# full disk, and only the backend's next poll repairs it — so reading "no
# sentinel" as "released" let this script delete its records and return to
# phase 1 with the instance deregistered, still the writer, and nothing left to
# put it back or to ask again.
#
# Two things count, and nothing else:
#   * the backend's own acknowledgement file names this instance, or
#   * the owner sentinel names somebody else, i.e. a replacement has it.
# Requires *positive* evidence. Absence proves nothing: a holder can
# legitimately have no owner sentinel — the write that creates it can fail on a
# full disk, and only the backend's next poll repairs it — so reading "no
# sentinel" as "released" let this script delete its records and return to
# phase 1 with the instance deregistered, still the writer, and nothing left to
# put it back or to ask again.
#
# Two things count, and nothing else:
#   * an acknowledgement naming this instance that post-dates the release
#     instruction it is answering, or
#   * the owner sentinel naming somebody else, i.e. a replacement has it.
#
# $1 overrides the instruction timestamp to compare against, for the caller that
# has just withdrawn the instruction and so cannot read it from disk any more.
#
# The comparison is never skipped. An earlier version accepted an ack on its
# name alone when no instruction was on disk, on the grounds that the only
# caller in that state was the abandon path, where the conclusion is
# conservative. That stopped being true once the committed phase started calling
# this *before* posting — a leftover ack from an earlier tenure of this instance
# then passed as a fresh release, and the script reported "Handoff complete"
# while still the writer, having never posted a release at all.
released() {
  local ref acked acked_at current
  ref="${1:-$(json_field "$RELEASE" at)}"
  if [ -n "$ref" ] && [ -f "$RELEASED_ACK" ]; then
    acked=$(json_field "$RELEASED_ACK" instance)
    acked_at=$(json_field "$RELEASED_ACK" at)
    # Both timestamps are UTC `%Y-%m-%dT%H:%M:%SZ`, fixed width, so the string
    # compare is a time compare.
    if [ "$acked" = "$INSTANCE_ID" ] && [ -n "$acked_at" ] &&
       [ ! "$acked_at" \< "$ref" ]; then
      return 0
    fi
  fi
  # A missing or unreadable sentinel is *not* evidence; only one naming another
  # instance is.
  [ -f "$OWNER" ] || return 1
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
#
# Named per instance, because /data/mat is *shared* between instances: an
# unsuffixed file left behind by an instance that was terminated mid-handoff
# would be picked up by its replacement, which would then release the lease it
# had just taken while still registered.
COMMIT_FLAG=/data/mat/lease.handoff-committed-$INSTANCE_ID
# The groups this instance pulled itself out of. Persisted next to the flag,
# because they are what `reregister` needs and a resumed run has no memory of
# them — without this, re-registration after a restart silently did nothing.
COMMIT_GROUPS=/data/mat/lease.handoff-groups-$INSTANCE_ID
# A *separate* marker for "this attempt was abandoned and re-registration has
# not succeeded yet". It deliberately does not share COMMIT_FLAG: a leftover
# commit flag is resumed as committed, which skips the request-age check,
# deregisters again and posts a release — so an abandoned attempt recorded under
# the same name would hand the lease away with no replacement waiting and leave
# the deployment with no writer at all.
REPAIR_FLAG=/data/mat/lease.handoff-repair-$INSTANCE_ID
COMMITTED=0
# Set when phase 2 must re-establish deregistration before releasing anything.
# The flag is written *before* the deregistration it describes (so a crash
# during that loop is recoverable at all), which means a resumed run cannot
# know how far it got: some or all groups may still be registered. Releasing
# then would leave this instance registered and not the writer — the one state
# the header forbids. So a resumed run redoes the deregistration, which is
# idempotent, and re-confirms before it releases.
NEEDS_CONFIRM=0
REQUESTER=""
DEREGISTERED_GROUPS=""
LAST_STALE=""
REQUEST_AT=""
# The timestamp of a release instruction this run withdrew, so `released` can
# still judge an acknowledgement against it.
WITHDRAWN_AT=""
FAILURES=0
# Target groups this instance is out of, with no durable record of it. Only set
# when the repair marker could not be written; retried on every poll.
PENDING_REREGISTER=""
if [ -f "$COMMIT_FLAG" ]; then
  COMMITTED=1
  NEEDS_CONFIRM=1
  REQUESTER=$(cat "$COMMIT_FLAG" 2>/dev/null || echo "")
  DEREGISTERED_GROUPS=$(cat "$COMMIT_GROUPS" 2>/dev/null || echo "")
  echo "Lease handoff: resuming a committed handoff for ${REQUESTER:-the replacement}; will re-confirm deregistration first"
  if [ -z "$DEREGISTERED_GROUPS" ]; then
    # Nothing to re-confirm against, so nothing can be verified. Phase 1 is the
    # safe place to be: this instance keeps the lease.
    echo "Lease handoff: the resumed handoff has no recorded target groups; restarting from phase 1" >&2
    rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
    COMMITTED=0
    NEEDS_CONFIRM=0
    REQUESTER=""
  fi
fi

while true; do
  sleep {{POLL_SECONDS}}

  if [ "$COMMITTED" -eq 0 ]; then
    # ---- Phase 1: nothing has changed yet, so any problem just aborts. ----

    # An in-memory repair takes precedence over everything: it exists only when
    # the on-disk marker could not be written, so nothing else can pick it up.
    # Retried every poll, and the marker write is retried with it so a disk that
    # frees up hands the job back to the durable path.
    if [ -n "$PENDING_REREGISTER" ]; then
      if reregister "$PENDING_REREGISTER"; then
        echo "Lease handoff: re-registration completed after an unrecorded abandoned attempt"
        PENDING_REREGISTER=""
        DEREGISTERED_GROUPS=""
        rm -f "$REPAIR_FLAG" "$COMMIT_GROUPS"
      else
        if write_state "$REPAIR_FLAG" "$PENDING_REREGISTER"; then
          echo "Lease handoff: recorded the outstanding repair on disk" >&2
          PENDING_REREGISTER=""
        fi
        echo "Lease handoff: instance $INSTANCE_ID is still deregistered and still holds the write lease; retrying" >&2
        continue
      fi
    fi

    # Next, repair from disk: an abandoned attempt whose re-registration failed left a
    # marker deliberately, because this instance is out of some target groups
    # and nothing else knows it. Retried here until it succeeds, which is what
    # makes keeping that record worth anything. Keyed off REPAIR_FLAG, never
    # COMMIT_FLAG, so a repair is not mistaken for a handoff to resume.
    if [ -f "$REPAIR_FLAG" ]; then
      PENDING_GROUPS=$(cat "$REPAIR_FLAG" 2>/dev/null || echo "")
      if [ -z "$PENDING_GROUPS" ]; then
        # Nothing actionable recorded; the marker would otherwise block every
        # future handoff from this instance.
        echo "Lease handoff: repair marker has no target groups; discarding it" >&2
        rm -f "$REPAIR_FLAG"
      elif reregister "$PENDING_GROUPS"; then
        rm -f "$REPAIR_FLAG" "$COMMIT_GROUPS"
        DEREGISTERED_GROUPS=""
        echo "Lease handoff: re-registration of an abandoned attempt completed"
      else
        echo "Lease handoff: still re-registering after an abandoned attempt; keeping the lease" >&2
        continue
      fi
    fi

    # Only the holder has anything to hand over. The owner file is advisory, but
    # it is exactly the right guard here: without it a non-holding instance
    # would pull itself out of the load balancer for no reason.
    #
    # One `if` rather than a ladder of `|| continue`, so that "nothing to hand
    # over" has a single exit — and that exit clears FAILURES. The counter
    # means *consecutive failures of one handoff episode*; it was previously
    # cleared only after a fully successful phase 1, so an instance that had
    # three bad attempts once went on sleeping 60s after every later failure for
    # the rest of its life, however long ago and however many successes since.
    # Clearing it any earlier in the loop would reset it between the attempt and
    # its retry, and the backoff would never fire at all.
    OWNER_ID=""
    [ -f "$OWNER" ] && OWNER_ID=$(json_field "$OWNER" owner)
    CANDIDATE=""
    [ -f "$REQUEST" ] && CANDIDATE=$(json_field "$REQUEST" requester)
    if [ "$OWNER_ID" != "$INSTANCE_ID" ] || [ -z "$OWNER_ID" ] ||
       [ -z "$CANDIDATE" ] || [ "$CANDIDATE" = "$INSTANCE_ID" ]; then
      FAILURES=0
      continue
    fi
    REQUESTER="$CANDIDATE"

    # A stale request means the requester is long gone. Handing over to nobody
    # would deregister this instance and leave the deployment with no writer.
    # Bounded on both sides: a future-dated request (a skewed clock, or a bad
    # file) has a negative age, which a `-gt TTL` test alone would accept.
    REQUEST_AT=$(json_field "$REQUEST" at)
    REQUEST_AGE=$(age_seconds "$REQUEST_AT" || echo "")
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
    # the flag, so the flag is never present without them — and both writes are
    # checked, so a full disk aborts here rather than deregistering blind.
    if ! write_state "$COMMIT_GROUPS" "$TARGET_GROUPS" ||
       ! write_state "$COMMIT_FLAG" "$REQUESTER"; then
      rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
      echo "Lease handoff: could not record the handoff; keeping the lease and retrying" >&2
      continue
    fi
    DEREGISTERED_GROUPS="$TARGET_GROUPS"

    if ! ensure_deregistered "$TARGET_GROUPS"; then
      # Abandoning: put back whatever came out. The record is kept if that
      # fails, so a later poll (or a restart) still knows this instance is out
      # of some groups; it is only deleted once the instance is demonstrably
      # back in the load balancer.
      if reregister "$TARGET_GROUPS"; then
        rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS" "$REPAIR_FLAG"
        DEREGISTERED_GROUPS=""
      else
        # Recorded as a repair, not as a commit, so a restart does not resume
        # this as a handoff in progress. The marker is what phase 1 reads, so if
        # it cannot be written the record is lost entirely — a restart would
        # leave this instance deregistered and still the writer with nothing to
        # repair it. So the re-registration is retried here and now instead of
        # being deferred to a marker that does not exist.
        if write_state "$REPAIR_FLAG" "$TARGET_GROUPS"; then
          rm -f "$COMMIT_FLAG"
          echo "Lease handoff: re-registration failed; recorded for retry" >&2
        else
          # The marker could not be written, so there is nothing on disk to
          # resume from. Rather than give up — which would leave the instance
          # out of its target groups and still the writer, with nothing to
          # repair it — the re-registration is retried *in memory* for as long
          # as this process lives, and the marker write is retried with it in
          # case the disk frees up.
          echo "Lease handoff: could not record the repair; will keep retrying re-registration" >&2
          PENDING_REREGISTER="$TARGET_GROUPS"
          rm -f "$COMMIT_FLAG"
        fi
      fi
      # Backed off on repeated failure, so a target group that never reports
      # draining cannot flap this instance in and out of the load balancer once
      # per poll for the whole life of the request.
      #
      # Not while a re-registration is outstanding, though: that retry runs at
      # the top of the loop, and sleeping here would keep the instance out of
      # the load balancer for the whole backoff while the thing that puts it
      # back waits on this sleep.
      FAILURES=$((FAILURES + 1))
      if [ "$FAILURES" -gt 3 ] && [ -z "$PENDING_REREGISTER" ] &&
         [ ! -f "$REPAIR_FLAG" ]; then
        echo "Lease handoff: $FAILURES consecutive failures; backing off 60s" >&2
        sleep 60
      fi
      echo "Lease handoff: keeping the lease and retrying" >&2
      continue
    fi
    FAILURES=0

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
  # A resumed run re-establishes the deregistration first. The flag says a
  # handoff was started, not that it got as far as leaving the load balancer, so
  # releasing on its word alone could strand this instance registered and not
  # the writer.
  if [ "$NEEDS_CONFIRM" -eq 1 ]; then
    # `released` rather than a bare string compare: an empty, unreadable or
    # mid-write owner file makes `json_field` return "", and treating that as
    # "no longer the owner" would clear the state while this instance is
    # deregistered and still the writer — with the request then aged out, there
    # would be nothing left to recover from. A missing file is a release; an
    # unreadable one is not.
    if released; then
      # Already released (or never the owner): there is nothing to hand over,
      # and posting a release would be a no-op at best. The instance stays out
      # of service, as a completed handoff leaves it.
      echo "Lease handoff: resumed handoff but this instance no longer holds the lease; nothing to release"
      # Deregistration is confirmed *before* the records are dropped. The commit
      # flag is written before `ensure_deregistered` runs, so a crash
      # mid-deregistration can leave some target groups still registered — and
      # if the owner changed in that window (the lease expired and the requester
      # took it), this branch used to delete the only record of which groups
      # were involved. The instance would then be registered and not the writer,
      # the one state the header forbids, with nothing left to repair it.
      if ! ensure_deregistered "$DEREGISTERED_GROUPS"; then
        echo "Lease handoff: could not confirm deregistration while standing down; keeping the records and retrying" >&2
        continue
      fi
      # Both records dropped, and deliberately no repair queued: not being the
      # writer while deregistered *is* the completed-handoff end state, and the
      # ASG terminates this instance shortly. Re-registering here would produce
      # the registered-and-not-writer state the header forbids.
      rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
      COMMITTED=0
      NEEDS_CONFIRM=0
      continue
    fi
    # The request is revalidated before anything is released. The commit flag is
    # written *before* `ensure_deregistered` runs, so a crash in that window
    # resumes as committed — and releasing then on the strength of the flag
    # alone would hand the lease away for a request that may since have been
    # withdrawn or aged out, leaving the deployment with no writer. That is the
    # outcome the TTL check exists to prevent, and phase 2 used to skip it.
    RESUME_REQUESTER=$(json_field "$REQUEST" requester)
    RESUME_AT=$(json_field "$REQUEST" at)
    RESUME_AGE=$(age_seconds "$RESUME_AT" || echo "")
    if [ "$RESUME_REQUESTER" != "$REQUESTER" ] ||
       [ -z "$RESUME_AGE" ] ||
       [ "$RESUME_AGE" -gt "$REQUEST_TTL_SECONDS" ] ||
       [ "$RESUME_AGE" -lt 0 ]; then
      # Nobody is waiting any more. The handoff is abandoned and the instance
      # put back into the load balancer, which is the pre-attempt state: it
      # still holds the lease, so it is a working writer again. Recorded as a
      # repair if that fails, exactly like the phase-1 abort path.
      echo "Lease handoff: the request this resumed handoff was for is gone or stale (requester='${RESUME_REQUESTER:-none}', age='${RESUME_AGE:-unparseable}'s); abandoning it" >&2
      # The release instruction is withdrawn *before* anything is re-registered,
      # and the outcome is checked. An earlier run may have posted it and then
      # crashed, in which case the backend can still act on it — and releasing
      # after this instance is back in the load balancer produces the
      # registered-and-not-writer state the header forbids. If it cannot be
      # withdrawn, or the backend has already acted on it, this instance stays
      # out of service: that is the safe side.
      # Kept before the withdrawal, because `released` compares an
      # acknowledgement against it and cannot read it from disk once the file is
      # gone. Without it this path would have to accept an ack on its name
      # alone, which is what let a stale one through.
      WITHDRAWN_AT=$(json_field "$RELEASE" at)
      # Scoped by instance: `/data/mat` is shared, so the file on disk may be a
      # *newer* instruction for a different instance — deleting that would
      # silently cancel its handoff. The same reasoning already applies to
      # `lease.released` and `lease.request`.
      if [ "$(json_field "$RELEASE" instance)" = "$INSTANCE_ID" ]; then
        rm -f "$RELEASE" 2>/dev/null
      fi
      if [ "$(json_field "$RELEASE" instance)" = "$INSTANCE_ID" ]; then
        echo "Lease handoff: could not withdraw the release instruction; staying out of the load balancer" >&2
        continue
      fi
      # Settled before the verdict is trusted. Deleting the instruction does not
      # unread it: the backend may already have it in hand and be partway
      # through releasing, in which case `released` is still false and
      # re-registering now would produce the registered-and-not-writer state
      # the header forbids. Waiting out a backend poll cycle plus a margin, and
      # re-checking, closes all but the case where the backend read the file
      # and then stalled for longer than that — and a stalled backend is not one
      # to put back into the load balancer either.
      echo "Lease handoff: waiting ${RELEASE_SETTLE_SECONDS}s to see whether the backend acts on the withdrawn instruction" >&2
      sleep "$RELEASE_SETTLE_SECONDS"
      if released "$WITHDRAWN_AT"; then
        echo "Lease handoff: the backend released despite the withdrawal; this instance stays out of service" >&2
        rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS"
        COMMITTED=0
        NEEDS_CONFIRM=0
        REQUESTER=""
        continue
      fi
      if reregister "$DEREGISTERED_GROUPS"; then
        rm -f "$COMMIT_FLAG" "$COMMIT_GROUPS" "$REPAIR_FLAG"
        DEREGISTERED_GROUPS=""
      elif write_state "$REPAIR_FLAG" "$DEREGISTERED_GROUPS"; then
        rm -f "$COMMIT_FLAG"
      else
        PENDING_REREGISTER="$DEREGISTERED_GROUPS"
        rm -f "$COMMIT_FLAG"
      fi
      COMMITTED=0
      NEEDS_CONFIRM=0
      REQUESTER=""
      continue
    fi

    # Carried forward, because the acknowledgement below compares it: left
    # empty on a resumed run, the comparison could never match and the
    # satisfied request file was never deleted, so it sat on the shared volume
    # until it aged out.
    REQUEST_AT="$RESUME_AT"

    if ! ensure_deregistered "$DEREGISTERED_GROUPS"; then
      echo "Lease handoff: cannot confirm deregistration on resume; not releasing yet" >&2
      continue
    fi
    echo "Waiting {{DRAIN_SECONDS}}s for in-flight requests"
    sleep {{DRAIN_SECONDS}}
    NEEDS_CONFIRM=0
  fi
  #
  # Written as a file rather than sent as a signal: the container's PID 1 is
  # `/bin/sh -c "... & node backend/index.js & ... & wait -n"`, so
  # `docker kill -s HUP` goes to the shell and node never receives it. That was
  # verified on a deployed instance — the lease stayed held and the handler
  # never ran, which left the instance out of the load balancer but still the
  # writer: the one ordering worse than not handing over at all. The backend
  # already polls this directory, so it picks the file up within one poll.
  # Checked *before* `post_release`, which is what keeps a late acknowledgement
  # safe. A refresh rewrites the instruction's timestamp, and `released`
  # requires an ack that post-dates the instruction — so an ack that arrived
  # after the previous wait timed out has to be seen before any rewrite. Because
  # this runs first, reaching `post_release` at all means no current ack exists,
  # which is also why it is then safe for it to clear ours.
  if released; then
    echo "Lease handoff: the backend has released the write lease"
  else
    echo "Instructing the backend to release the write lease for ${REQUESTER:-the replacement}"
    if ! post_release; then
      echo "Lease handoff: will retry posting the release instruction" >&2
      continue
    fi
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
  # this unit cannot replay a handoff — and cannot lose one either. Both the
  # requester *and* the timestamp are compared: a different requester may have
  # written a new request during the drain and release wait, and so may the same
  # one after a restart of its own. Deleting either would lose a live bid.
  if [ "$(json_field "$REQUEST" requester)" = "$REQUESTER" ] &&
     [ "$(json_field "$REQUEST" at)" = "$REQUEST_AT" ]; then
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
  NEEDS_CONFIRM=0
  REQUESTER=""
  REQUEST_AT=""
  DEREGISTERED_GROUPS=""
done
