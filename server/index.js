import "./config.js"; // loads server/.env first
import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";
import { MODEL, getApiKey } from "./config.js";
import { runChat, resumeChat } from "./ai.js";
import { createPlanStore } from "./plans.js";
import { createConversationStore } from "./conversations.js";
import { fetchTasks } from "./tasksApi.js";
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
const conversations = createConversationStore();

// Saves the conversation after a turn and builds what the client receives.
// The paused conversation stays on the server; the client only gets ids.
function finishTurn(result, conversationId, previousHistory) {
  const { pending, history, ...rest } = result;
  if (pending) {
    const planId = plans.add({ pending, conversationId });
    conversations.set(conversationId, { history: previousHistory, planId });
    return { conversationId, ...rest, plan: { planId, ...rest.plan } };
  }
  conversations.set(conversationId, { history, planId: null });
  return { conversationId, ...rest };
}

async function handle(res, work) {
  try {
    res.json(await work());
  } catch (error) {
    console.error("Chat failed:", error);
    await closeMcp().catch(() => {}); // reconnect fresh on the next request
    res.status(502).json({ error: `Chat failed: ${error.message}` });
  }
}

// The saved tasks, for the task list in the page.
app.get("/tasks", async (req, res) => {
  try {
    const tasks = await fetchTasks(await getMcp());
    res.json({ count: tasks.length, tasks });
  } catch (error) {
    console.error("Loading tasks failed:", error);
    await closeMcp().catch(() => {});
    res.status(502).json({ error: `Could not load tasks: ${error.message}` });
  }
});

// Send conversationId from the previous answer to continue a conversation.
app.post("/chat", async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== "string" || message.trim().length === 0 || message.length > 2000) {
    return res
      .status(400)
      .json({ error: "message must be a string of 1 to 2000 characters." });
  }

  const supplied = typeof req.body?.conversationId === "string" ? req.body.conversationId : null;
  let conversationId = supplied;
  let entry = supplied ? conversations.get(supplied) : null;
  if (!entry) {
    conversationId = conversations.create();
    entry = { history: [], planId: null };
  }
  if (entry.planId) plans.take(entry.planId); // a new message cancels a plan still waiting

  await handle(res, async () => {
    const result = await runChat({
      message: message.trim(),
      history: entry.history,
      ai: getAi(),
      mcp: await getMcp(),
      model: MODEL,
    });
    return finishTurn(result, conversationId, entry.history);
  });
});

// Approve or reject a plan that /chat returned.
app.post("/chat/confirm", async (req, res) => {
  const { planId, approved } = req.body ?? {};
  if (typeof planId !== "string" || typeof approved !== "boolean") {
    return res
      .status(400)
      .json({ error: "planId must be a string and approved must be true or false." });
  }
  const held = plans.take(planId);
  if (!held) {
    return res.status(404).json({
      error: "That plan was not found. It may have expired or already been answered. Ask again.",
    });
  }
  await handle(res, async () => {
    const result = await resumeChat({
      pending: held.pending,
      approved,
      ai: getAi(),
      mcp: await getMcp(),
      model: MODEL,
    });
    const entry = conversations.get(held.conversationId);
    return finishTurn(result, held.conversationId, entry?.history ?? []);
  });
});

app.listen(PORT, () => {
  console.log(`Relay server listening on http://localhost:${PORT}`);
});

process.on("SIGINT", async () => {
  await closeMcp().catch(() => {});
  process.exit(0);
});