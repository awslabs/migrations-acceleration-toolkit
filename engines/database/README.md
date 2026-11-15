# MAT Database Migration Engine

Reference implementation of a MAT (Migration Automation Toolkit) migration engine following the MAT-Migration-Engine-Specification-v1.0.

## Overview

This engine demonstrates the three required interfaces:

- **UI Component (Pilet)**: React + CloudScape Design System + Piral micro-frontend (built with Vite via `piral-cli-vite7`)
- **tRPC API**: TypeScript tRPC API bundled with rolldown into a single-file CJS bundle
- **MCP Server**: Model Context Protocol server bundled with rolldown into a single-file CJS bundle

## Architecture

```
engines/database/
├── packages/
│   ├── api/            # tRPC REST API (rolldown bundle)
│   ├── mcp-server/     # MCP server (rolldown bundle)
│   └── pilet/          # Piral UI component (Vite build)
├── dist/               # Build output (generated)
│   ├── api/bundle/     #   API single-file bundle
│   ├── mcp-server/bundle/  # MCP single-file bundle
│   └── pilet/bundle/   #   Pilet JS bundle + assets
├── Dockerfile          # Container configuration
├── start.sh            # Container entrypoint
└── package.json        # npm workspace root
```

## Build Tooling

This is a **standalone npm workspaces project** (no nx). Build orchestration uses npm scripts:

| Package | Compile | Bundle | Tool |
|---------|---------|--------|------|
| `packages/api` | `tsc --build` | `rolldown` | Single-file CJS bundle |
| `packages/mcp-server` | `tsc --build` | `rolldown` | Single-file CJS bundle |
| `packages/pilet` | `tsc --build` | `pilet build` (piral-cli-vite7) | Pilet JS bundle |

Each package has a `compile` → `bundle` → `build` pipeline. The root `npm run build` runs all three in sequence.

## Quick Start

### Prerequisites

- Node.js 20+
- Docker (for containerized deployment)

#### Oracle Instant Client (for Oracle Data Collector)

The Oracle Data Collector uses SQL*Plus to connect to Oracle databases. Oracle Instant Client is automatically downloaded from Oracle's public CDN during the Docker image build — no manual download is required.

### Install Dependencies

```bash
cd engines/database
npm install
```

### Local Development

```bash
# Start all services concurrently (API + MCP + Pilet)
npm run dev

# Or start individually:
npm run dev:api      # tRPC API with hot reload (tsx --watch)
npm run dev:mcp      # MCP server with hot reload (tsx --watch)
npm run dev:pilet    # Pilet dev server (pilet debug with Vite)
```

### Build

```bash
# Build all packages (compile + bundle)
npm run build

# Build outputs:
#   dist/api/bundle/index.js         - API server bundle
#   dist/mcp-server/bundle/index.js  - MCP server bundle
#   dist/pilet/bundle/pilet.js       - Pilet entry + chunks
```

### Run Built Bundles

```bash
npm run start:api    # Start API from bundle
npm run start:mcp    # Start MCP server from bundle
```

### Build and Run with Docker

```bash
# Build all packages first
npm run build

# Build Docker image
npm run docker:build

# Run the container
npm run docker:run
```

The engine will be available at:

- API: http://localhost:3000
- Health: http://localhost:3000/.mat/health
- Readiness: http://localhost:3000/.mat/ready
- Pilet: http://localhost:3000/.mat/pilet.js
- Pilet Metadata: http://localhost:3000/.mat/pilet.json
- OpenAPI: http://localhost:3000/.mat/openapi.json
- MCP Server: port 3001

### Docker Compose

```bash
docker compose up
```

## API Endpoints

### MAT Standard Routes

- `GET /.mat/health` - Health check
- `GET /.mat/ready` - Readiness check
- `GET /.mat/metadata` - Engine metadata
- `GET /.mat/openapi.json` - OpenAPI specification
- `GET /.mat/pilet.js` - Pilet JavaScript bundle
- `GET /.mat/pilet.json` - Pilet metadata
- `GET /.mat/tasks` - Task definitions
- `GET /.mat/workflows` - Workflow definitions

