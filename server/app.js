import express from "express";
import cors from "cors";
import { runChat as defaultRunChat, resumeChat as defaultResumeChat } from "./ai.js";
import { createPlanStore } from "./plans.js";
import { createConversationStore } from "./conversations.js";
import { fetchTasks as defaultFetchTasks } from "./tasksApi.js";

// Builds the Express app. Everything outside the app (Gemini, MCP, stores) is
// passed in, so tests can use fakes and index.js wires up the real ones.
export function createApp({
  getAi,
  getMcp,
  closeMcp,
  model,
  clientOrigin = "http://localhost:5173",
  plans = createPlanStore(),
  conversations = createConversationStore(),
  runChat = defaultRunChat,
  resumeChat = defaultResumeChat,
  fetchTasks = defaultFetchTasks,
  aiOptions = {}, // extra settings for runChat and resumeChat, such as timeouts
  logger = console,
}) {
  const app = express();
  app.use(cors({ origin: clientOrigin }));
  app.use(express.json());

  app.get("/health", (req, res) => {
    res.json({ status: "ok", service: "relay-server", time: new Date().toISOString() });
  });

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
      logger.error("Chat failed:", error);
      await Promise.resolve(closeMcp()).catch(() => {}); // reconnect fresh next time
      res.status(502).json({ error: `Chat failed: ${error.message}` });
    }
  }

  // The saved tasks, for the task list in the page.
  app.get("/tasks", async (req, res) => {
    try {
      const tasks = await fetchTasks(await getMcp());
      res.json({ count: tasks.length, tasks });
    } catch (error) {
      logger.error("Loading tasks failed:", error);
      await Promise.resolve(closeMcp()).catch(() => {});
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
        model,
        ...aiOptions,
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
    const held = plans.take(planId); // taken once, so it can never run twice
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
        model,
        ...aiOptions,
      });
      const entry = conversations.get(held.conversationId);
      return finishTurn(result, held.conversationId, entry?.history ?? []);
    });
  });

  // Anything else gets a JSON answer, never an HTML error page.
  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  app.use((error, req, res, next) => {
    if (error.type === "entity.parse.failed") {
      return res.status(400).json({ error: "Request body must be valid JSON." });
    }
    if (error.type === "entity.too.large") {
      return res.status(413).json({ error: "Request body is too large." });
    }
    logger.error("Unexpected error:", error);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  return app;
}