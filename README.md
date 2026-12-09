> ⚠️
> This toolkit is provided as a deployable solution for non-production usage. As such, it may not address all security considerations for your specific environment. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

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

For local-deployment hardware guidance (ARM/Graviton, Apple Silicon, 64 GB RAM), see [Prerequisites](docs/src/content/docs/deployment/prerequisites.mdx).

## Deploy to AWS

You can deploy MAT from your own computer or from an EC2 instance.

### From your computer

1. To install MAT dependencies, run:

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Run `./deploy.sh` to build and deploy MAT. This starts the deployment process, and you are asked to provide the following information:
    - **Hosted Zone ID**: Enter your hosted zone ID if you have set this up, else leave it blank.
    - **Hosted Zone Name**: Enter your hosted zone name if you have set this up, else leave it blank.
    - **Domain Name**: Enter your server name if you have set this up, else leave it blank.
    - **Cognito User Pool ID**: Enter your existing Amazon Cognito User Pool ID if you have an existing Amazon Cognito User Pool, else leave it blank.
    - **Cognito User Pool Domain**: Enter your existing Amazon Cognito User Pool Domain if you have an existing Amazon Cognito User Pool, else leave it blank.
    - **Instance Class of EC2 Instance t4g/m7g**: Enter to use current value t4g.
    - **Instance Size of EC2 Instance t4g large/xlarge/2xlarge**: Enter to use current value, large, or change to other instance sizes as required.
    - **Data storage for /data**: You can choose from **ebs** (default; brief maintenance page during deploys), or **efs** (zero-downtime deploys) (enter to use current value: ebs).
    - **EBS Volume Size for data storage in Gigabytes**: Enter to use current value 100
    - **Chat agent**: Choose from kiro (default; kiro-cli with a Kiro API key), or strands (Strands Agents on Amazon Bedrock via the instance role). Enter to use current value kiro.
    - **Bedrock model / inference profile id for the database engine AI features and the strands chat agent**: Enter to use current value of global.anthropic.claude-sonnet-4-5-20250929-v1:0.
    - **Admin User Email**: Type in an email address. You receive login details for the web UI via email.

   **Note: [Self-signed certificates]**
   If you haven't provided a public Amazon Route 53 Hosted Zone in this step, the deployment process automatically creates a self-signed certificate:
   
   - Generates a new certificate,
   - Imports the certificate within your [AWS Certificate Manager (ACM)](https://aws.amazon.com/certificate-manager)

3. Confirm the information provided is correct, and:
    - Select the Enter key to continue to build, or
    - Type **s** and select Enter key to skip the build process and start deployment.
     
   If successful:
    - MAT is deployed to your AWS account, and the web UI URL displays after the deployment is completed.
    - You receive the password through email. The password is temporary, and you must change it after the first sign in.  

### From an EC2 instance

If your computer cannot build MAT (ARM64 Graviton is required) or you prefer to deploy from the cloud, provision a bootstrapped EC2 instance (recommended: `t4g.large` ARM64 Graviton, Amazon Linux 2023, 200 GB disk, internet access, reachable through Systems Manager Session Manager), copy the source to it, run `deployment-ec2-setup.sh` to install dependencies, then run `./deploy.sh`, and follow the on-screen instructions.

### Chat agent (optional)

MAT ships two interchangeable chat agents: the default `kiro` agent (uses your Kiro API key) and a `strands` agent (runs on Amazon Bedrock using the EC2 instance role, no API key needed). 

Select `strands` with `-c chatAgent=strands` and, optionally, `-c chatModel=<bedrock-model-id>`.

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

Run individual services (`frontend`, `backend`, `mcp-servers`) or the full production Docker build locally with `pnpm nx serve @mat/infra` (app at
http://localhost:4200). To iterate on an engine, rebuild its image, for example `pnpm nx build engine-core`, then reload it in the MAT UI.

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
