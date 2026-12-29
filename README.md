# Relay

A conversational AI action coordinator. Relay turns natural-language requests
into tool calls, and only reports an action as done when the tool confirms it.

## Status
Week 1: server health endpoint and minimal React page.

## Requirements
- Node.js 20+
- Git

## Setup
1. Server:
```bash
   cd server
   npm install
   npm start
```
   Runs on http://localhost:3001 (check /health).
2. Client (new terminal):
```bash
   cd client
   npm install
   npm run dev
```
   Opens on http://localhost:5173.

## Project layout
- `server/` Express API
- `client/` React (Vite) UI

## MVP scope

**What Relay does**
- Takes a natural-language request such as "Help me prepare for my presentation tomorrow".
- Reads a sample schedule through a `get_schedule(date)` tool.
- Proposes preparation tasks and, after user confirmation, saves them to SQLite.
- Answers follow-up questions using the saved task state.
- Shows an action trace that separates proposed actions from completed ones.

**What Relay does not do (yet)**
- No real calendar, email or reminder integrations. All data is sample data.
- No user accounts or multi-user support.
- No claim that an action happened unless the connected tool confirms it.
- Voice input only if the text workflow is reliable.

**Success looks like**
A stranger can clone the repo, follow the README, and run a demo where Relay plans, asks for confirmation, acts through tools, and reports failures honestly.

## MCP server (Week 2)

The `mcp-server` folder holds Relay's first tool, `get_schedule(date)`, which
returns sample calendar events for a date in `YYYY-MM-DD` format.

```bash
cd mcp-server
npm install
npm test     # runs the direct tool tests
npm start    # starts the MCP server on stdio and waits for a client
```

A client calls the tool with a `tools/call` request:

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call",
 "params":{"name":"get_schedule","arguments":{"date":"2026-12-07"}}}
```

Valid dates return sample events. Invalid dates, such as `2026-02-30`, return
an error result.

### Tasks and persistence (Week 3)

Relay now has three tools: `get_schedule`, `create_task` and `get_next_actions`.
Tasks are stored in a SQLite file at `mcp-server/data/relay.db` (created
automatically, not committed to Git). Every `create_task` call is recorded in
the `ActionLog` table as `confirmed` or `failed`.

Try the task functions without an MCP client:

```bash
cd mcp-server
node demo.js create "Prepare slides" 2026-12-08 high
node demo.js next
```

Requires Node 24 or newer, which includes the built-in `node:sqlite` module.

### AI connection (Week 4)

The server's `/chat` route sends a request to Gemini, which can call the three
MCP tools. The response contains the model's reply and an action trace that
separates what the model proposed from what each tool confirmed. Temporary
Gemini errors (503 and 429) are retried twice before the error is reported.

Setup: create `server/.env` (never commit it) with:

```
GEMINI_API_KEY=your-key
GEMINI_MODEL=gemini-3.5-flash-lite
```

Try it without the browser:

```bash
cd server
npm install
npm test
node chat-demo.js "What is on my schedule for 2026-12-07?"
```

### Safety and confirmation (Week 5)

Relay reads freely but never writes without approval. `get_schedule` and
`get_next_actions` run immediately. Anything else, such as `create_task`, pauses
and shows a plan first. Nothing is saved until you approve it.

- Terminal: `node chat-demo.js "..."` asks `Approve? (y/n)` before saving.
- HTTP: `POST /chat` may return a `plan` with a `planId`. Send
  `POST /chat/confirm` with `{ "planId": "...", "approved": true }` to run it,
  or `false` to reject it.
- Missing details (such as a task title) make Relay ask, not guess.
- Each Gemini call has a 45 second limit and each tool call 10 seconds. A tool
  that times out is reported as "outcome unknown", never as a success.
- Final replies always note failed, timed-out or rejected actions.

Known limits: pending plans are kept in memory and lost on restart, and a plan
is approved or rejected as a whole.

### Chat interface (Week 6)

Start the server (`cd server`, `npm start`) and the page (`cd client`,
`npm run dev`), then open http://localhost:5173.

- Chat bubbles, a loading state, and an expandable action trace under each
  answer showing what the model proposed and what each tool returned.
- Plan cards with Approve and Reject buttons. Nothing is saved until you approve.
- A saved-tasks panel (from `GET /tasks`) that refreshes after every answer.
- Conversation memory: follow-up questions work within a conversation. Memory
  is kept in the server's RAM and is lost when the server restarts.
- Optional voice input (Speak button) in Chrome and Edge. Spoken words go into
  the text box for you to check; nothing is sent until you press Send.
  Browsers send the audio to their own speech service.