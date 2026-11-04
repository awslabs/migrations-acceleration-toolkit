/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IncomingMessage, ServerResponse } from 'http';
import { createReadStream, existsSync, readFileSync, readdirSync } from 'fs';

import { AppRouter } from '../router.js';
import { dimensionDeclarations } from '../procedures/inventory-entities.js';
import { ENGINE_SETTINGS } from '../config/config-schema.js';
import { readConfigValues, writeConfigValues } from '../config/config-store.js';
import { join } from 'path';
import { trpc2OpenApi } from 'trpc2openapi';
import { z } from 'zod';
import {
  DiscoveryOutputSchema,
  DiscoveryInputSchema,
} from '../schema/discovery.js';
import {
  ReviewInventoryOutputSchema,
  ReviewInventoryInputSchema,
} from '../schema/review-inventory.js';
import { AssessmentOutputSchema } from '../schema/assessment.js';
import { ReviewAssessmentOutputSchema } from '../schema/review-assessment.js';
import {
  ReviewAssessmentIssuesOutputSchema,
  ReviewAssessmentIssuesInputSchema,
} from '../schema/review-assessment-issues.js';
import { ConfigureExecutionSettingsOutputSchema } from '../schema/configure-execution-settings.js';
import { GenerateIacOutputSchema } from '../schema/generate-iac.js';
import { ReviewRefineIacOutputSchema } from '../schema/review-refine-iac.js';
import { DeployInfrastructureOutputSchema } from '../schema/deploy-infrastructure.js';
import { DataMigrationOutputSchema } from '../schema/data-migration.js';
import { TestValidateOutputSchema } from '../schema/test-validate.js';
import { EXECUTION_TASK_METADATA } from '../procedures/execution-task-metadata.js';

/**
 * MAT-specific routes handler
 * These routes are not managed by tRPC and follow the MAT Migration Engine Specification
 */

interface MatRouteHandler {
  (req: IncomingMessage, res: ServerResponse): void;
}

const ENGINE_NAME = 'mat-database';

// The default dashboard this engine ships for its resources. Rendered at global
// scope, so widgets built on Platform dimensions (status) filter by engine_name
// to stay about this engine; widgets built on Engine dimensions self-scope
// (only this engine's resources carry those keys). Windowed widgets declare Mode.
const DEFAULT_DASHBOARD = {
  name: 'Database migration overview',
  scope: 'global',
  widgets: [
    {
      title: 'Databases by status',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Filter: { engine_name: ENGINE_NAME } },
        ],
      ],
    },
    {
      title: 'Assessment outcome',
      view: 'pie',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.assessmentStatus' },
        ],
      ],
    },
    {
      title: 'By recommended target platform',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.recTargetPlatform' },
        ],
      ],
    },
    {
      title: 'By migration strategy',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.recMigrationStrategy' },
        ],
      ],
    },
    {
      title: 'Total storage by target platform (GB)',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Engine',
          'metadata.storageUsedGb',
          'Sum',
          { GroupBy: 'Resources/Engine:metadata.recTargetPlatform' },
        ],
      ],
    },
    {
      title: 'Estimated yearly cost by target platform (USD)',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Engine',
          'metadata.recPricingYearlyUSD',
          'Sum',
          { GroupBy: 'Resources/Engine:metadata.recTargetPlatform' },
        ],
      ],
    },
    {
      // The platform alone no longer says what the licence costs: an RDS
      // recommendation can be License Included, BYOM or BYOL, and that choice
      // is most of the difference between two otherwise identical estimates.
      // Grouping cost by licence model is what the platform grouping used to
      // give before the two were split into separate fields.
      title: 'Estimated yearly cost by license model (USD)',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Engine',
          'metadata.recPricingYearlyUSD',
          'Sum',
          { GroupBy: 'Resources/Engine:metadata.recLicenseModel' },
        ],
      ],
    },
    {
      title: 'Databases by status over time',
      view: 'timeSeries',
      width: 4,
      timeRange: { from: '-P30D' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          {
            GroupBy: 'status',
            Filter: { engine_name: ENGINE_NAME },
            Mode: 'occupancy',
          },
        ],
      ],
    },
  ],
};

