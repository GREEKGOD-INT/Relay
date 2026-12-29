import "./config.js"; // loads server/.env first
import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { runChat, resumeChat } from "./ai.js";
import { createPlanStore } from "./plans.js";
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

const plans = createPlanStore();

// Sends the result to the client. The paused conversation stays on the server;
// the client only gets a planId to approve or reject it.
function toResponse(result) {
  const { pending, ...rest } = result;
  if (!pending) return rest;
  return { ...rest, plan: { planId: plans.add(pending), ...rest.plan } };
}

async function handle(res, work) {
  try {
    res.json(toResponse(await work()));
  } catch (error) {
    console.error("Chat failed:", error);
    await closeMcp().catch(() => {}); // reconnect fresh on the next request
    res.status(502).json({ error: `Chat failed: ${error.message}` });
  }
}

app.post("/chat", async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== "string" || message.trim().length === 0 || message.length > 2000) {
    return res
      .status(400)
      .json({ error: "message must be a string of 1 to 2000 characters." });
  }
  await handle(res, async () =>
    runChat({
      message: message.trim(),
      ai: getAi(),
      mcp: await getMcp(),
      model: MODEL,
    })
  );
});

// Approve or reject a plan that /chat returned.
app.post("/chat/confirm", async (req, res) => {
  const { planId, approved } = req.body ?? {};
  if (typeof planId !== "string" || typeof approved !== "boolean") {
    return res
      .status(400)
      .json({ error: "planId must be a string and approved must be true or false." });
  }
  const pending = plans.take(planId);
  if (!pending) {
    return res.status(404).json({
      error: "That plan was not found. It may have expired or already been answered. Ask again.",
    });
  }
  await handle(res, async () =>
    resumeChat({ pending, approved, ai: getAi(), mcp: await getMcp(), model: MODEL })
  );
});

app.listen(PORT, () => {
  console.log(`Relay server listening on http://localhost:${PORT}`);
});

process.on("SIGINT", async () => {
  await closeMcp().catch(() => {});
  process.exit(0);
});