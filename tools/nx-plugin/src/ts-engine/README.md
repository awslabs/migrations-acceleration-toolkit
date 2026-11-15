# ts#engine

Scaffolds a complete MAT engine with tRPC API, Piral pilet, MCP server, and Docker container.

## Usage

```bash
pnpm nx g @mat/nx-plugin:ts#engine --name=<name>
```

## Options

| Option | Required | Default | Description |
|--------|----------|---------|-------------|
| `name` | yes | — | Engine name in kebab-case |
| `directory` | no | `packages` | Parent directory for sub-packages |

## What it generates

Four sub-packages under `<directory>/engine-<name>/`:

- **api/** — tRPC server with MAT spec routes, 3 placeholder tasks (compute, processTask, review), OpenAPI generation, and WebSocket support
- **pilet/** — Piral micro-frontend with Cloudscape components for each task
- **mcp-server/** — MCP server with STDIO/HTTP transports and a compute tool
- **engine/** — Dockerfile and startup script

## Customisation

After scaffolding, add your own tasks by:

1. Creating a new schema in `api/src/schema/`
2. Implementing the procedure in `api/src/procedures/`
3. Adding it to `api/src/router.ts`
4. Registering the task in `api/src/routes/mat.ts`
5. Creating a pilet component in `pilet/src/`
6. Registering the extension in `pilet/src/main.tsx`
