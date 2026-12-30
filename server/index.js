import "./config.js"; // loads server/.env first
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { getMcp, closeMcp } from "./mcpClient.js";
import { createApp } from "./app.js";

const PORT = process.env.PORT || 3001;

let ai = null;
function getAi() {
  ai ??= new GoogleGenAI({ apiKey: getApiKey() });
  return ai;
}

const app = createApp({
  getAi,
  getMcp,
  closeMcp,
  model: MODEL,
  clientOrigin: process.env.CLIENT_ORIGIN || "http://localhost:5173",
});

app.listen(PORT, () => {
  console.log(`Relay server listening on http://localhost:${PORT}`);
});

process.on("SIGINT", async () => {
  await closeMcp().catch(() => {});
  process.exit(0);
});