# Relay

Relay is a conversational AI action coordinator. You type (or speak) a request,
and Relay reads a schedule, proposes tasks, and saves them **only after you
approve**. It never claims an action happened unless a tool confirmed it.

Example: *"Help me prepare for my presentation on 2026-12-07 and save a task for it."*
Relay reads the sample schedule, proposes a task, waits for your Approve or
Reject, and then reports what the tool actually did.

## Screenshots

<!-- Save your screenshot as docs/chat-page.png, then keep this line. Delete the section if you have no image. -->
![Relay chat page](docs/chat-page.png)

## What it does

- **Chat page** (React) with message bubbles, a loading state, and an expandable
  action trace showing what the model proposed and what each tool returned.
- **Approval before writes.** Reading the schedule or the task list runs at once.
  Saving a task shows a plan card with Approve and Reject buttons.
- **Saved tasks** in a SQLite database, shown in a side panel.
- **Conversation memory**, so follow-up questions work ("what time does the first one start?").
- **Honest failures.** Failed, timed-out and rejected actions are always stated in
  the reply, whatever wording the model chooses.
- **Optional voice input** in Chrome and Edge (the Speak button).

## How it works

```mermaid
flowchart LR
  B["Browser: React chat page"] -->|"POST /chat, POST /chat/confirm, GET /tasks"| S["Express server"]
  S -->|"function calling"| G["Gemini API"]
  S -->|"MCP over stdio"| M["MCP server (tools)"]
  M --> D[("SQLite: Task, ActionLog")]
  M --> C["Sample schedule data"]
```

1. The page sends your message to the Express server.
2. The server asks Gemini what to do, giving it the three tools exposed by the MCP server.
3. When Gemini asks for a tool, the server runs it **through MCP**. The server never touches the database directly.
4. Read tools (`get_schedule`, `get_next_actions`) run immediately. Any other tool (`create_task`) pauses and returns a plan.
5. You approve or reject the plan. Only then does the tool run, and the result goes back to Gemini for the final answer.

| Tool | What it does | Needs approval |
| --- | --- | --- |
| `get_schedule(date)` | Returns sample events for a date (`YYYY-MM-DD`) | No |
| `get_next_actions(limit)` | Lists open tasks, by due date then priority | No |
| `create_task(title, dueDate?, priority?)` | Saves a task and logs it in `ActionLog` | **Yes** |

## Safety rules

- Tools not on the read-only list need approval by default.
- Missing details (such as a task title) make Relay ask instead of guess.
- Each Gemini call has a 45 second limit and each tool call 10 seconds. A tool
  that times out is reported as "outcome unknown", never as a success.
- A plan can be approved only once. A new message cancels a plan that is still waiting.
- Temporary Gemini errors (503, 429) are retried twice, then reported.
- The trace is the source of truth: it comes from real tool results, not from the model's wording.

## Requirements

- Node.js 24 or newer (the built-in `node:sqlite` module is used)
- Git
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey)

## Setup

Run each step from the folder shown.

```bash
git clone https://github.com/GREEKGOD-INT/Relay.git
cd Relay
```

**1. Tool server**

```bash
cd mcp-server
npm install
npm test
npm run seed        # optional: adds five demo tasks if the database is empty
```

**2. Express server**

```bash
cd ../server
npm install
```

Create `server/.env` from the example, then paste your key into it:

```bash
# macOS / Linux
cp .env.example .env
# Windows (Command Prompt or PowerShell)
copy .env.example .env
```

```
GEMINI_API_KEY=your-key-here
GEMINI_MODEL=gemini-3.5-flash-lite
```

Never commit `.env`; it is already in `.gitignore`.

```bash
npm test
```

**3. Chat page**

```bash
cd ../client
npm install
```

## Run it

Use two terminals. The MCP server starts automatically from the Express server,
so there is nothing else to launch.

```bash
# terminal 1
cd server
npm start           # http://localhost:3001

# terminal 2
cd client
npm run dev         # http://localhost:5173
```

Open http://localhost:5173 and try:

- `What's next?`
- `What is on my schedule for 2026-12-07?`
- `Save a task called Review slides, due 2026-12-08, high priority` (then click Approve)

You can also use Relay from the terminal, with a y/n prompt for approval:

```bash
cd server
node chat-demo.js "Help me prepare for my presentation on 2026-12-07 and save a task for it"
```

## Demo data

```bash
cd mcp-server
npm run seed                # adds demo tasks only if there are none
npm run seed -- --reset     # DELETES all tasks and starts from the demo data
```

Demo tasks are dated relative to today, so a demo always looks current.

## Configuration

Set these in `server/.env` or in the environment.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | none (required) | Your Gemini API key |
| `GEMINI_MODEL` | `gemini-3.8-flash` | Model name. If a model is busy or slow, try `gemini-3.5-flash-lite` |
| `PORT` | `3001` | Port of the Express server |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Origin allowed by CORS |
| `RELAY_DB_PATH` | `mcp-server/data/relay.db` | Location of the SQLite file |

## API

| Route | Body | Answer |
| --- | --- | --- |
| `GET /health` | none | `{ status: "ok", ... }` |
| `GET /tasks` | none | `{ count, tasks }` |
| `POST /chat` | `{ message, conversationId? }` | `{ conversationId, reply, trace, outcome, plan? }` |
| `POST /chat/confirm` | `{ planId, approved }` | Same shape as `/chat` |

Errors are JSON: `400` for bad input, `404` for an unknown or already used plan,
`413` for a body that is too large, and `502` when Gemini or the tool server fails.

## Tests

```bash
cd mcp-server && npm test     # tools, database, demo seed
cd server && npm test         # AI loop, safety rules, routes, failure cases
```

The server tests use a fake Gemini and a fake tool server, so they need no API key.

## Project layout

```
Relay/
  client/       React chat page (Vite)
  server/       Express server: routes, AI loop, plans, conversations
  mcp-server/   MCP tools: get_schedule, create_task, get_next_actions, SQLite
  TASKS.md      Task board
```

## Known limitations

- The schedule is sample data. Relay cannot read or edit a real calendar, send
  reminders, or email anyone, and it says so when asked.
- Pending plans and conversation memory live in the server's memory and are
  lost when it restarts.
- A plan is approved or rejected as a whole, not action by action.
- A timed-out tool call is abandoned, not cancelled, so its outcome can be unknown.
- Which tool the model picks can vary between models and runs.
- Voice input uses the browser's speech service, which receives the audio.
  It works in Chrome and Edge, and Edge may need Windows' online speech setting turned on.
- There is no login. **Do not expose the server to the internet**, because anyone
  who can reach it can spend your Gemini key.

## License

MIT. See [LICENSE](LICENSE).