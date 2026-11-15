#!/bin/sh

#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#

node ./api/index.js &
node ./mcp/index.js &

wait

exit $?
