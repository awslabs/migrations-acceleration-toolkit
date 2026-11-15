/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IncomingMessage, ServerResponse } from 'http';
import { trpc2OpenApi } from 'trpc2openapi';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { AppRouter } from '../router.js';
import { WaitOutputSchema } from '../schema/wait.js';
import { ApproveOutputSchema, ApproveInputSchema } from '../schema/approve.js';
import { ConcatInputSchema, ConcatOutputSchema } from '../schema/concat.js';

/**
 * MAT-specific routes handler
 * These routes are not managed by tRPC and follow the MAT Migration Engine Specification
 */

interface MatRouteHandler {
  (req: IncomingMessage, res: ServerResponse): void;
}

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
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);

    const {
      router,
      apiTitle = 'Core Engine API',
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
        name: 'mat-core',
        version: process.env.MAT_ENGINE_CORE_VERSION ?? 'dev',
        description: 'MAT Core Engine - provides basic utility tasks',
        documentation: 'https://mat.example.com/docs/engines/core',
      }),
    );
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
            name: 'add',
            type: 'sync',
            path: '/api/add',
            protocol: 'trpc',
            description: 'Add two numbers together',
            piletExtensionSlot: 'mat-core:add',
          },
          {
            name: 'wait',
            type: 'async',
            path: '/api/wait',
            protocol: 'trpc',
            description:
              'Wait for a specified number of seconds before completing',
            outputSchema: z.toJSONSchema(WaitOutputSchema),
            piletExtensionSlot: 'mat-core:wait',
          },
          {
            name: 'approve',
            type: 'user',
            path: '/api/approve',
            protocol: 'trpc',
            description:
              'Approval task — user enters a message and approves or rejects',
            inputSchema: z.toJSONSchema(ApproveInputSchema.shape.input),
            outputSchema: z.toJSONSchema(ApproveOutputSchema),
            piletExtensionSlot: 'mat-core:approve',
          },
          {
            name: 'concat',
            type: 'sync',
            path: '/api/concat',
            protocol: 'trpc',
            description:
              'Concatenate two arrays of JSON-serializable items into a single array',
            inputSchema: z.toJSONSchema(ConcatInputSchema.shape.input),
            outputSchema: z.toJSONSchema(ConcatOutputSchema),
          },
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
            const bpmnPath = join(this.workflowsDir, `${baseName}.bpmn`);

            // Require a paired .bpmn file
            if (!existsSync(bpmnPath)) {
              console.warn(
                `[Workflows] No paired .bpmn file for ${jsonFile}, skipping`,
              );
              continue;
            }

            const content = JSON.parse(readFileSync(jsonPath, 'utf-8'));
            const wf = content.workflow || content;
            const bpmnXml = readFileSync(bpmnPath, 'utf-8');

            if (bpmnXml && wf.name) {
              workflows.push({
                id: wf.id || baseName,
                name: wf.name,
                description: wf.description || '',
                version: wf.version || '1.0.0',
                bpmnXml,
                ...(wf.inputSchema && { inputSchema: wf.inputSchema }),
                ...(wf.outputSchema && { outputSchema: wf.outputSchema }),
              });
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
        name: 'mat-core',
        version: process.env.MAT_ENGINE_CORE_VERSION ?? 'dev',
        spec: 'v2',
        requireRef: 'mat-core',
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
