/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { extractToolsFromProcedures } from 'trpc-to-mcp';
import { mcpRouter } from ':mat/backend';

/**
 * The expected set of MCP tools exposed to the AI agent.
 * This list is the canonical reference — if a tool is added or removed from
 * mcpRouter, this test must be updated deliberately.
 */
const EXPECTED_TOOLS = [
  'docker_images_list',
  'engines_list',
  'migration_draft_waves',
  'migration_get',
  'migration_list',
  'migrations_get',
  'migrations_get_engines',
  'migrations_list',
  'notes_create',
  'notes_list',
  'system_version',
  'task_definitions_get',
  'task_definitions_list',
  'tasks_get',
  'tasks_list',
  'workflows_export',
  'workflows_get',
  'workflows_list',
  'workflows_list_versions',
].sort();

describe('MCP Router Allowlist', () => {
  const tools = extractToolsFromProcedures(mcpRouter);
  const toolNames = tools.map((t) => t.name).sort();

  it('exposes exactly the expected MCP tools', () => {
    expect(toolNames).toEqual(EXPECTED_TOOLS);
  });

  it('does not expose kiroCredentials procedures', () => {
    expect(toolNames).not.toContain('updateKiroApiKey');
    expect(toolNames).not.toContain('getKiroApiKeyStatus');
  });

  it('does not expose user procedures', () => {
    expect(toolNames).not.toContain('getCurrentUser');
    expect(toolNames).not.toContain('users_getCurrentUser');
  });

  it('does not expose engine lifecycle mutations', () => {
    expect(toolNames).not.toContain('registerEngine');
    expect(toolNames).not.toContain('deleteEngine');
    expect(toolNames).not.toContain('startEngine');
    expect(toolNames).not.toContain('stopEngine');
    expect(toolNames).not.toContain('engines_register');
    expect(toolNames).not.toContain('engines_delete');
    expect(toolNames).not.toContain('engines_start');
    expect(toolNames).not.toContain('engines_stop');
  });

  it('does not expose destructive migration mutations', () => {
    expect(toolNames).not.toContain('startWave');
    expect(toolNames).not.toContain('deleteMigration');
    expect(toolNames).not.toContain('planWaves');
    expect(toolNames).not.toContain('migration_start_wave');
    expect(toolNames).not.toContain('migration_delete');
    expect(toolNames).not.toContain('migration_plan_waves');
    expect(toolNames).not.toContain('migrations_start');
    expect(toolNames).not.toContain('migrations_invoke');
  });

  it('does not expose workflow write mutations', () => {
    expect(toolNames).not.toContain('workflows_create');
    expect(toolNames).not.toContain('workflows_update');
    expect(toolNames).not.toContain('workflows_delete');
    expect(toolNames).not.toContain('workflows_clone');
  });

  it('does not expose any tool name containing sensitive keywords', () => {
    const sensitivePatterns = [
      /credential/i,
      /kiroApiKey/i,
      /echo/i,
      /healthcheck/i,
      /subscription/i,
      /dashboard/i,
    ];
    for (const name of toolNames) {
      for (const pattern of sensitivePatterns) {
        expect(name).not.toMatch(pattern);
      }
    }
  });
});