// The dashboard this engine ships for a single migration. `scope: 'migration'`
// declares "resolve this to the migration being viewed" — the id isn't knowable
// here, and the platform substitutes it before rendering. Wave breakdowns replace
// the fleet-wide rollups of DEFAULT_DASHBOARD.
const MIGRATION_DASHBOARD = {
  name: 'Database migration progress',
  scope: 'migration',
  widgets: [
    {
      title: 'Databases by wave and status',
      view: 'bar',
      width: 4,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          {
            GroupBy: ['wave_id', 'status'],
            Filter: { engine_name: ENGINE_NAME },
          },
        ],
      ],
    },
    {
      title: 'Databases by status',
      view: 'pie',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Filter: { engine_name: ENGINE_NAME } },
        ],
      ],
    },
    {
      title: 'By source engine',
      view: 'pie',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.sourceEngine' },
        ],
      ],
    },
    {
      title: 'By recommended target platform',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.recTargetPlatform' },
        ],
      ],
    },
    {
      title: 'By migration strategy',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'Resources/Engine:metadata.recMigrationStrategy' },
        ],
      ],
    },
    {
      title: 'Storage to migrate by wave (GB)',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Engine',
          'metadata.storageUsedGb',
          'Sum',
          { GroupBy: 'wave_id' },
        ],
      ],
    },
    {
      title: 'Estimated yearly cost by target platform (USD)',
      view: 'bar',
      width: 2,
      metrics: [
        [
          'Resources/Engine',
          'metadata.recPricingYearlyUSD',
          'Sum',
          { GroupBy: 'Resources/Engine:metadata.recTargetPlatform' },
        ],
      ],
    },
    {
      title: 'Databases by status over time',
      view: 'timeSeries',
      width: 4,
      timeRange: { from: '-P30D' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          {
            GroupBy: 'status',
            Filter: { engine_name: ENGINE_NAME },
            Mode: 'occupancy',
          },
        ],
      ],
    },
  ],
};

interface MatRoutesConfig {
  router: AppRouter;
  apiTitle?: string;
  apiVersion?: string;
  basePath?: string;
  staticDir?: string;
  workflowsDir?: string;
}

/**
 * MAT Routes Handler Class
 * Manages MAT-specific routes including health, readiness, and OpenAPI endpoints
 */
export class MatRoutesHandler {
  private readonly openApiSpec: object;
  private readonly routes: Record<string, MatRouteHandler>;
  private readonly staticDir: string;
  private readonly workflowsDir: string;

  constructor(config: MatRoutesConfig) {
    const {
      router,
      apiTitle = 'Database Engine API',
      apiVersion = '1.0.0',
      basePath = '/api',
      staticDir = './static',
      workflowsDir,
    } = config;

    this.staticDir = staticDir;
    // Default: look for workflows next to the source file, then fall back to staticDir/workflows
    this.workflowsDir =
      workflowsDir ||
      (existsSync(join(__dirname, 'workflows'))
        ? join(__dirname, 'workflows')
        : join(staticDir, 'workflows'));

    // Generate OpenAPI spec from tRPC router
    this.openApiSpec = trpc2OpenApi({
      apiTitle,
      apiVersion,
      basePath,
      router,
    });

    // Initialize routes with bound handlers
    this.routes = {
      '/.mat/health': this.handleHealth.bind(this),
      '/.mat/ready': this.handleReady.bind(this),
      '/.mat/openapi.json': this.handleOpenApiJson.bind(this),
      '/.mat/pilet.js': this.handlePiletJs.bind(this),
      '/.mat/pilet.json': this.handlePiletJson.bind(this),
      '/.mat/tasks': this.handleTasks.bind(this),
      '/.mat/workflows': this.handleWorkflows.bind(this),
      '/.mat/metadata': this.handleMetadata.bind(this),
      '/.mat/config': this.handleConfig.bind(this),
    };
  }

