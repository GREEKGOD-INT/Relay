import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { getSchedule } from "./schedule.js";

serveStdio(() => {
  const server = new McpServer({ name: "relay-schedule", version: "0.1.0" });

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
        const events = getSchedule(date);
        return {
          content: [
            { type: "text", text: JSON.stringify({ date, events }, null, 2) },
          ],
        };
      } catch (error) {
        // A failed tool call is reported as an error result, not as success.
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    }
  );

  return server;
});

// stdout is reserved for protocol messages, so log to stderr only.
console.error("Relay schedule MCP server running on stdio");