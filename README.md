# Migrations Acceleration Toolkit (MAT)

The Migrations Acceleration Toolkit (MAT) is a self-service platform that helps you plan, design, orchestrate, and run AWS migrations. MAT uses a plugin-based architecture of migration *engines* to handle mixed workloads.

The toolkit combines generative AI, migration knowledge, and AWS best practices into a single web experience.

For the full documentation, refer to the [MAT technical documentation](https://awslabs.github.io/migrations-acceleration-toolkit/).

## Repository layout

This is an Nx monorepo managed with pnpm.

| Path | Contents |
|------|----------|
| `packages/` | The platform: `frontend`, `backend`, `orchestrator`, `mcp-servers`, `kiro-agent`, `strands-agent`, `infra` (CDK), `common`, `e2e` |
| `engines/` | Migration engines: `core` and `database` |
| `docs/` | Astro-based documentation site |
| `scripts/`, `tools/` | Build and deployment helpers |

## Prerequisites

- [Node.js >= 22](https://nodejs.org/en/download) (NVM recommended)
- [pnpm >= 10](https://pnpm.io/installation): `npm install -g pnpm`
- [Python 3.12](https://www.python.org/downloads/)
- [uv](https://docs.astral.sh/uv/#installation) Python package manager
- [Docker](https://docs.docker.com/get-started/get-docker/) (or a drop-in such as Podman, Rancher, or Colima)
- A [CDK-bootstrapped AWS account](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html)
- A [Kiro](https://kiro.dev/) subscription and an API key from https://app.kiro.dev
- Oracle Instant Client, required by the database engine's Oracle data collector.
  See [engines/database/README.md](engines/database/README.md#oracle-instant-client-required-for-oracle-data-collector).

For local-deployment hardware guidance (ARM/Graviton, Apple Silicon, 64 GB RAM),
see [Prerequisites](docs/src/content/docs/deployment/prerequisites.mdx).

## Install and build

```sh
pnpm install
pnpm build          # or: pnpm nx run-many --target build --all
pnpm lint           # or: pnpm nx run-many --target lint --configuration=fix --all
```

## Run locally

Hot-reloading dev server for MAT's frontend and backend:

```sh
pnpm dev            # or: pnpm nx serve-local frontend --output-style=stream
```

Run individual services (`frontend`, `backend`, `mcp-servers`) or the full
production Docker build locally with `pnpm nx serve @mat/infra` (app at
http://localhost:4200). To iterate on an engine, rebuild its image, for example
`pnpm nx build engine-core`, then reload it in the MAT UI.

## Deploy to AWS

You can deploy MAT from your own computer or from an EC2 instance. Refer to the [docs/deployment](docs/src/content/docs/deployment/) section for more information.

### From your computer

1. Build the Docker images:

   ```sh
   pnpm install --frozen-lockfile
   uv sync --frozen
   pnpm nx run-many -t bundle --all --output-style=stream
   cd engines/database && npm ci && npm run compile && npm run bundle && cd -
   ```

2. Deploy the infrastructure (takes about 20 to 30 minutes):

   ```sh
   pnpm exec nx deploy @mat/infra --all \
     -c adminUserEmail=<your-admin-user-email> \
     -c domainNamePrefix=mat \
     -c hostedZoneName=<your-route53-hosted-zone-name> \
     -c hostedZoneId=<your-route53-hosted-zone-id>
   ```

3. In AWS Secrets Manager, set your Kiro API key in the secret named
   `mat/kiro-cli-credentials`.

You receive temporary web UI login details at the admin email address.

### From an EC2 instance

If your computer cannot build MAT (ARM64 Graviton is required) or you prefer to deploy from the cloud, provision a bootstrapped EC2 instance (recommended: `t4g.large` ARM64 Graviton, Amazon Linux 2023, 200 GB disk, internet access,
reachable through Systems Manager Session Manager), copy the source to it, run `deployment-ec2-setup.sh` to install dependencies, then run `./deploy.sh`. 
For instructions, refer to the [Deploy from an EC2 instance](docs/src/content/docs/deployment/deploy-ec2instance.mdx) page.

### Chat agent (optional)

MAT ships two interchangeable chat agents: the default `kiro` agent (uses your Kiro API key) and a `strands` agent (runs on Amazon Bedrock using the EC2 instance role, no API key needed). 

Select `strands` with `-c chatAgent=strands` and, optionally, `-c chatModel=<bedrock-model-id>`.

## Docs

```sh
pnpm nx start docs      # local docs server with hot reload
pnpm nx build docs      # build the static docs site
```

## Test

```sh
pnpm nx run-many --target test --all --update
```

## Nx tasks and project references

Run any target with `pnpm nx <target> <project>` or `pnpm nx run <project>:<target>`.

Nx keeps TypeScript [project references](https://www.typescriptlang.org/docs/handbook/project-references.html) in sync during tasks like `build`; run `pnpm nx sync` to sync manually, or `pnpm nx sync:check` in CI.
