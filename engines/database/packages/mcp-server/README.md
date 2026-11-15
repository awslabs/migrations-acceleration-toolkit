# Database Migration MCP Server

MCP (Model Context Protocol) server for the MAT Database Engine, providing AI agent integration for todo management.

## Build

The MCP server is built using a two-step pipeline:

1. **Compile**: `tsc --build tsconfig.lib.json` — Type checking and JS emit
2. **Bundle**: `rolldown -c rolldown.config.ts` — Single-file CJS bundle to `../../dist/mcp-server/bundle/index.js`

```bash
# From the packages/mcp-server directory:
npm run build

# Or from the engine root:
npm run build --workspace=packages/mcp-server
```

## Usage

### Development (with hot reload)

```bash
npm run dev
```

### Run Built Bundle

```bash
npm start
```

### With AI Agent (Claude Desktop)

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "database-migration": {
      "command": "node",
      "args": ["/path/to/engines/database/dist/mcp-server/bundle/index.js"],
      "env": {
        "TODO_DB_PATH": "/path/to/data/todos.db"
      }
    }
  }
}
```

### With Docker

The MCP server runs automatically inside the Docker container on port 3001 alongside the API server.

```bash
# From the engine root:
npm run build
npm run docker:build
npm run docker:run
```

### MCP Inspector

```bash
npm run inspect
```

## Available Tools

### list_todos
List all todos, optionally filtered by completion status.

**Arguments:**
- `completed` (boolean, optional) - Filter by completion status

**Example prompts:**
- "Show me all my todos"
- "List completed todos"
- "What pending tasks do I have?"

### create_todo
Create a new todo.

**Arguments:**
- `title` (string, required) - Todo title
- `description` (string, optional) - Todo description

**Example prompts:**
- "Create a todo to buy milk"
- "Add a task: finish the report by Friday"

### update_todo
Update an existing todo.

**Arguments:**
- `id` (string, required) - Todo ID
- `title` (string, optional) - New title
- `description` (string, optional) - New description
- `completed` (boolean, optional) - Completion status

**Example prompts:**
- "Mark todo {id} as complete"
- "Update the title of todo {id} to 'Buy groceries'"

### delete_todo
Delete a todo.

**Arguments:**
- `id` (string, required) - Todo ID

**Example prompts:**
- "Delete todo {id}"
- "Remove the task about buying milk"

## Available Resources

### todos://all
All todos in the database.

### todos://completed
Only completed todos.

### todos://pending
Only pending (incomplete) todos.

## Example AI Interactions

**User:** "What are my pending tasks?"

**AI:** *Uses `list_todos` tool with `completed: false`*

**User:** "Create a todo to call the dentist"

**AI:** *Uses `create_todo` tool with `title: "Call the dentist"`*

**User:** "Mark the first todo as done"

**AI:** *Uses `update_todo` tool with `completed: true`*

**User:** "Delete all completed todos"

**AI:** *Uses `list_todos` to get completed, then `delete_todo` for each*

## Database

The MCP server uses the same SQLite database as the API server. Set `TODO_DB_PATH` to point to the same database file to keep them in sync.

Default: `./data/todos.db`

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `TODO_DB_PATH` | `./data/todos.db` | Path to SQLite database |
| `MCP_PORT` | `3001` | HTTP port for the MCP server |
