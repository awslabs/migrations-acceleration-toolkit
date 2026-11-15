/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  GeneratorCallback,
  Tree,
  addDependenciesToPackageJson,
  addProjectConfiguration,
  generateFiles,
  joinPathFragments,
  names,
  readJson,
  readProjectConfiguration,
  updateJson,
  updateProjectConfiguration,
} from '@nx/devkit';
import { TsEngineGeneratorSchema } from './schema';
import {
  tsTrpcApiGenerator,
  tsProjectGenerator,
  tsMcpServerGenerator,
} from '@aws/nx-plugin/sdk/ts';
import { applyGritQL } from '@aws/nx-plugin/sdk/utils/ast';
import { formatFilesInSubtree } from '@aws/nx-plugin/sdk/utils/format';

function getWorkspaceScope(tree: Tree): string {
  const pkgJson = readJson(tree, 'package.json');
  const name: string = pkgJson.name ?? '';
  const match = name.match(/^(@[^/]+)\//);
  return match ? match[1] : '';
}

export const tsEngineGenerator = async (
  tree: Tree,
  options: TsEngineGeneratorSchema,
): Promise<GeneratorCallback | void> => {
  const { fileName: engineName, className: engineClassName } = names(
    options.name,
  );
  const directory = options.directory ?? 'packages';
  const engineRoot = `${directory}/engine-${engineName}`;
  const enginePrefix = `mat-${engineName}`;
  const scope = getWorkspaceScope(tree);
  const scopePrefix = scope ? `${scope}/` : '';

  const apiProjectName = `${scopePrefix}engine-${engineName}-api`;
  const mcpProjectName = `${scopePrefix}engine-${engineName}-mcp-server`;
  const piletProjectName = `${scopePrefix}engine-${engineName}-pilet`;
  const engineProjectName = `${scopePrefix}engine-${engineName}`;

  // Step 1: Run SDK generators as base
  const apiCallback = await tsTrpcApiGenerator(tree, {
    name: `engine-${engineName}-api`,
    directory: engineRoot,
    subDirectory: 'api',
    computeType: 'ServerlessApiGatewayRestApi',
    auth: 'None',
    iacProvider: 'CDK',
  });

  const mcpCallback = await tsProjectGenerator(tree, {
    name: `engine-${engineName}-mcp-server`,
    directory: engineRoot,
    subDirectory: 'mcp-server',
  });

  await tsMcpServerGenerator(tree, {
    project: mcpProjectName,
    computeType: 'None',
    iacProvider: 'CDK',
  });

  const piletCallback = await tsProjectGenerator(tree, {
    name: `engine-${engineName}-pilet`,
    directory: engineRoot,
    subDirectory: 'pilet',
  });

  // Add engine-specific dependencies not covered by SDK generators
  addDependenciesToPackageJson(
    tree,
    {
      trpc2openapi: '^0.1.0',
      ws: '^8.18.3',
      react: '^18.0.0',
      'react-dom': '^18.0.0',
      piral: '^1.9.2',
      'piral-base': '^1.9.2',
      'piral-core': '^1.9.2',
      '@cloudscape-design/components': '^3.0.0',
      '@tanstack/react-query': '^5.0.0',
      '@trpc/tanstack-react-query': '^11.0.0',
    },
    {
      '@types/ws': '^8.18.1',
      '@types/react': '^18.0.0',
      '@types/react-dom': '^18.0.0',
      'piral-cli': '^1.9.2',
      'piral-cli-vite7': '^1.0.0',
    },
  );

  // Step 2: Revert unwanted side-effects from SDK generators
  const fs = require('fs');
  const revertPaths = [
    'packages/common/constructs/',
    'packages/common/scripts/',
  ];
  for (const change of tree.listChanges()) {
    const shouldRevert = revertPaths.some((p) => change.path.startsWith(p));
    if (!shouldRevert) continue;
    if (change.type === 'CREATE') {
      tree.delete(change.path);
    } else if (change.type === 'UPDATE') {
      const fullPath = joinPathFragments(tree.root, change.path);
      if (fs.existsSync(fullPath)) {
        tree.write(change.path, fs.readFileSync(fullPath, 'utf-8'));
      }
    }
  }

  updateJson(tree, 'tsconfig.base.json', (config: any) => {
    const paths = config.compilerOptions?.paths;
    if (paths) {
      for (const key of Object.keys(paths)) {
        if (key.includes('common-constructs')) {
          delete paths[key];
        }
      }
    }
    return config;
  });

  // Step 3: Drop unwanted SDK-generated files
  const apiRoot = `${engineRoot}/api`;
  const mcpRoot = `${engineRoot}/mcp-server`;
  const piletRoot = `${engineRoot}/pilet`;

  const filesToDelete = [
    `${apiRoot}/src/handler.ts`,
    `${apiRoot}/src/local-server.ts`,
    `${apiRoot}/src/procedures/echo.ts`,
    `${mcpRoot}/src/mcp-server/tools/divide.ts`,
    `${piletRoot}/src/index.ts`,
  ];

  for (const filePath of filesToDelete) {
    if (tree.exists(filePath)) {
      tree.delete(filePath);
    }
  }

  // Drop the SDK-vended schema/ dir entirely — schemas are co-located with procedures.
  for (const path of tree.children(`${apiRoot}/src/schema`)) {
    tree.delete(`${apiRoot}/src/schema/${path}`);
  }
  if (tree.exists(`${piletRoot}/src/lib`)) {
    tree.delete(`${piletRoot}/src/lib`);
  }

  // Step 4: Patch SDK-generated configs programmatically

  // API: serve target should use server.ts, remove serve-local
  const apiConfig = readProjectConfiguration(tree, apiProjectName);
  apiConfig.targets!.serve = {
    executor: 'nx:run-commands',
    options: {
      commands: ['tsx --watch src/server.ts'],
      cwd: '{projectRoot}',
    },
    continuous: true,
  };
  delete apiConfig.targets!['serve-local'];
  updateProjectConfiguration(tree, apiProjectName, apiConfig);

  // API src/index.ts: schemas now live in procedures/, not schema/.
  const apiIndexPath = `${apiRoot}/src/index.ts`;
  if (tree.exists(apiIndexPath)) {
    await applyGritQL(
      tree,
      apiIndexPath,
      `\`export * from './schema/index.js'\` => \`export * from './procedures/compute.js'; export * from './procedures/discover.js'; export * from './procedures/process.js'; export * from './procedures/review.js'\``,
    );
  }

  // API rolldown: bundle server.ts instead of handler.ts
  const rolldownPath = `${apiRoot}/rolldown.config.ts`;
  if (tree.exists(rolldownPath)) {
    await applyGritQL(
      tree,
      rolldownPath,
      `\`'src/handler.ts'\` => \`'src/server.ts'\``,
    );
  }

  // MCP server.ts: replace divide tool with compute tool, fix server name
  const mcpServerPath = `${mcpRoot}/src/mcp-server/server.ts`;
  if (tree.exists(mcpServerPath)) {
    await applyGritQL(
      tree,
      mcpServerPath,
      `\`registerDivideTool\` => \`registerComputeTool\``,
    );
    await applyGritQL(
      tree,
      mcpServerPath,
      `\`import { $names } from './tools/divide.js'\` => \`import { $names } from './tools/compute.js'\``,
    );
    await applyGritQL(
      tree,
      mcpServerPath,
      `\`new McpServer({ name: $_, $rest })\` => \`new McpServer({ name: "engine-${engineName}-mcp", $rest })\``,
    );
  }

  // MCP http.ts: use MCP_PORT env (default 3001) to match MAT engine networking
  const mcpHttpPath = `${mcpRoot}/src/mcp-server/http.ts`;
  if (tree.exists(mcpHttpPath)) {
    await applyGritQL(
      tree,
      mcpHttpPath,
      `\`process.env.PORT || $_\` => \`process.env.MCP_PORT || '3001'\``,
    );
  }

  // MCP: add bundle target (rolldown) so the engine Docker stage can copy dist/.../mcp-server/bundle
  const mcpConfig = readProjectConfiguration(tree, mcpProjectName);
  mcpConfig.targets!.build = {
    dependsOn: ['lint', 'compile', 'test', 'bundle'],
  };
  mcpConfig.targets!.bundle = {
    cache: true,
    outputs: ['{workspaceRoot}/dist/{projectRoot}/bundle'],
    executor: 'nx:run-commands',
    options: {
      command: 'rolldown -c rolldown.config.ts',
      cwd: '{projectRoot}',
    },
    dependsOn: ['compile'],
  };
  updateProjectConfiguration(tree, mcpProjectName, mcpConfig);

  // Pilet: replace SDK project config with pilet-specific targets
  const piletConfig = readProjectConfiguration(tree, piletProjectName);
  piletConfig.targets = {
    build: {
      dependsOn: ['lint', 'compile', 'test', 'bundle'],
    },
    bundle: {
      executor: 'nx:run-commands',
      options: {
        commands: [
          `pilet build {projectRoot} --target ../../../dist/{projectRoot}/bundle/pilet.js`,
        ],
      },
    },
    serve: {
      executor: 'nx:run-commands',
      continuous: true,
      options: {
        commands: [
          `pilet debug {projectRoot} --target ../../../dist/{projectRoot}/bundle/pilet.js`,
        ],
        env: { VITE_MODE: 'development' },
      },
    },
    compile: {
      executor: 'nx:run-commands',
      outputs: [`{workspaceRoot}/dist/{projectRoot}/tsc`],
      options: {
        command: 'tsc --build tsconfig.lib.json',
        cwd: '{projectRoot}',
      },
    },
    test: {
      executor: '@nx/vitest:test',
      outputs: ['{options.reportsDirectory}'],
      options: {
        reportsDirectory: `{workspaceRoot}/coverage/{projectRoot}`,
      },
    },
  };
  updateProjectConfiguration(tree, piletProjectName, piletConfig);

  // Engine: create a new project for Docker orchestration
  addProjectConfiguration(tree, engineProjectName, {
    root: `${engineRoot}/engine`,
    targets: {
      build: {
        dependsOn: ['docker'],
      },
      docker: {
        executor: 'nx:run-commands',
        options: {
          commands: [
            `docker build -t mat-engines-${engineName}:latest . --build-context workspace=../../.. --platform linux/arm64`,
          ],
          cwd: '{projectRoot}',
        },
        dependsOn: [
          `${apiProjectName}:build`,
          `${mcpProjectName}:build`,
          `${piletProjectName}:build`,
        ],
      },
    },
  });

  // Step 5: Overlay engine-specific template files
  const tsconfigBase = readJson(tree, 'tsconfig.base.json');
  const tsPaths = tsconfigBase.compilerOptions?.paths ?? {};
  const apiAlias =
    Object.keys(tsPaths).find((k) => k.includes(`engine-${engineName}-api`)) ??
    `:${scopePrefix}engine-${engineName}-api`;

  const templateVars = {
    engineName,
    engineClassName,
    enginePrefix,
    engineRoot,
    apiAlias,
    scope,
    scopePrefix,
    template: '',
  };

  generateFiles(
    tree,
    joinPathFragments(__dirname, 'files'),
    engineRoot,
    templateVars,
  );

  // Step 6: Fix pilet alias in tsconfig.base.json (SDK defaults to src/index.ts)
  updateJson(tree, 'tsconfig.base.json', (config: any) => {
    const paths = config.compilerOptions?.paths;
    if (paths) {
      for (const [alias, targets] of Object.entries(paths)) {
        if (
          alias.includes(`engine-${engineName}-pilet`) &&
          Array.isArray(targets)
        ) {
          paths[alias] = [`./${engineRoot}/pilet/src/main.tsx`];
        }
      }
    }
    return config;
  });

  // Step 7: Format generated files
  await formatFilesInSubtree(tree, engineRoot);

  return () => {
    if (typeof apiCallback === 'function') apiCallback();
    if (typeof mcpCallback === 'function') mcpCallback();
    if (typeof piletCallback === 'function') piletCallback();
  };
};

export default tsEngineGenerator;
