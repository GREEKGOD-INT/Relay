// Tries the AI workflow from the terminal, no browser needed.
//   node chat-demo.js "Help me prepare for my presentation on 2026-12-07 and save a task"
// Saving anything asks for your approval first (type y or n).
import "./config.js";
import { createInterface } from "node:readline/promises";
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { runChat, resumeChat } from "./ai.js";
import { getMcp, closeMcp } from "./mcpClient.js";

const message = process.argv.slice(2).join(" ").trim();
if (!message) {
  console.log('Usage: node chat-demo.js "your request"');
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });

try {
  const ai = new GoogleGenAI({ apiKey: getApiKey() });
  const mcp = await getMcp();
  let result = await runChat({ message, ai, mcp, model: MODEL });

  while (result.pending) {
    console.log(`\n${result.reply}`);
    const answer = (await rl.question("Approve? (y/n) ")).trim().toLowerCase();
    const approved = answer === "y" || answer === "yes";
    result = await resumeChat({ pending: result.pending, approved, ai, mcp, model: MODEL });
  }

  console.log("\nAction trace:");
  for (const entry of result.trace) {
    console.log(
      `[${entry.id}] model proposed: ${entry.proposed.tool}(${JSON.stringify(entry.proposed.args)})`
    );
    console.log(`     result: ${entry.result.status}: ${entry.result.output}`);
  }
  console.log("\nRelay:", result.reply);
} catch (error) {
  console.error("Error:", error.message);
  process.exitCode = 1;
} finally {
  rl.close();
  await closeMcp();
}