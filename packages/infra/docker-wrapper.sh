#!/bin/bash
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#

# Docker wrapper script for CDK DockerImageAsset builds.
# Automatically injects --build-context workspace=<workspace-root> when
# the command is 'build', so that Dockerfiles can use COPY --from=workspace.
# Not needed when https://github.com/aws/aws-cdk/issues/31598 is addressed.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

if [[ "$1" == "build" ]]; then
  exec docker "$@" --build-context "workspace=$WORKSPACE_ROOT"
else
  exec docker "$@"
fi
