import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";

const TOOLS = [
  {
    name: "get_schedule",
    description: "Sample events for a date",
    inputSchema: { type: "object", properties: { date: { type: "string" } }, required: ["date"] },
  },
  {
    name: "create_task",
    description: "Save a task",
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  },
  {
    name: "get_next_actions",
    description: "List open tasks",
    inputSchema: { type: "object", properties: { limit: { type: "integer" } } },
  },
];

function fakeMcp({ tasks = [], taskError } = {}) {
  const calls = [];
  return {
    calls,
    async listTools() {
      return { tools: TOOLS };
    },
    async callTool({ name, arguments: args }) {
      calls.push({ name, args });
      if (name === "get_next_actions") {
        if (taskError) return { isError: true, content: [{ type: "text", text: taskError }] };
        return { content: [{ type: "text", text: JSON.stringify({ count: tasks.length, tasks }) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ tool: name }) }] };
    },
  };
}

function fakeAi(script) {
  const requests = [];
  return {
    requests,
    models: {
      async generateContent(request) {
        requests.push(request);
        const next = script.shift();
        if (!next) throw new Error("fake AI ran out of scripted responses");
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
}

const asksFor = (...calls) => ({
  functionCalls: calls,
  text: undefined,
  candidates: [
    { content: { role: "model", parts: calls.map((functionCall) => ({ functionCall })) } },
  ],
});
const says = (text) => ({
  functionCalls: undefined,
  text,
  candidates: [{ content: { role: "model", parts: [{ text }] } }],
});
const failure = (message, status) => Object.assign(new Error(message), { status });

async function start(options = {}) {
  const mcp = options.mcp ?? fakeMcp();
  const ai = options.ai ?? fakeAi([]);
  const closed = { count: 0 };
  const calls = { getMcp: 0 };
  const app = createApp({
    getAi: options.getAi ?? (() => ai),
    getMcp:
      options.getMcp ??
      (async () => {
        calls.getMcp += 1;
        return mcp;
      }),
    closeMcp: async () => {
      closed.count += 1;
    },
    model: "test-model",
    logger: { error() {} },
    aiOptions: { retryDelayMs: 1 },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    mcp,
    ai,
    closed,
    calls,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function send(base, path, body, { raw } = {}) {
  const res = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function withServer(options, run) {
  const t = await start(options);
  try {
    await run(t);
  } finally {
    await t.stop();
  }
}

test("health check answers ok", () =>
  withServer({}, async ({ base }) => {
    const { status, body } = await send(base, "/health");
    assert.equal(status, 200);
    assert.equal(body.status, "ok");
  }));

test("bad messages are rejected before the AI is ever called", () =>
  withServer({}, async ({ base, ai }) => {
    for (const message of [undefined, "", "   ", 123, null, ["hi"], "x".repeat(2001)]) {
      const { status, body } = await send(base, "/chat", { message });
      assert.equal(status, 400, `message ${JSON.stringify(message)?.slice(0, 20)}`);
      assert.match(body.error, /message must be/);
    }
    assert.equal((await send(base, "/chat", {})).status, 400);
    assert.equal(ai.requests.length, 0);
  }));

test("a body that is not valid JSON gets a JSON 400, not an HTML page", () =>
  withServer({}, async ({ base }) => {
    const { status, body } = await send(base, "/chat", "{not json", { raw: true });
    assert.equal(status, 400);
    assert.match(body.error, /valid JSON/);
  }));

test("a huge body gets a JSON 413", () =>
  withServer({}, async ({ base }) => {
    const { status, body } = await send(base, "/chat", { message: "x".repeat(300000) });
    assert.equal(status, 413);
    assert.match(body.error, /too large/);
  }));

test("an unknown route gets a JSON 404", () =>
  withServer({}, async ({ base }) => {
    const { status, body } = await send(base, "/nope");
    assert.equal(status, 404);
    assert.equal(body.error, "Not found.");
  }));

test("a normal chat answers and never exposes internal state", () =>
  withServer({ ai: fakeAi([says("Hello!")]) }, async ({ base }) => {
    const { status, body } = await send(base, "/chat", { message: "Hi" });
    assert.equal(status, 200);
    assert.equal(body.reply, "Hello!");
    assert.match(body.conversationId, /^conv_/);
    assert.deepEqual(body.trace, []);
    assert.equal(body.plan, null);
    assert.equal("pending" in body, false);
    assert.equal("history" in body, false);
  }));

test("a conversation continues with its earlier turns, and an unknown id starts a new one", () =>
  withServer({ ai: fakeAi([says("One."), says("Two."), says("Three.")]) }, async ({ base, ai }) => {
    const first = (await send(base, "/chat", { message: "A" })).body;
    const second = (await send(base, "/chat", { message: "B", conversationId: first.conversationId })).body;
    assert.equal(second.conversationId, first.conversationId);
    const sent = ai.requests[1].contents.slice(0, 3);
    assert.deepEqual(sent.map((turn) => turn.role), ["user", "model", "user"]);
    assert.equal(sent[0].parts[0].text, "A");

    const third = (await send(base, "/chat", { message: "C", conversationId: "conv_unknown" })).body;
    assert.notEqual(third.conversationId, "conv_unknown");
    assert.notEqual(third.conversationId, first.conversationId);
  }));

test("a plan waits for approval, then runs exactly once", () =>
  withServer(
    {
      ai: fakeAi([
        asksFor({ name: "create_task", args: { title: "Review slides" } }),
        says("Saved."),
      ]),
    },
    async ({ base, mcp }) => {
      const planned = (await send(base, "/chat", { message: "Save a task" })).body;
      assert.match(planned.plan.planId, /^plan_/);
      assert.equal(planned.plan.actions[0].tool, "create_task");
      assert.equal(planned.trace[0].result.status, "awaiting_approval");
      assert.equal("pending" in planned, false);
      assert.equal(mcp.calls.length, 0);

      const done = await send(base, "/chat/confirm", { planId: planned.plan.planId, approved: true });
      assert.equal(done.status, 200);
      assert.equal(done.body.trace[0].result.status, "completed");
      assert.equal(done.body.conversationId, planned.conversationId);
      assert.deepEqual(mcp.calls.map((call) => call.name), ["create_task"]);

      const again = await send(base, "/chat/confirm", { planId: planned.plan.planId, approved: true });
      assert.equal(again.status, 404);
      assert.deepEqual(mcp.calls.map((call) => call.name), ["create_task"]); // still only once
    }
  ));

test("rejecting a plan runs nothing", () =>
  withServer(
    {
      ai: fakeAi([
        asksFor({ name: "create_task", args: { title: "Review slides" } }),
        says("Okay, not saved."),
      ]),
    },
    async ({ base, mcp }) => {
      const planned = (await send(base, "/chat", { message: "Save a task" })).body;
      const done = await send(base, "/chat/confirm", { planId: planned.plan.planId, approved: false });
      assert.equal(done.status, 200);
      assert.equal(done.body.trace[0].result.status, "rejected");
      assert.match(done.body.reply, /rejected by you/);
      assert.equal(mcp.calls.length, 0);
    }
  ));

test("a new message cancels a plan that is still waiting", () =>
  withServer(
    {
      ai: fakeAi([
        asksFor({ name: "create_task", args: { title: "Review slides" } }),
        says("Sure, something else."),
      ]),
    },
    async ({ base, mcp }) => {
      const planned = (await send(base, "/chat", { message: "Save a task" })).body;
      await send(base, "/chat", { message: "Never mind", conversationId: planned.conversationId });
      const late = await send(base, "/chat/confirm", { planId: planned.plan.planId, approved: true });
      assert.equal(late.status, 404);
      assert.equal(mcp.calls.length, 0);
    }
  ));

test("confirm checks its input and unknown plans", () =>
  withServer({}, async ({ base }) => {
    assert.equal((await send(base, "/chat/confirm", {})).status, 400);
    assert.equal((await send(base, "/chat/confirm", { planId: "plan_x", approved: "yes" })).status, 400);
    assert.equal((await send(base, "/chat/confirm", { planId: 5, approved: true })).status, 400);
    const unknown = await send(base, "/chat/confirm", { planId: "plan_x", approved: true });
    assert.equal(unknown.status, 404);
    assert.match(unknown.body.error, /not found/);
  }));

test("a Gemini outage gives a clear 502 and no made-up answer", () =>
  withServer({ ai: fakeAi([failure("model offline", 400)]) }, async ({ base, closed }) => {
    const { status, body } = await send(base, "/chat", { message: "Hi" });
    assert.equal(status, 502);
    assert.match(body.error, /Chat failed: model offline/);
    assert.equal("reply" in body, false);
    assert.equal(closed.count, 1);
  }));

test("a Gemini that stays busy (503) fails after the retries", () =>
  withServer(
    { ai: fakeAi([failure("busy", 503), failure("busy", 503), failure("busy", 503)]) },
    async ({ base, ai }) => {
      const { status, body } = await send(base, "/chat", { message: "Hi" });
      assert.equal(status, 502);
      assert.match(body.error, /busy/);
      assert.equal(ai.requests.length, 3);
    }
  ));

test("a missing API key is reported and the tool server is never started", () =>
  withServer(
    {
      getAi() {
        throw new Error("GEMINI_API_KEY is not set.");
      },
    },
    async ({ base, calls }) => {
      const { status, body } = await send(base, "/chat", { message: "Hi" });
      assert.equal(status, 502);
      assert.match(body.error, /GEMINI_API_KEY/);
      assert.equal(calls.getMcp, 0);
    }
  ));

test("an unreachable tool server fails chat and the task list clearly", () =>
  withServer(
    {
      async getMcp() {
        throw new Error("spawn failed");
      },
    },
    async ({ base, closed }) => {
      const chat = await send(base, "/chat", { message: "Hi" });
      assert.equal(chat.status, 502);
      assert.match(chat.body.error, /spawn failed/);
      const tasks = await send(base, "/tasks");
      assert.equal(tasks.status, 502);
      assert.match(tasks.body.error, /Could not load tasks: spawn failed/);
      assert.equal(closed.count, 2);
    }
  ));

test("the task list returns tasks, an empty list, or the database's error", () =>
  withServer({ mcp: fakeMcp({ tasks: [{ id: 1, title: "A" }] }) }, async ({ base }) => {
    const ok = await send(base, "/tasks");
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { count: 1, tasks: [{ id: 1, title: "A" }] });
  }));

test("an empty task list is a normal answer", () =>
  withServer({ mcp: fakeMcp({ tasks: [] }) }, async ({ base }) => {
    const { status, body } = await send(base, "/tasks");
    assert.equal(status, 200);
    assert.deepEqual(body, { count: 0, tasks: [] });
  }));

test("a database error is shown as an error, never as an empty list", () =>
  withServer({ mcp: fakeMcp({ taskError: "database is locked" }) }, async ({ base }) => {
    const { status, body } = await send(base, "/tasks");
    assert.equal(status, 502);
    assert.match(body.error, /database is locked/);
    assert.equal("tasks" in body, false);
  }));

test("if the AI fails after an approved action ran, the real outcome is still returned", () =>
  withServer(
    {
      ai: fakeAi([
        asksFor({ name: "create_task", args: { title: "Review slides" } }),
        failure("model offline", 400),
      ]),
    },
    async ({ base, mcp }) => {
      const planned = (await send(base, "/chat", { message: "Save a task" })).body;
      const done = await send(base, "/chat/confirm", { planId: planned.plan.planId, approved: true });
      assert.equal(done.status, 200);
      assert.equal(done.body.aiError, true);
      assert.equal(done.body.trace[0].result.status, "completed");
      assert.match(done.body.reply, /could not get a final summary/);
      assert.deepEqual(mcp.calls.map((call) => call.name), ["create_task"]);
    }
  ));