  /**
   * Health Check Endpoint
   * Returns 200 when service is healthy
   */
  private handleHealth(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'healthy',
        timestamp: new Date().toISOString(),
      }),
    );
  }

  /**
   * Readiness Check Endpoint
   * Returns 200 when ready to accept requests
   */
  private handleReady(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ready: true,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  /**
   * Metadata Endpoint
   * Returns engine metadata
   * @see MAT Migration Engine Specification section 4.2.2
   */
  private handleMetadata(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        name: ENGINE_NAME,
        version: process.env.MAT_ENGINE_DATABASE_VERSION ?? 'dev',
        description: 'MAT Database Engine - provides database migration tasks',
        documentation: 'https://mat.example.com/docs/engines/database',
        migrationPiletExtensionSlot: 'mat-database:migration-overview',
        dimensions: dimensionDeclarations,
        defaultDashboard: DEFAULT_DASHBOARD,
        migrationDashboard: MIGRATION_DASHBOARD,
      }),
    );
  }

  /**
   * Engine Configuration Endpoint
   *
   * Part of the unified engine-config contract. `GET` returns the declared
   * settings SCHEMA plus current persisted values; `PUT` (body `{ values }`)
   * persists an update (the engine OWNS persistence) and returns the resulting
   * schema + values. The MAT platform proxies these calls and renders a form
   * per engine on its engine detail page's Settings tab.
   */
  private handleConfig(req: IncomingMessage, res: ServerResponse): void {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    };

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        ...corsHeaders,
      });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET') {
      readConfigValues()
        .then((values) => sendJson(200, { settings: ENGINE_SETTINGS, values }))
        .catch((err) => {
          console.error('[Config] Failed to read config:', err);
          sendJson(500, {
            error: { code: 'INTERNAL_ERROR', message: 'Failed to read config' },
          });
        });
      return;
    }

    if (req.method === 'PUT') {
      // No body-parsing middleware on this server — read the stream ourselves,
      // guarding against an unbounded payload.
      const chunks: Buffer[] = [];
      let size = 0;
      const MAX_BODY = 64 * 1024;
      let aborted = false;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          aborted = true;
          sendJson(413, {
            error: { code: 'PAYLOAD_TOO_LARGE', message: 'Body too large' },
          });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
        } catch {
          sendJson(400, {
            error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' },
          });
          return;
        }
        const values = (parsed as { values?: Record<string, unknown> })?.values;
        if (values === undefined || values === null) {
          sendJson(400, {
            error: {
              code: 'BAD_REQUEST',
              message: 'Body must be { values: {...} }',
            },
          });
          return;
        }
        writeConfigValues(values)
          .then((persisted) =>
            sendJson(200, { settings: ENGINE_SETTINGS, values: persisted }),
          )
          .catch((err) => {
            console.error('[Config] Failed to write config:', err);
            sendJson(500, {
              error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to persist config',
              },
            });
          });
      });
      return;
    }

    sendJson(405, {
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or PUT' },
    });
  }

  /**
   * Tasks Endpoint
   * Returns the list of tasks provided by this engine
   * @see MAT Migration Engine Specification section 4.2.2 - Workflow and Task Exposure
   */
  private handleTasks(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        tasks: [
          {
            name: 'discovery',
            type: 'user',
            path: '/api/discovery.init',
            protocol: 'trpc',
            description:
              'Upload and review database inventory spreadsheet data',
            inputSchema: z.toJSONSchema(DiscoveryInputSchema.shape.input),
            outputSchema: z.toJSONSchema(DiscoveryOutputSchema),
            piletExtensionSlot: 'mat-database:discovery',
          },
          {
            name: 'reviewInventory',
            type: 'user',
            path: '/api/reviewInventory.init',
            protocol: 'trpc',
            description:
              'Review and approve or reject the uploaded database inventory',
            inputSchema: z.toJSONSchema(ReviewInventoryInputSchema.shape.input),
            outputSchema: z.toJSONSchema(ReviewInventoryOutputSchema),
            piletExtensionSlot: 'mat-database:review-inventory',
          },
          {
            name: 'assessment',
            type: 'async',
            path: '/api/assessment.init',
            protocol: 'trpc',
            description:
              'Assess database inventory records based on table count thresholds. Adds assessment status and reason columns to each record.',
            outputSchema: z.toJSONSchema(AssessmentOutputSchema),
            piletExtensionSlot: 'mat-database:assessment',
          },
          {
            name: 'reviewAssessment',
            type: 'user',
            path: '/api/reviewAssessment.init',
            protocol: 'trpc',
            description:
              'Review assessment recommendations. Edit inventory or assessment outputs and proceed to IaC generation or re-assessment.',
            outputSchema: z.toJSONSchema(ReviewAssessmentOutputSchema),
            piletExtensionSlot: 'mat-database:review-assessment',
          },
          {
            name: 'reviewAssessmentIssues',
            type: 'user',
            path: '/api/reviewAssessmentIssues.init',
            protocol: 'trpc',
            description:
              'Review assessment issues with optional status/reason filtering. Edit inventory records and re-submit.',
            inputSchema: z.toJSONSchema(
              ReviewAssessmentIssuesInputSchema.shape.input,
            ),
            outputSchema: z.toJSONSchema(ReviewAssessmentIssuesOutputSchema),
            piletExtensionSlot: 'mat-database:review-assessment-issues',
          },
          {
            name: 'configureExecutionSettings',
            type: 'user',
            path: '/api/configureExecutionSettings.init',
            protocol: 'trpc',
            description:
              'First step of a wave: decide, per database of the wave, the execution mode, the Q7 CDC lag thresholds and the Target AWS account ID used by IaC generation and the execution.',
            outputSchema: z.toJSONSchema(
              ConfigureExecutionSettingsOutputSchema,
            ),
            piletExtensionSlot: 'mat-database:configure-execution-settings',
          },
          {
            name: 'generateIac',
            type: 'async',
            path: '/api/generateIac.init',
            protocol: 'trpc',
            description:
              'Generate Infrastructure as Code (IaC) for the database migration. Currently a placeholder that simulates a 10-second generation process.',
            outputSchema: z.toJSONSchema(GenerateIacOutputSchema),
            piletExtensionSlot: 'mat-database:generate-iac',
          },
          {
            name: 'reviewRefineIac',
            type: 'user',
            path: '/api/reviewRefineIac.init',
            protocol: 'trpc',
            description:
              'Review and refine the generated Infrastructure as Code. Allows editing files, resetting to original, and downloading the refined version.',
            outputSchema: z.toJSONSchema(ReviewRefineIacOutputSchema),
            piletExtensionSlot: 'mat-database:review-refine-iac',
          },
          {
            name: 'deployInfrastructure',
            type: 'user',
            path: '/api/deployInfrastructure.init',
            protocol: 'trpc',
            description:
              'Deploy the generated infrastructure to the target AWS environment.',
            outputSchema: z.toJSONSchema(DeployInfrastructureOutputSchema),
            piletExtensionSlot: 'mat-database:deploy-infrastructure',
          },
          {
            name: 'dataMigration',
            type: 'user',
            path: '/api/dataMigration.init',
            protocol: 'trpc',
            description:
              'Perform the data migration from the source database to the target AWS database. Used by the mixed execution workflow, and by the Oracle execution workflow for a wave set to Hybrid data migration = No; the rest of the Oracle workflow and the SQL Server workflow use the execution tasks below.',
            outputSchema: z.toJSONSchema(DataMigrationOutputSchema),
            piletExtensionSlot: 'mat-database:data-migration',
          },
          {
            name: 'testValidate',
            type: 'user',
            path: '/api/testValidate.init',
            protocol: 'trpc',
            description:
              'Test and validate the migrated data and infrastructure in the target AWS environment. Follows dataMigration wherever a workflow uses it (see its description above).',
            outputSchema: z.toJSONSchema(TestValidateOutputSchema),
            piletExtensionSlot: 'mat-database:test-validate',
          },
          // The Oracle and SQL Server execution workflows' tasks. Generated
          // from the shared metadata table so the BPMN `implementation`
          // string, router path, and this declaration can never drift apart.
          ...EXECUTION_TASK_METADATA.map((task) => ({
            name: task.name,
            type: task.type,
            path: `/api/execution.${task.name}.init`,
            protocol: 'trpc',
            description: task.description,
            // A sync task finishes before anyone could open it.
            ...(task.type === 'sync'
              ? {}
              : { piletExtensionSlot: `mat-database:${task.name}` }),
          })),
        ],
      }),
    );
  }

  /**
   * Workflows Endpoint
   * Returns workflow definitions loaded from paired files in the workflows directory.
   * Files are paired by sharing the same base name:
   *   - <name>.json — metadata: { workflow: { id, name, description, version, inputSchema?, outputSchema? } }
   *   - <name>.bpmn — BPMN 2.0 XML definition
   * @see MAT Migration Engine Specification section 4.2.2 - Workflow and Task Exposure
   */
  private handleWorkflows(_req: IncomingMessage, res: ServerResponse): void {
    const workflows: object[] = [];

    if (existsSync(this.workflowsDir)) {
      try {
        const files = readdirSync(this.workflowsDir);
        const jsonFiles = files.filter((f) => f.endsWith('.json'));

        for (const jsonFile of jsonFiles) {
          try {
            const baseName = jsonFile.replace(/\.json$/, '');
            const jsonPath = join(this.workflowsDir, jsonFile);

            const content = JSON.parse(readFileSync(jsonPath, 'utf-8'));
            const wf = content.workflow || content;
            const workflowType = wf.type || 'workflow';

            if (workflowType === 'migration-workflow') {
              // Migration workflow: require both .assessment.bpmn and .execution.bpmn
              const assessmentBpmnPath = join(
                this.workflowsDir,
                `${baseName}.assessment.bpmn`,
              );
              const executionBpmnPath = join(
                this.workflowsDir,
                `${baseName}.execution.bpmn`,
              );

              if (!existsSync(assessmentBpmnPath)) {
                console.warn(
                  `[Workflows] migration-workflow '${baseName}' missing ${baseName}.assessment.bpmn, skipping`,
                );
                continue;
              }
              if (!existsSync(executionBpmnPath)) {
                console.warn(
                  `[Workflows] migration-workflow '${baseName}' missing ${baseName}.execution.bpmn, skipping`,
                );
                continue;
              }

              const assessmentBpmn = readFileSync(assessmentBpmnPath, 'utf-8');
              const executionBpmn = readFileSync(executionBpmnPath, 'utf-8');

              if (wf.name) {
                workflows.push({
                  id: wf.id || baseName,
                  name: wf.name,
                  description: wf.description || '',
                  type: 'migration-workflow',
                  version: wf.version || '1.0.0',
                  assessment: {
                    bpmnXml: assessmentBpmn,
                    ...(wf.assessment?.inputSchema && {
                      inputSchema: wf.assessment.inputSchema,
                    }),
                    ...(wf.assessment?.outputSchema && {
                      outputSchema: wf.assessment.outputSchema,
                    }),
                  },
                  execution: {
                    bpmnXml: executionBpmn,
                    ...(wf.execution?.inputSchema && {
                      inputSchema: wf.execution.inputSchema,
                    }),
                    ...(wf.execution?.outputSchema && {
                      outputSchema: wf.execution.outputSchema,
                    }),
                  },
                });
              }
            } else {
              // Standard workflow: load single .bpmn file
              const bpmnPath = join(this.workflowsDir, `${baseName}.bpmn`);

              if (!existsSync(bpmnPath)) {
                console.warn(
                  `[Workflows] No paired .bpmn file for ${jsonFile}, skipping`,
                );
                continue;
              }

              const bpmnXml = readFileSync(bpmnPath, 'utf-8');

              if (bpmnXml && wf.name) {
                workflows.push({
                  id: wf.id || baseName,
                  name: wf.name,
                  description: wf.description || '',
                  type: 'workflow',
                  version: wf.version || '1.0.0',
                  bpmnXml,
                  ...(wf.inputSchema && { inputSchema: wf.inputSchema }),
                  ...(wf.outputSchema && { outputSchema: wf.outputSchema }),
                });
              }
            }
          } catch (err) {
            console.warn(
              `[Workflows] Failed to load workflow file ${jsonFile}:`,
              err,
            );
          }
        }
      } catch (err) {
        console.warn('[Workflows] Failed to read workflows directory:', err);
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ workflows }));
  }

  /**
   * OpenAPI Specification Endpoint (JSON)
   * Returns the OpenAPI 3 specification document
   */
  private handleOpenApiJson(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(this.openApiSpec, null, 2));
  }

  /**
   * Pilet JavaScript Bundle Endpoint
   * Serves the pilet.js file from the static directory
   * @see MAT Migration Engine Specification section 4.1.4 and 4.2.2
   */
  private handlePiletJs(_req: IncomingMessage, res: ServerResponse): void {
    const piletPath = join(this.staticDir, 'pilet.js');

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': '*',
      'Access-Control-Allow-Headers': '*',
    };

    if (!existsSync(piletPath)) {
      res.writeHead(404, {
        'Content-Type': 'application/json',
        ...corsHeaders,
      });
      res.end(
        JSON.stringify({
          error: {
            code: 'NOT_FOUND',
            message: 'pilet.js not found',
            timestamp: new Date().toISOString(),
          },
        }),
      );
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'application/javascript',
      'Cache-Control': 'public, max-age=3600',
      ...corsHeaders,
    });

    const stream = createReadStream(piletPath);
    stream.pipe(res);

    stream.on('error', (err) => {
      console.error('Error streaming pilet.js:', err);
      if (!res.headersSent) {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          ...corsHeaders,
        });
      }
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Failed to serve pilet.js',
            timestamp: new Date().toISOString(),
          },
        }),
      );
    });
  }

  /**
   * Pilet Metadata Endpoint
   * Returns the pilet metadata as JSON
   * @see MAT Migration Engine Specification section 4.1.4 and 4.2.2
   */
  private handlePiletJson(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': '*',
      'Access-Control-Allow-Headers': '*',
    });
    res.end(
      JSON.stringify({
        name: 'mat-database',
        version: process.env.MAT_ENGINE_DATABASE_VERSION ?? 'dev',
        spec: 'v3',
        requireRef: 'mat-database',
      }),
    );
  }

  /**
   * Check if a request URL matches a MAT route
   */
  private isMatRoute(url: string | undefined): boolean {
    if (!url) return false;
    // Extract pathname without query string
    const pathname = url.split('?')[0];
    return pathname.startsWith('/.mat/');
  }

  /**
   * Handle MAT-specific routes
   * Returns true if the route was handled, false otherwise
   */
  public handleMatRoute(req: IncomingMessage, res: ServerResponse): boolean {
    const url = req.url;
    if (!url) return false;

    // Handle CORS preflight for all /.mat/ routes before any other logic so
    // that cross-origin fetches (e.g. locale files) are not blocked.
    if (req.method === 'OPTIONS' && url.split('?')[0].startsWith('/.mat/')) {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return true;
    }

    // Extract pathname without query string
    const pathname = url.split('?')[0];

    const handler = this.routes[pathname];
    if (handler) {
      handler(req, res);
      return true;
    }

    // Serve static files from the static directory for /.mat/ paths
    if (this.isMatRoute(url)) {
      const fileName = pathname.replace('/.mat/', '');
      // Only serve files (must have an extension, no path traversal)
      if (fileName && !fileName.includes('..') && fileName.includes('.')) {
        const filePath = join(this.staticDir, fileName);
        if (existsSync(filePath)) {
          const ext = fileName.split('.').pop()?.toLowerCase();
          const mimeTypes: Record<string, string> = {
            js: 'application/javascript',
            mjs: 'application/javascript',
            css: 'text/css',
            json: 'application/json',
            map: 'application/json',
            html: 'text/html',
          };
          const contentType =
            mimeTypes[ext || ''] || 'application/octet-stream';
          const corsHeaders = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': '*',
            'Access-Control-Allow-Headers': '*',
          };
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=3600',
            ...corsHeaders,
          });
          const stream = createReadStream(filePath);
          stream.pipe(res);
          stream.on('error', () => {
            if (!res.headersSent) {
              res.writeHead(500, {
                'Content-Type': 'application/json',
                ...corsHeaders,
              });
            }
            res.end(
              JSON.stringify({
                error: {
                  code: 'INTERNAL_ERROR',
                  message: 'Failed to serve file',
                },
              }),
            );
          });
          return true;
        }
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'NOT_FOUND',
            message: `MAT route not found: ${pathname}`,
            timestamp: new Date().toISOString(),
          },
        }),
      );
      return true;
    }

    return false;
  }

  /**
   * Get the generated OpenAPI specification
   */
  public getOpenApiSpec(): object {
    return this.openApiSpec;
  }
}

/**
 * Create MAT routes handler with the given configuration
 */
export function createMatRoutes(config: MatRoutesConfig): MatRoutesHandler {
  return new MatRoutesHandler(config);
}
