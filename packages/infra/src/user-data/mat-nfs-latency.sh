#!/usr/bin/env bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#

# Publish the NFS client's view of /data latency to CloudWatch, once a minute.
#
# Source is /proc/self/mountstats rather than nfsiostat: nfsiostat only breaks
# out READ and WRITE, while most of this host's NFS traffic is LOCK, LOCKU and
# GETATTR (SQLite locking). mountstats has cumulative counters for every
# operation; two snapshots a minute apart give that minute's averages.
#
# Metrics land in namespace MAT/Host with an InstanceId dimension.

set -u

MOUNT=/data
REGION={{REGION}}
INTERVAL_SECONDS={{INTERVAL_SECONDS}}
NAMESPACE=MAT/Host

# Operations that get their own metric.
PER_OP_METRICS="READ WRITE LOCK GETATTR"

WORK_DIR=$(mktemp -d /tmp/mat-nfs-latency.XXXXXX)
trap 'rm -rf "$WORK_DIR"' EXIT

instance_id() {
  local token
  token=$(curl -sf -X PUT "http://169.254.169.254/latest/api/token" \
    -H "X-aws-ec2-metadata-token-ttl-seconds: 300" 2>/dev/null) || true
  if [ -n "$token" ]; then
    curl -sf -H "X-aws-ec2-metadata-token: $token" \
      http://169.254.169.254/latest/meta-data/instance-id 2>/dev/null && return
  fi
  hostname
}
INSTANCE_ID=$(instance_id)

# One line per NFS operation for the mount: OP ops timeouts rtt_ms execute_ms.
# mountstats per-op fields: ops trans timeouts bytes_sent bytes_recv queue_ms
# rtt_ms execute_ms [errors]. execute includes the client-side queue.
snapshot() {
  awk -v mount="$MOUNT" '
    /^device / { inside = (index($0, " mounted on " mount " ") > 0) }
    inside && /^[[:space:]]+[A-Z_]+:[[:space:]]/ {
      op = $1
      sub(":", "", op)
      print op, $2, $4, $8, $9
    }
  ' /proc/self/mountstats
}

# Kernel pressure stall information: share of the last minute all tasks spent
# stuck on IO.
io_pressure_full_avg60() {
  awk '/^full/ { for (i = 1; i <= NF; i++) if ($i ~ /^avg60=/) { sub("avg60=", "", $i); print $i } }' \
    /proc/pressure/io 2>/dev/null
}

# Two snapshots to the JSON `put-metric-data` wants, plus a one-line summary
# for the journal. Counters that went backwards (a remount) are skipped.
metric_json() {
  local before=$1 after=$2 pressure=$3 summary=$4
  awk -v interval="$INTERVAL_SECONDS" -v instance="$INSTANCE_ID" \
      -v per_op="$PER_OP_METRICS" -v pressure="$pressure" -v summary="$summary" '
    function metric(name, value, unit) {
      if (count++ > 0) printf(",")
      printf("{\"MetricName\":\"%s\",\"Value\":%s,\"Unit\":\"%s\",", name, value, unit)
      printf("\"Dimensions\":[{\"Name\":\"InstanceId\",\"Value\":\"%s\"}]}", instance)
    }
    function title(op) { return toupper(substr(op, 1, 1)) tolower(substr(op, 2)) }
    NR == FNR { ops[$1] = $2; timeouts[$1] = $3; rtt[$1] = $4; exe[$1] = $5; next }
    {
      d_ops = $2 - ops[$1]; d_timeouts = $3 - timeouts[$1]
      d_rtt = $4 - rtt[$1]; d_exe = $5 - exe[$1]
      if (d_ops < 0 || d_rtt < 0 || d_exe < 0) next
      total_ops += d_ops; total_timeouts += d_timeouts
      total_rtt += d_rtt; total_exe += d_exe
      op_ops[$1] = d_ops; op_rtt[$1] = d_rtt
    }
    END {
      printf("[")
      metric("NfsOpsPerSecond", total_ops / interval, "Count/Second")
      metric("NfsTimeouts", total_timeouts, "Count")
      if (total_ops > 0) {
        metric("NfsAvgRttMs", total_rtt / total_ops, "Milliseconds")
        metric("NfsAvgExecuteMs", total_exe / total_ops, "Milliseconds")
      }
      n = split(per_op, wanted, " ")
      for (i = 1; i <= n; i++) {
        op = wanted[i]
        if (op_ops[op] > 0) metric("Nfs" title(op) "AvgRttMs", op_rtt[op] / op_ops[op], "Milliseconds")
      }
      if (pressure != "") metric("IoPressureFullAvg60", pressure, "Percent")
      printf("]\n")
      if (total_ops > 0) {
        printf("published: %.0f ops/s, avg rtt %.2f ms, avg execute %.2f ms\n",
               total_ops / interval, total_rtt / total_ops, total_exe / total_ops) > summary
      } else {
        print "published: no NFS operations this interval" > summary
      }
    }
  ' "$before" "$after"
}

echo "Publishing NFS latency for $MOUNT every ${INTERVAL_SECONDS}s as $INSTANCE_ID"

while true; do
  snapshot > "$WORK_DIR/before"
  sleep "$INTERVAL_SECONDS"
  snapshot > "$WORK_DIR/after"

  if [ ! -s "$WORK_DIR/after" ]; then
    echo "No NFS statistics for $MOUNT; is it mounted?"
    continue
  fi

  metric_json "$WORK_DIR/before" "$WORK_DIR/after" "$(io_pressure_full_avg60)" \
    "$WORK_DIR/summary" > "$WORK_DIR/metrics.json"

  if aws cloudwatch put-metric-data --region "$REGION" --namespace "$NAMESPACE" \
      --metric-data "file://$WORK_DIR/metrics.json" 2> "$WORK_DIR/error"; then
    cat "$WORK_DIR/summary"
  else
    echo "put-metric-data failed: $(head -c 300 "$WORK_DIR/error")"
  fi
done
