import "./config.js"; // loads server/.env first
import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { runChat } from "./ai.js";
import { getMcp, closeMcp } from "./mcpClient.js";

const app = express();
const PORT = process.env.PORT || 3001;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || "http://localhost:5173";

app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json());

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "relay-server",
    time: new Date().toISOString(),
  });
});

let ai = null;
function getAi() {
  ai ??= new GoogleGenAI({ apiKey: getApiKey() });
  return ai;
}

app.post("/chat", async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== "string" || message.trim().length === 0 || message.length > 2000) {
    return res
      .status(400)
      .json({ error: "message must be a string of 1 to 2000 characters." });
  }

  try {
    const result = await runChat({
      message: message.trim(),
      ai: getAi(),
      mcp: await getMcp(),
      model: MODEL,
    });
    res.json(result);
  } catch (error) {
    console.error("Chat failed:", error);
    await closeMcp().catch(() => {}); // reconnect fresh on the next request
    res.status(502).json({ error: `Chat failed: ${error.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`Relay server listening on http://localhost:${PORT}`);
});

process.on("SIGINT", async () => {
  await closeMcp().catch(() => {});
  process.exit(0);
});