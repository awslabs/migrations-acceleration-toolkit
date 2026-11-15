# mat

## Prerequisites

- Node 22+ https://nodejs.org/en/download
- PNPM `npm i -g pnpm`
- UV >0.5 https://docs.astral.sh/uv/getting-started/installation/
- Docker https://www.docker.com/
- Oracle Instant Client (required for Database Engine's Oracle Data Collector) - see [engines/database/README.md](engines/database/README.md#oracle-instant-client-required-for-oracle-data-collector) for download and setup instructions

### Set up Kiro API Key for Development

Ensure you have kiro-cli installed.

Set the `KIRO_API_KEY` environment variable with your API key (generated at [app.kiro.dev](https://app.kiro.dev)):

```
export KIRO_API_KEY=your-api-key-here
```

If deployed on AWS, enter your Kiro API key from Admin/System Admin/Credentials Management page.

## Common tasks

### Install

```
pnpm install
```

### Build all projects

```sh
pnpm nx run-many --target build --all
# or
pnpm build
```

### Lint (and fix) all projects

```sh
pnpm nx run-many --target lint --configuration=fix --all
# or
pnpm lint
```

### Running Locally and Working on MAT + Engines

Use the `serve-local` target to run a hot-reloading dev server for MAT's frontend and backend:

```sh
pnpm nx serve-local frontend --output-style=stream
```

or

```sh
pnpm dev
```

When you make changes to the `frontend`, `orchestrator`, `backend`, changes will take effect as soon as you save the file (so long as it compiles).

To iterate on engines in the `engines` directory, make your changes, then build the engine to ensure the latest docker image is available, eg:

```sh
pnpm nx build engine-core
```

Then in your MAT UI, either register or reload your engine, using the appropriate docker image name/version.

### Local Servers

Serve the frontend along with the backend, agent and mcp servers:

```sh
pnpm nx serve-local frontend
```

Run just frontend:

```sh
pnpm nx serve frontend
```

Run just backend:

```sh
pnpm nx serve backend
```

Run just migrations mcp server

```sh
pnpm nx migrations-serve mcp-servers
```

### Local Production Build (Docker)

Run the production Docker containers locally using the same images deployed to EC2:

```sh
pnpm nx serve @mat/infra
```

This builds all bundles, then starts the platform and kiro-agent containers via Docker Compose. Access the app at http://localhost:4200.

### Docs

Run a local docs server with hot-reload:

```sh
pnpm nx start docs
```

Build just the docs static site:

```sh
pnpm nx build docs
```

### Run arbitrary task

```sh
pnpm nx <target> <project-name>
# or
pnpm nx run <project-name>:<target>
```

## Test all projects (and update snapshots)

```sh
pnpm nx run-many --target test --all --update
```

These targets are either [inferred automatically](https://nx.dev/concepts/inferred-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) or defined in the `project.json` or `package.json` files.

[More about running tasks in the Nx docs &raquo;](https://nx.dev/features/run-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Keep TypeScript project references up to date

Nx automatically updates TypeScript [project references](https://www.typescriptlang.org/docs/handbook/project-references.html) in `tsconfig.json` files to ensure they remain accurate based on your project dependencies (`import` statements). This sync is automatically done when running tasks such as `build`, which require updated references to function correctly.

To manually trigger the process to sync the project graph dependencies information to the TypeScript project references, run the following command:

```sh
pnpm nx sync
```

You can enforce that the TypeScript project references are always in the correct state when running in CI by adding a step to your CI job configuration that runs the following command:

```sh
pnpm nx sync:check
```

[Learn more about nx sync](https://nx.dev/reference/nx-commands#sync)
