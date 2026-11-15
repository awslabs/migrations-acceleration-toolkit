# kiro-agent

Kiro CLI-powered chat agent with tRPC API and MCP server.

The agent talks to the Kiro CLI over the [Agent Client Protocol
(ACP)](https://agentclientprotocol.com) — a JSON-RPC 2.0 protocol spoken over
stdio between a "client" (this package) and a coding-agent subprocess
(`kiro-cli acp`). Each MAT chat session owns one long-lived `kiro-cli acp`
process wrapped in a `ClientSideConnection` from `@agentclientprotocol/sdk`.
The ACP `session/update` notification stream (message chunks, tool calls, tool
results) is translated directly into MAT's structured `InvokeOutput` chunks in
[`acp-client.ts`](./src/acp-client.ts).

Requires a Kiro CLI with the `acp` subcommand (>= 2.11.0).

## Setup

### Agent Configuration

The kiro-cli needs to find the `chat-agent` configuration. Copy it to the global agents directory:

```bash
cp chat-agent.json ~/.kiro/agents/chat-agent.json
```

This only needs to be done once (and again if the config changes).

## Running locally

Start the kiro agent tRPC server and MCP HTTP server:

```bash
nx run @mat/kiro-agent:serve
```

This starts:
- **tRPC server** on port `8080` — handles chat invocations via WebSocket subscriptions
- **MCP HTTP server** on port `8088` — provides tools to the kiro-cli (e.g. `registerEngines`)

### MCP Inspector

To inspect the MCP server tools interactively:

```bash
nx run @mat/kiro-agent:mcp-inspect
```

## Building

```bash
nx build @mat/kiro-agent
```

## Running unit tests

```bash
nx test @mat/kiro-agent
```
