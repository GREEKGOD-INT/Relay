import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { fileURLToPath } from "node:url";

const MCP_ENTRY = fileURLToPath(new URL("../mcp-server/index.js", import.meta.url));

let connecting = null;
let client = null;

// Starts the MCP server as a child process once and reuses the connection.
export function getMcp() {
  if (!connecting) {
    connecting = (async () => {
      const mcp = new Client({ name: "relay-server", version: "0.1.0" });
      const transport = new StdioClientTransport({
        command: process.execPath, // the same Node that runs this server
        args: [MCP_ENTRY],
      });
      await mcp.connect(transport);
      client = mcp;
      return mcp;
    })().catch((error) => {
      connecting = null;
      throw error;
    });
  }
  return connecting;
}

export async function closeMcp() {
  const current = client;
  client = null;
  connecting = null;
  if (current) await current.close();
}