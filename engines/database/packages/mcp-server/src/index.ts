#!/usr/bin/env node
/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
// Entry point for the database engine MCP server.
// Uses HTTP transport for containerized deployment.
import './mcp-server/http.js';
