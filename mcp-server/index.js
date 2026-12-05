import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { getSchedule } from "./schedule.js";
import { openDb } from "./db.js";
import { createTask, getNextActions } from "./tasks.js";

const db = openDb();

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

// A failed tool call is reported as an error result, never as success.
function fail(error) {
  return { isError: true, content: [{ type: "text", text: error.message }] };
}

serveStdio(() => {
  const server = new McpServer({ name: "relay-schedule", version: "0.2.0" });

  server.registerTool(
    "get_schedule",
    {
      title: "Get schedule",
      description:
        "Returns sample calendar events for a date (YYYY-MM-DD). Sample data only.",
      inputSchema: z.object({
        date: z.string().describe("Date in YYYY-MM-DD format, e.g. 2026-12-06"),
      }),
    },
    async ({ date }) => {
      try {
        return ok({ date, events: getSchedule(date) });
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description: "Saves a new task to the database and returns the saved task.",
      inputSchema: z.object({
        title: z.string().describe("What needs to be done (1 to 200 characters)"),
        dueDate: z.string().optional().describe("Due date as YYYY-MM-DD"),
        priority: z.enum(["low", "medium", "high"]).optional().describe("Defaults to medium"),
      }),
    },
    async ({ title, dueDate, priority }) => {
      try {
        return ok({ task: createTask(db, { title, dueDate, priority }) });
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "get_next_actions",
    {
      title: "Get next actions",
      description:
        "Returns open tasks ordered by due date, then priority. Defaults to 5 tasks.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional().describe("How many tasks to return"),
      }),
    },
    async ({ limit }) => {
      try {
        const tasks = getNextActions(db, { limit });
        return ok({ count: tasks.length, tasks });
      } catch (error) {
        return fail(error);
      }
    }
  );

  return server;
});

// stdout is reserved for protocol messages, so log to stderr only.
console.error("Relay MCP server running on stdio");