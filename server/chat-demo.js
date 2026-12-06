

// Tries the AI workflow from the terminal, no browser needed.
//   node chat-demo.js "What is on my schedule for tomorrow?"
import "./config.js";
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { runChat } from "./ai.js";
import { getMcp, closeMcp } from "./mcpClient.js";

const message = process.argv.slice(2).join(" ").trim();
if (!message) {
  console.log('Usage: node chat-demo.js "your request"');
  process.exit(1);
}

try {
  const ai = new GoogleGenAI({ apiKey: getApiKey() });
  const result = await runChat({ message, ai, mcp: await getMcp(), model: MODEL });

  for (const entry of result.trace) {
    console.log(
      `[step ${entry.step}] model proposed: ${entry.proposed.tool}(${JSON.stringify(entry.proposed.args)})`
    );
    console.log(`          tool ${entry.result.status}: ${entry.result.output}`);
  }
  console.log("\nRelay:", result.reply);
} catch (error) {
  console.error("Error:", error.message);
  process.exitCode = 1;
} finally {
  await closeMcp();
}