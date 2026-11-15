/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import {
  Tree,
  readJson,
  readProjectConfiguration,
  ProjectConfiguration,
} from '@nx/devkit';
import { tsEngineGenerator } from './generator';

const ENGINE = 'analytics';
const ENGINE_ROOT = `packages/engine-${ENGINE}`;

/** Run the generator once per describe block to keep tests fast. */
const generate = async (workspaceName = '@test/source') => {
  const tree = createTreeWithEmptyWorkspace({ layout: 'apps-libs' });
  tree.write(
    'package.json',
    JSON.stringify({
      name: workspaceName,
      version: '0.0.0',
      type: 'module',
    }),
  );
  await tsEngineGenerator(tree, { name: ENGINE });
  return tree;
};

describe('ts#engine generator', () => {
  describe('with scoped workspace (@test/source)', () => {
    let tree: Tree;

    beforeAll(async () => {
      tree = await generate('@test/source');
    });

    describe('sub-package files', () => {
      it.each([
        `${ENGINE_ROOT}/README.md`,
        `${ENGINE_ROOT}/api/src/server.ts`,
        `${ENGINE_ROOT}/api/src/router.ts`,
        `${ENGINE_ROOT}/api/src/index.ts`,
        `${ENGINE_ROOT}/api/src/procedures/compute.ts`,
        `${ENGINE_ROOT}/api/src/procedures/compute.test.ts`,
        `${ENGINE_ROOT}/api/src/procedures/discover.ts`,
        `${ENGINE_ROOT}/api/src/procedures/discover.test.ts`,
        `${ENGINE_ROOT}/api/src/procedures/process.ts`,
        `${ENGINE_ROOT}/api/src/procedures/process.test.ts`,
        `${ENGINE_ROOT}/api/src/procedures/review.ts`,
        `${ENGINE_ROOT}/api/src/procedures/review.test.ts`,
        `${ENGINE_ROOT}/api/src/utils/tasks-dir.ts`,
        `${ENGINE_ROOT}/api/src/utils/tasks-dir.test.ts`,
        `${ENGINE_ROOT}/api/src/routes/mat.ts`,
        `${ENGINE_ROOT}/api/src/workflows/sample-v1.0.0.bpmn`,
        `${ENGINE_ROOT}/api/src/workflows/sample-v1.0.0.json`,
        `${ENGINE_ROOT}/api/src/workflows/migration-sample-v1.0.0.assessment.bpmn`,
        `${ENGINE_ROOT}/api/src/workflows/migration-sample-v1.0.0.execution.bpmn`,
        `${ENGINE_ROOT}/api/src/workflows/migration-sample-v1.0.0.json`,
        `${ENGINE_ROOT}/api/rolldown.config.ts`,
        `${ENGINE_ROOT}/mcp-server/src/mcp-server/server.ts`,
        `${ENGINE_ROOT}/mcp-server/src/mcp-server/http.ts`,
        `${ENGINE_ROOT}/mcp-server/src/mcp-server/tools/compute.ts`,
        `${ENGINE_ROOT}/mcp-server/rolldown.config.ts`,
        `${ENGINE_ROOT}/pilet/src/main.tsx`,
        `${ENGINE_ROOT}/pilet/src/compute.tsx`,
        `${ENGINE_ROOT}/pilet/src/discover.tsx`,
        `${ENGINE_ROOT}/pilet/src/process.tsx`,
        `${ENGINE_ROOT}/pilet/src/review.tsx`,
        `${ENGINE_ROOT}/engine/Dockerfile`,
        `${ENGINE_ROOT}/engine/start.sh`,
      ])('creates %s', (path) => {
        expect(tree.exists(path)).toBe(true);
      });

      it.each([
        // SDK-vended files we explicitly drop
        `${ENGINE_ROOT}/api/src/handler.ts`,
        `${ENGINE_ROOT}/api/src/local-server.ts`,
        `${ENGINE_ROOT}/api/src/procedures/echo.ts`,
        `${ENGINE_ROOT}/mcp-server/src/mcp-server/tools/divide.ts`,
        `${ENGINE_ROOT}/pilet/src/index.ts`,
        // Schema dir is fully consolidated into procedures/
        `${ENGINE_ROOT}/api/src/schema/index.ts`,
        `${ENGINE_ROOT}/api/src/schema/echo.ts`,
        `${ENGINE_ROOT}/api/src/schema/z-async-iterable.ts`,
      ])('does not create %s', (path) => {
        expect(tree.exists(path)).toBe(false);
      });
    });

    describe('GritQL rewrites', () => {
      it('rolldown bundles server.ts (not handler.ts)', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/api/rolldown.config.ts`,
          'utf-8',
        )!;
        expect(content).toContain("input: 'src/server.ts'");
        expect(content).not.toContain("'src/handler.ts'");
      });

      it('mcp server.ts wires the compute tool with the engine-specific name', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/mcp-server/src/mcp-server/server.ts`,
          'utf-8',
        )!;
        expect(content).toContain('registerComputeTool');
        expect(content).not.toContain('registerDivideTool');
        expect(content).toContain("from './tools/compute.js'");
        expect(content).not.toContain("from './tools/divide.js'");
        expect(content).toContain(`name: 'engine-${ENGINE}-mcp'`);
      });

      it('mcp http.ts listens on MCP_PORT defaulting to 3001', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/mcp-server/src/mcp-server/http.ts`,
          'utf-8',
        )!;
        expect(content).toContain("process.env.MCP_PORT || '3001'");
        expect(content).not.toMatch(/process\.env\.PORT\s*\|\|/);
      });

      it('api src/index.ts re-exports from procedures (not schema)', () => {
        const content = tree.read(`${ENGINE_ROOT}/api/src/index.ts`, 'utf-8')!;
        expect(content).toContain("export * from './procedures/compute.js'");
        expect(content).toContain("export * from './procedures/discover.js'");
        expect(content).toContain("export * from './procedures/process.js'");
        expect(content).toContain("export * from './procedures/review.js'");
        expect(content).not.toContain("from './schema/");
      });
    });

    describe('resource registry contract', () => {
      it('metadata advertises dimensions and a default dashboard', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/api/src/routes/mat.ts`,
          'utf-8',
        )!;
        expect(content).toContain('dimensions:');
        expect(content).toContain('defaultDashboard:');
        expect(content).toContain("GroupBy: 'status'");
      });

      it('metadata advertises a migration-scoped dashboard', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/api/src/routes/mat.ts`,
          'utf-8',
        )!;
        expect(content).toContain('migrationDashboard:');
        expect(content).toContain("GroupBy: ['wave_id', 'status']");
      });

      it('discovered entities follow the inventory shape the registry ingests', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/api/src/procedures/discover.ts`,
          'utf-8',
        )!;
        expect(content).toContain('resource_id:');
        expect(content).toContain('resource_type:');
        expect(content).toContain('status:');
      });
    });

    describe('project configurations', () => {
      const apiName = '@test/engine-analytics-api';
      const mcpName = '@test/engine-analytics-mcp-server';
      const piletName = '@test/engine-analytics-pilet';
      const engineName = '@test/engine-analytics';

      let api: ProjectConfiguration;
      let mcp: ProjectConfiguration;
      let pilet: ProjectConfiguration;
      let engine: ProjectConfiguration;

      beforeAll(() => {
        api = readProjectConfiguration(tree, apiName);
        mcp = readProjectConfiguration(tree, mcpName);
        pilet = readProjectConfiguration(tree, piletName);
        engine = readProjectConfiguration(tree, engineName);
      });

      it('api has serve target running tsx --watch on server.ts', () => {
        expect(api.targets?.serve?.options?.commands).toEqual([
          'tsx --watch src/server.ts',
        ]);
        expect(api.targets?.serve?.continuous).toBe(true);
        expect(api.targets?.['serve-local']).toBeUndefined();
      });

      it('mcp build depends on lint+compile+test+bundle', () => {
        expect(mcp.targets?.build?.dependsOn).toEqual([
          'lint',
          'compile',
          'test',
          'bundle',
        ]);
      });

      it('mcp bundle target outputs to dist/<projectRoot>/bundle', () => {
        expect(mcp.targets?.bundle?.outputs).toEqual([
          '{workspaceRoot}/dist/{projectRoot}/bundle',
        ]);
        expect(mcp.targets?.bundle?.options?.command).toBe(
          'rolldown -c rolldown.config.ts',
        );
        expect(mcp.targets?.bundle?.dependsOn).toEqual(['compile']);
      });

      it('pilet has its own build/bundle/serve/compile/test targets', () => {
        expect(pilet.targets?.build?.dependsOn).toEqual([
          'lint',
          'compile',
          'test',
          'bundle',
        ]);
        expect(pilet.targets?.bundle?.options?.commands?.[0]).toContain(
          'pilet build',
        );
        expect(pilet.targets?.serve?.options?.commands?.[0]).toContain(
          'pilet debug',
        );
        expect(pilet.targets?.serve?.options?.env).toEqual({
          VITE_MODE: 'development',
        });
      });

      it('engine docker target uses the mat-engines-<name> tag', () => {
        const dockerCmd = engine.targets?.docker?.options
          ?.commands?.[0] as string;
        expect(dockerCmd).toContain(
          `docker build -t mat-engines-${ENGINE}:latest`,
        );
      });

      it('engine docker target depends on api, mcp, and pilet builds', () => {
        expect(engine.targets?.docker?.dependsOn).toEqual([
          `${apiName}:build`,
          `${mcpName}:build`,
          `${piletName}:build`,
        ]);
      });

      it('engine build dependsOn docker', () => {
        expect(engine.targets?.build?.dependsOn).toEqual(['docker']);
      });
    });

    describe('MAT spec routes', () => {
      let routes: string;

      beforeAll(() => {
        routes = tree.read(`${ENGINE_ROOT}/api/src/routes/mat.ts`, 'utf-8')!;
      });

      it.each([
        ['compute', 'sync'],
        ['discover', 'user'],
        ['processTask', 'async'],
        ['review', 'user'],
      ])('publishes %s as a %s task', (taskName, taskType) => {
        // Each task entry has its name and type literal in the tasks list
        const block = routes.match(
          new RegExp(`name:\\s*'${taskName}'[\\s\\S]*?type:\\s*'${taskType}'`),
        );
        expect(block).not.toBeNull();
      });

      it('all four tasks publish input + output schemas', () => {
        // The publish list calls z.toJSONSchema for input and output schemas.
        // Sanity-check we have four input schemas and four output schemas.
        const inputCount = (routes.match(/inputSchema:/g) ?? []).length;
        const outputCount = (routes.match(/outputSchema:/g) ?? []).length;
        expect(inputCount).toBeGreaterThanOrEqual(4);
        expect(outputCount).toBeGreaterThanOrEqual(4);
      });

      it('imports schemas from procedures (not schema/)', () => {
        expect(routes).toContain("from '../procedures/compute.js'");
        expect(routes).toContain("from '../procedures/discover.js'");
        expect(routes).toContain("from '../procedures/process.js'");
        expect(routes).toContain("from '../procedures/review.js'");
        expect(routes).not.toContain("from '../schema/");
      });
    });

    describe('shared tasks-dir util', () => {
      it.each(['compute', 'discover', 'process', 'review'])(
        '%s procedure imports ensureTasksDir + getTaskFilePath from utils/tasks-dir',
        (proc) => {
          const content = tree.read(
            `${ENGINE_ROOT}/api/src/procedures/${proc}.ts`,
            'utf-8',
          )!;
          expect(content).toContain(
            "import { ensureTasksDir, getTaskFilePath } from '../utils/tasks-dir.js'",
          );
          // No procedure should redefine the tasks dir locally any more.
          expect(content).not.toMatch(/^const TASKS_DIR =/m);
          expect(content).not.toMatch(/^const DATA_DIR =/m);
        },
      );

      it('tasks-dir util honours MAT_TASKS_DIR override', () => {
        const content = tree.read(
          `${ENGINE_ROOT}/api/src/utils/tasks-dir.ts`,
          'utf-8',
        )!;
        expect(content).toContain('process.env.MAT_TASKS_DIR');
        expect(content).toContain(`/tmp/mat-${ENGINE}/tasks`);
      });
    });

    describe('migration workflow descriptor', () => {
      it('declares type migration-workflow with assessment + execution schemas', () => {
        const desc = readJson(
          tree,
          `${ENGINE_ROOT}/api/src/workflows/migration-sample-v1.0.0.json`,
        );
        expect(desc.workflow.type).toBe('migration-workflow');
        expect(desc.workflow.assessment.outputSchema).toBeDefined();
        expect(desc.workflow.execution.inputSchema).toBeDefined();
      });
    });

    describe('engine root README', () => {
      let readme: string;

      beforeAll(() => {
        readme = tree.read(`${ENGINE_ROOT}/README.md`, 'utf-8')!;
      });

      it('uses the className for the heading', () => {
        expect(readme).toMatch(/^# Analytics Engine\b/m);
      });

      it('references the engine docker tag (mat-engines-<name>)', () => {
        expect(readme).toContain(`mat-engines-${ENGINE}:latest`);
      });

      it('uses the scoped project name in build commands', () => {
        expect(readme).toContain(`pnpm nx build @test/engine-${ENGINE}`);
        expect(readme).toContain(`pnpm nx build @test/engine-${ENGINE}-api`);
      });

      it('documents all .mat contract endpoints', () => {
        for (const ep of [
          '/.mat/health',
          '/.mat/ready',
          '/.mat/metadata',
          '/.mat/tasks',
          '/.mat/workflows',
          '/.mat/openapi.json',
          '/.mat/pilet.js',
          '/.mat/pilet.json',
        ]) {
          expect(readme).toContain(ep);
        }
      });

      it('describes how to add a new task', () => {
        expect(readme).toMatch(/Adding a new task/i);
      });

      it('describes the dev loop for testing inside MAT', () => {
        expect(readme).toMatch(/Testing the engine inside MAT/i);
      });

      it('links to the @aws/nx-plugin docs', () => {
        expect(readme).toContain('awslabs.github.io/nx-plugin-for-aws');
      });
    });
  });

  describe('with a different scope (@acme/workspace)', () => {
    let tree: Tree;

    beforeAll(async () => {
      tree = await generate('@acme/workspace');
    });

    it('uses the workspace scope for sub-package project names', () => {
      const engine = readProjectConfiguration(tree, `@acme/engine-${ENGINE}`);
      expect(engine.targets?.docker?.dependsOn).toEqual([
        `@acme/engine-${ENGINE}-api:build`,
        `@acme/engine-${ENGINE}-mcp-server:build`,
        `@acme/engine-${ENGINE}-pilet:build`,
      ]);
    });

    it('still tags the docker image with the engine name (scope-independent)', () => {
      const engine = readProjectConfiguration(tree, `@acme/engine-${ENGINE}`);
      const dockerCmd = engine.targets?.docker?.options
        ?.commands?.[0] as string;
      expect(dockerCmd).toContain(`mat-engines-${ENGINE}:latest`);
    });
  });
});