### tRPC API

- WebSocket: `ws://localhost:3000/wss`
- HTTP: `http://localhost:3000/api/`

## Configuration

Environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `API_PORT` | `3000` | API server port |
| `MCP_PORT` | `3001` | MCP server port |
| `DATA_DIR` | `/data` | Data persistence directory |
| `TODO_DB_PATH` | `/data/todos.db` | SQLite database path |
| `STATIC_DIR` | `./static` | Directory containing pilet.js |
| `WORKFLOWS_DIR` | - | Directory containing workflow definitions |
| `NODE_ENV` | - | Environment (development/production) |
| `AWS_DEPLOYMENT` | - | Set to `1` by the MAT EC2 hosting stack. Enables AWS-only features (Secrets Manager credential store, DBC labor cost). |
| `MAT_CHAT_MODEL` | `global.anthropic.claude-sonnet-4-5-20250929-v1:0` | Amazon Bedrock model / inference-profile id used by the AI features (assessment report prose, IaC refinement agent). The MAT backend forwards its own value to every engine container. |
| `AWS_REGION` | - | Bedrock region for the AI features. Credentials come from the usual AWS chain (env vars locally, the instance role on AWS). |

### AI features (Bedrock)

Two steps call a Bedrock-hosted model through the Strands Agents SDK (no CLI,
no API key): the narrative prose of the assessment report and the "refine IaC"
agent, whose only tools are list/read/write confined to the migration's
`iac-refined` directory. The caller needs `bedrock:InvokeModel` and
`bedrock:InvokeModelWithResponseStream` on the model / inference profile; on AWS
the MAT instance role grants this. If the prose call fails the report falls
back to deterministic prose; if the IaC agent fails the task is marked failed
and the error is shown in the agent output.

### Labor cost via the DBC calculator (AWS deployments only)

When MAT is deployed in AWS (`AWS_DEPLOYMENT=1`), the assessment enriches every
successfully assessed database with the yearly **source** and **target labor
cost** from the DBC "multi_source" calculator API
(`recSourceLaborYearlyUSD` / `recTargetLaborYearlyUSD`), and the assessment
summary report gains a *Labor cost* table. The integration is not available on
any other hosting platform.

Credentials and the endpoint are read from one AWS Secrets Manager secret,
`mat/dbc-calculator`, whose value is JSON:

```json
{ "endpoint": "https://<dbc-api-endpoint>", "userId": "<dbc login id>", "user_key": "<dbc token>" }
```

The engine's instance role is granted `secretsmanager:GetSecretValue` on that
secret by `packages/infra/src/ec2-hosting.ts`. If the secret is missing,
unreadable, or the API call fails, the assessment still completes and the labor
cost fields (and UI columns) are simply absent. Requests are batched per target
region, at most five databases per call, with a 1-year TCO horizon, labor
calculation on, and no discounts/growth/incentives. `customer_name` is
`mat-<migrationId>` and `opportunity_id` is the fixed placeholder `MAT`.

## Data Persistence

All data is stored in SQLite database at `${DATA_DIR}/engine.db`. Mount a volume to `/data` for persistence:

```bash
docker run -v /path/to/data:/data mat-database:latest
```

## Testing

```bash
# Run unit tests (Vitest) across all packages
npm run test
```

### End-to-End (E2E) Browser Tests

