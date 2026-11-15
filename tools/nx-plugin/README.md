# @mat/nx-plugin

Custom Nx plugin for scaffolding MAT engines.

## Generators

### `ts#engine`

Scaffolds a complete MAT engine with four sub-packages:

- **api** — tRPC API server with MAT spec routes, OpenAPI generation, and WebSocket support
- **pilet** — Piral micro-frontend with Cloudscape UI components
- **mcp-server** — MCP server with STDIO and HTTP transports
- **engine** — Dockerfile and startup script for containerised deployment

Each engine comes with four placeholder tasks:

| Task          | Type  | Description                                                                  |
| ------------- | ----- | ---------------------------------------------------------------------------- |
| `compute`     | sync  | Multiplies two numbers                                                       |
| `discover`    | user  | Asks the operator for a count, then emits that many sample entities          |
| `processTask` | async | Waits for a duration, then calls back                                        |
| `review`      | user  | Approve/reject with a message (rejection routes through a boundary error)    |

…and two sample workflows:

| Workflow              | Type                | Shape                                                                           |
| --------------------- | ------------------- | ------------------------------------------------------------------------------- |
| `sample`              | `workflow`          | `compute → review → processTask` — a one-shot demo of all three task types      |
| `migration-sample`    | `migration-workflow`| `assessment` (`discover`) + `execution` (`processTask → review`, with retry)    |

## Usage

### Prerequisites

First build the plugin package in this repo (mat):

```bash
pnpm nx package nx-plugin
```

Then, cd to a directory you'd like to create your engine workspace in and run:

```bash
pnpm create @aws/nx-workspace@0.118.0 my-workspace --no-interactive
```

### Link @mat/nx-plugin

In your new workspace, run:

```
pnpm link /path/to/mat/dist/tools/nx-plugin/package
```

Replacing `/path/to/mat` with the path to this repo on your machine.

### Run the generator

Then run the generator to scaffold your engine.

```bash
pnpm nx g @mat/nx-plugin:ts#engine --name=my-engine
```

You can add as many engines to your workspace as you like, disambiguated by name.

### Options

| Option      | Required | Default    | Description                                       |
| ----------- | -------- | ---------- | ------------------------------------------------- |
| `name`      | yes      | —          | Engine name in kebab-case (e.g. `analytics`)      |
| `directory` | no       | `packages` | Parent directory for sub-packages                 |

### Generated structure

```
packages/engine-my-engine/
├── README.md
├── api/              # tRPC API server
│   ├── src/
│   │   ├── server.ts          # HTTP + WebSocket server
│   │   ├── router.ts          # tRPC router
│   │   ├── routes/mat.ts      # MAT spec endpoints
│   │   ├── procedures/        # compute, discover, process, review (each with co-located zod schemas)
│   │   ├── middleware/        # Logger, tracer, metrics, error
│   │   ├── client/            # Typed tRPC client factory
│   │   └── workflows/         # sample-* + migration-sample-* (paired assessment + execution BPMNs)
│   ├── rolldown.config.ts
│   └── project.json
├── pilet/            # Piral micro-frontend
│   ├── src/
│   │   ├── main.tsx           # Extension registrations
│   │   ├── compute.tsx        # Sync task UI
│   │   ├── discover.tsx       # User task UI (entity count picker)
│   │   ├── process.tsx        # Async task UI (progress bar)
│   │   └── review.tsx         # User task UI (approve/reject)
│   ├── package.json
│   └── project.json
├── mcp-server/       # MCP server
│   ├── src/mcp-server/
│   │   ├── server.ts          # MCP server factory
│   │   ├── tools/compute.ts   # Multiply tool
│   │   ├── http.ts            # HTTP transport (listens on MCP_PORT, default 3001)
│   │   └── stdio.ts           # STDIO transport
│   ├── rolldown.config.ts
│   └── project.json
└── engine/           # Docker container
    ├── Dockerfile            # Tags the image as mat-engines-<name>:latest (discoverable by MAT)
    ├── start.sh
    └── project.json
```

Consult the vended `README.md` for instructions to build and test your engine.

## Implementation notes

The generator composes `tsTrpcApiGenerator`, `tsProjectGenerator`, and `tsMcpServerGenerator` from `@aws/nx-plugin/sdk/ts` as the base scaffolding, then:

1. Removes the infrastructure that `@aws/nx-plugin` vends.
2. Drops SDK-vended files we don't use (`handler.ts`, `local-server.ts`, the `echo` procedure, the `divide` MCP tool, the entire `schema/` directory).
3. Patches SDK project configs and source code:
   - Programmatic config edits via `@nx/devkit` (`updateProjectConfiguration`, etc.) for project.json.
   - AST-aware code rewrites via [GritQL](https://docs.grit.io/) (using `@aws/nx-plugin/sdk/utils/ast`'s `applyGritQL`) for source files — e.g. swapping the `divide` tool for `compute`, switching the MCP server to listen on `MCP_PORT`, and rewriting the API's `src/index.ts` re-exports.
4. Overlays engine-specific templates from `src/ts-engine/files/` for the bits that don't already exist.

## Testing the generator

```bash
pnpm nx test @mat/nx-plugin
```

The vitest config sets `GRIT_GLOBAL_DIR` to a real temp directory before tests run — GritQL needs a writable cache for its standard library.
