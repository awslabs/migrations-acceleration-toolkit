# strands-agent

MAT chat agent on the **Strands Agents SDK** (TypeScript) with a **BYO / Amazon
Bedrock hosted LLM**. It is a drop-in alternative to
[`kiro-agent`](../kiro-agent/README.md): same tRPC API (`AppRouter` shape),
same WebSocket streaming contract, same MCP tools, same session storage —
packaged as a separate Docker image (`Dockerfile.strands-agent`). The package is
self-contained and does not modify or import `kiro-agent`; the frontend keeps
talking to port 8080 and cannot tell the two apart.

The harness-agnostic pieces (router, schemas, session persistence, UI-action
MCP server, MCP server discovery, system prompt) are copies of their kiro-agent
counterparts, so keep the two in step when the chat contract changes. The
Strands specific parts are:

- [`agent.ts`](./src/agent.ts) — `StrandsSessionManager` implements
  `ChatAgentBackend`. One prompt turn = one freshly built `Agent` whose
  conversation is restored from, and saved back to, a file session snapshot
  under `$MAT_DATA_DIR/chat/strands/<user>`. Building the agent per turn
  rediscovers the MCP servers on every prompt, so engines started
  mid-conversation become available on the next message.
- [`chat-user.ts`](./src/chat-user.ts) — who owns a transcript. Chat history
  (`chat/sessions/<user>/<sessionId>`) and Strands snapshots are stored per
  user so nobody can list or read someone else's conversations. The user key is
  the Cognito `sub` claim the ALB forwards; locally everything belongs to a
  single `local` user, and a deployed request without an identity is rejected.
  Sessions written before this layout (directly under `chat/sessions`) have no
  owner, are not listed for anyone, and can be deleted.
- [`event-mapper.ts`](./src/event-mapper.ts) — translates agent stream events
  (text deltas, completed `toolUseBlock`s, `toolResultEvent`s) into MAT
  `InvokeOutput` chunks.

Tooling is locked down for the headless flow: the agent has no built-in tools,
only the MAT platform / UI-action / engine MCP servers are registered. Each MCP
client is prefixed with its server name (`<server>_<tool>`) so tools of two
engines never collide; the chat surface renders them as `server/tool`.

## Configuration

| Variable             | Default                                            | Purpose                                                                               |
| -------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `MAT_CHAT_MODEL`     | `global.anthropic.claude-sonnet-4-5-20250929-v1:0` | Bedrock model / inference-profile id.                                                 |
| `AWS_REGION`         | —                                                  | Bedrock region. Credentials come from the usual AWS chain (env, instance role).       |
| `MAT_CHAT_MAX_TURNS` | `50`                                               | Cap on agentic tool-use turns per prompt.                                             |
| `MAT_DATA_DIR`       | —                                                  | Chat sessions (`chat/sessions/<user>`) and Strands snapshots (`chat/strands/<user>`). |

The instance role (or local credentials) needs `bedrock:InvokeModel` and
`bedrock:InvokeModelWithResponseStream` on the model / inference profile.

## Running locally

Start MAT with this agent instead of kiro-agent (proxy mode, app on port 9000):

```bash
pnpm dev:strands:proxy       # nx serve-local-proxy-strands frontend
# or the agent alone:
nx run @mat/strands-agent:serve
```

This starts the **tRPC server** on port `8080` (`/invocations`, WebSocket on
`/invocations/wss`) and the **MCP HTTP server** on port `8088`.

## Building

```bash
nx build @mat/strands-agent                     # lint, compile, test, bundle
pnpm nx bundle @mat/strands-agent               # dist/packages/strands-agent/bundle
docker build -f packages/infra/src/docker-image/Dockerfile.strands-agent \
  --build-context workspace=. packages/infra/src/docker-image -t mat-strands-agent
```

The Strands SDK is bundled with the agent; the Docker image only copies the
bundle.

## Deploying

`deploy.sh` asks which chat agent to run (`kiro` default, `strands`) and, for
`strands`, the Bedrock model id; the choice is stored in
`packages/infra/cdk.context.json` (`chatAgent`, `chatModel`). Both images are
always built and pushed to ECR; the EC2 user-data runs the selected one.

## Running unit tests

```bash
nx test @mat/strands-agent
```