Browser-driven E2E tests live in **`engines/database/e2e/`** and use
[Playwright](https://playwright.dev/) to drive the MAT web UI through the full
Oracle **and** SQL Server assessment workflows — inventory upload, assessment,
recommendation (`rec*`) field values, cost-field correctness (derive-from-trail
+ pinned golden canary), Multi-AZ, Savings Plan, specialist-issue routing, and
recommendation-lever re-assessment.

> **Isolated project.** `e2e/` is a standalone nested npm project **outside** the
> `packages/*` workspace glob — it has its own `node_modules` and is **not** part
> of `npm run build` / `npm run test`, so it never runs in the unit-test CI
> chain. Install and run it separately.

#### How it works

The specs drive the MAT shell (create migration → open task → upload CSV →
submit → approve → assess → review) via curated `data-testid` hooks in the pilet
plus role+text selectors for the platform shell. Cost fields are validated by
**parsing the Assessment Event Trail** and recomputing expected yearly values,
so they stay correct as live AWS prices drift. Multi-row scenario fixtures are
generated from the real sample inventories (`fixtures/generate.mjs`); each row
exercises a different assessment branch (see `e2e/fixtures/README.md`).

#### Prerequisites

1. **MAT running locally** in unified-proxy mode at `http://localhost:9000/`
   (see the repo `start-mat-locally` skill: `pnpm nx serve-local-proxy frontend`).
   Direct/`serve-local` mode does **not** work — engine→backend callbacks fail.
2. **The engine built and reloaded** so the served pilet contains the test hooks:
   ```bash
   cd engines/database
   npm run build                     # rebuilds the mat-engines-database image
   # then in the UI: Admin → Engines → mat-database → Actions → Reload
   #   (wait for status "Ready"; hard-reload the browser — Piral caches the pilet)
   ```
   After a code change you must rebuild + reload, or the specs will target stale
   selectors. Verify the served bundle has the hooks:
   ```bash
   CID=$(docker ps --filter ancestor=mat-engines-database:latest --format '{{.ID}}')
   docker exec "$CID" grep -c input-inventory-file /app/static/pilet.js   # → 1
   ```
3. **AWS credentials** reachable by the engine container (assessment calls live
   RDS/EC2/pricing + the `savingsplans` API). Region availability matters — see
   the region note below.

#### Install and run (local mode — default)

```bash
cd engines/database/e2e
npm install
npm run install-browsers          # Playwright chromium (see caveat below)

# Run the whole suite against http://localhost:9000
npm run test:e2e

# Or from the engine root via the delegate script:
cd engines/database && npm run test:e2e
```

Useful variations (run from `engines/database/e2e`):

```bash
npm run test:e2e -- sqlserver.spec.ts        # a single spec
npm run test:e2e -- -g "Savings Plan"        # by title
npm run test:e2e:ui                          # Playwright UI mode
npm run report                               # open the last HTML report
```

**Environment variables** (local mode):

| Variable | Default | Purpose |
|----------|---------|---------|
| `MAT_E2E_MODE` | `local` | `local` \| `deployed` |
| `MAT_E2E_BASE_URL` | `http://localhost:9000` | App origin incl. port. Set this if MAT serves on another port (e.g. a plain-localhost run). |
| `MAT_E2E_REGION` | `us-east-1` | Region the golden-value spec is pinned to. |
| `MAT_E2E_ARTIFACT_DIR` | `test-results` | Where the HTML report, traces, and screenshots are written. |
| `E2E_START_MAT` | *(unset)* | If `1`, global-setup starts MAT itself; otherwise it assumes MAT is already up. |

#### Deployed mode (test an AWS-deployed instance)

The same specs can run against a deployed MAT behind the ALB → Cognito. Global
setup logs in through the Cognito Hosted UI once and reuses the session cookie:

```bash
cd engines/database/e2e
MAT_E2E_MODE=deployed \
MAT_E2E_BASE_URL=https://<your-mat-domain> \
MAT_E2E_USERNAME=<cognito-user> \
MAT_E2E_PASSWORD=<cognito-password> \
npm run test:e2e
```

In deployed mode, global-setup logs in via Cognito **and waits for the
`mat-database` engine to reach "Ready"** before any spec runs (a fresh deploy's
CloudFormation completion does not mean the app + engine are serving yet). The
wait defaults to 10 minutes; override with `MAT_E2E_ENGINE_READY_TIMEOUT_MS`.

#### Region note (Oracle vs SQL Server)

Oracle RDS orderable instance options are **region/account-specific**. Some
accounts have **no** orderable `oracle-ee` options in `us-east-1` (sizing then
fails) but do in `us-west-2`. The fixtures therefore pin **Oracle → `us-west-2`**
and **SQL Server → `us-east-1`** (per-engine constants `ORACLE_REGION` /
`SQLSERVER_REGION` in `fixtures/generate.mjs`; regenerate with
`node fixtures/generate.mjs`). If Oracle specs fail in the `sizing` phase, check
that the pinned region has Oracle orderability in your account.

#### Troubleshooting

- **`Executable doesn't exist … headless_shell`** or the FFmpeg download fails
  (restricted network): `--with-deps` needs `sudo`/network for the headless
  shell + FFmpeg. Install just the full browser
  (`npx playwright install chromium`) and point the config at it:
  ```bash
  PLAYWRIGHT_CHROMIUM_PATH=$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome \
    npm run test:e2e
  ```
  (Video is disabled in the config for the same reason; screenshots + traces are
  retained on failure under `MAT_E2E_ARTIFACT_DIR`.)
- **Upload/selector timeouts** usually mean the running engine serves an **old
  pilet** — rebuild + reload the engine (Prerequisite 2).
- **`MAT did not become reachable …`** — MAT isn't up at `MAT_E2E_BASE_URL`, or
  it's in direct (non-proxy) mode. Start it with `serve-local-proxy`.
- On failure, open the trace: `npx playwright show-trace <MAT_E2E_ARTIFACT_DIR>/output/**/trace.zip`.

## Project Structure

**API (`packages/api/`):**

- `src/server.ts` - Main server entry (bundled by rolldown)
- `src/router.ts` - tRPC router
- `src/init.ts` - tRPC initialization with middleware
- `src/db.ts` - SQLite database initialization
- `src/middleware/` - Logger, metrics, tracer, error middleware
- `src/routes/mat.ts` - MAT specification routes handler
- `rolldown.config.ts` - Rolldown bundler configuration
- `tsconfig.lib.json` - TypeScript compilation config

**MCP Server (`packages/mcp-server/`):**

- `src/index.ts` - MCP server entry (bundled by rolldown)
- `rolldown.config.ts` - Rolldown bundler configuration
- `tsconfig.lib.json` - TypeScript compilation config

**Pilet (`packages/pilet/`):**

- `src/index.tsx` - Pilet entry point
- `src/pages/TodosPage.tsx` - Todos management UI
- `index.html` - Vite entry HTML
- `vite.config.mts` - Vite configuration
- `tsconfig.lib.json` - TypeScript compilation config

## MCP Integration

The MCP server exposes tools for AI agents:

**Tools:**

- `list_todos` - List all todos (optionally filtered by completion status)
- `create_todo` - Create a new todo
- `update_todo` - Update an existing todo
- `delete_todo` - Delete a todo

**Resources:**

- `todos://all` - All todos
- `todos://completed` - Completed todos
- `todos://pending` - Pending todos

## MAT Platform Registration

To register this engine with MAT platform:

1. Build and push Docker image to registry
2. Access MAT Registry UI
3. Provide registration details:
   - Image: `mat-database:latest`
   - API Port: 3000
   - MCP Port: 3001

## Compliance Checklist

- [x] Containerized with Docker
- [x] Health and readiness endpoints
- [x] Metadata endpoint
- [x] OpenAPI specification
- [x] React + CloudScape UI
- [x] Piral Pilet packaging (Vite build)
- [x] Pilet served as static files
- [x] tRPC API with rolldown bundling
- [x] MCP server with rolldown bundling
- [x] File-based persistence (SQLite)
- [x] Volume mounting support
- [x] Standard error handling

## License

MIT
