import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDeclarations, resumeChat, runChat, toGeminiSchema } from "./ai.js";

const TOOLS = [
  {
    name: "get_schedule",
    description: "Sample events for a date",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD" } },
      required: ["date"],
      additionalProperties: false,
    },
  },
  {
    name: "create_task",
    description: "Save a task",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
];

function fakeMcp({ failTool, throwTool, hangTool } = {}) {
  const calls = [];
  return {
    calls,
    async listTools() {
      return { tools: TOOLS };
    },
    callTool({ name, arguments: args }) {
      calls.push({ name, args });
      if (name === hangTool) return new Promise(() => {}); // never answers
      if (name === throwTool) return Promise.reject(new Error("connection lost"));
      if (name === failTool) {
        return Promise.resolve({
          isError: true,
          content: [{ type: "text", text: "Title is required." }],
        });
      }
      return Promise.resolve({
        content: [{ type: "text", text: JSON.stringify({ tool: name }) }],
      });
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

// The request's contents array keeps growing after the call (the fake keeps a
// reference), so look for the last turn that carries tool results.
const lastUserParts = (ai) =>
  ai.requests
    .at(-1)
    .contents.findLast(
      (turn) => turn.role === "user" && turn.parts.some((part) => part.functionResponse)
    ).parts;

test("schema conversion keeps what Gemini accepts and drops the rest", () => {
  const converted = toGeminiSchema(TOOLS[1].inputSchema);
  assert.equal(converted.type, "OBJECT");
  assert.equal(converted.properties.title.type, "STRING");
  assert.deepEqual(converted.properties.priority.enum, ["low", "medium", "high"]);
  assert.equal(converted.properties.limit.type, "INTEGER");
  assert.equal(converted.properties.limit.minimum, 1);
  assert.equal(converted.properties.limit.maximum, 50);
  assert.deepEqual(converted.required, ["title"]);
  assert.equal("additionalProperties" in converted, false);
  assert.equal("$schema" in toGeminiSchema(TOOLS[0].inputSchema), false);
});

test("a tool with no arguments gets no parameters block", () => {
  const [declaration] = buildDeclarations([
    { name: "ping", description: "x", inputSchema: { type: "object", properties: {} } },
  ]);
  assert.equal(declaration.name, "ping");
  assert.equal("parameters" in declaration, false);
});

test("read tools run at once and are recorded as completed", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "get_schedule", args: { date: "2026-12-07" }, id: "a" }),
    says("You have three events."),
  ]);

  const result = await runChat({
    message: "What is on?",
    ai,
    mcp,
    model: "test-model",
    today: "2026-12-06",
  });

  assert.equal(result.reply, "You have three events.");
  assert.equal(result.plan, null);
  assert.deepEqual(mcp.calls.map((call) => call.name), ["get_schedule"]);
  assert.equal(result.trace[0].result.status, "completed");
  assert.deepEqual(result.trace[0].proposed, {
    tool: "get_schedule",
    args: { date: "2026-12-07" },
  });
  assert.equal(result.outcome.completed, 1);

  const first = ai.requests[0];
  assert.equal(first.model, "test-model");
  assert.match(first.config.systemInstruction, /2026-12-06/);
  assert.equal(lastUserParts(ai)[0].functionResponse.id, "a");
});

test("a write tool pauses for approval and is not run", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides", dueDate: "2026-12-07" } }),
  ]);

  const result = await runChat({ message: "Save a task", ai, mcp, model: "m" });

  assert.equal(mcp.calls.length, 0);
  assert.ok(result.pending);
  assert.equal(result.trace[0].result.status, "awaiting_approval");
  assert.equal(result.outcome.awaiting_approval, 1);
  assert.equal(result.plan.actions[0].id, "a1");
  assert.equal(result.plan.actions[0].tool, "create_task");
  assert.match(result.plan.actions[0].summary, /Rehearse slides.*due 2026-12-07/);
  assert.match(result.reply, /Nothing has been changed/);
  assert.equal(ai.requests.length, 1);
});

test("approving runs the write, tells the model the real result, and completes", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    says("Saved your task."),
  ]);

  const first = await runChat({ message: "Save a task", ai, mcp, model: "m" });
  const second = await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });

  assert.deepEqual(mcp.calls.map((call) => call.name), ["create_task"]);
  assert.equal(second.trace[0].result.status, "completed");
  assert.equal(second.outcome.completed, 1);
  assert.equal(second.plan, null);
  assert.equal(second.reply, "Saved your task.");
  const sent = lastUserParts(ai)[0].functionResponse;
  assert.equal(sent.name, "create_task");
  assert.deepEqual(sent.response, { output: { tool: "create_task" } });
});

test("rejecting runs nothing and the reply says so", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    says("Okay, I did not save it."),
  ]);

  const first = await runChat({ message: "Save a task", ai, mcp, model: "m" });
  const second = await resumeChat({ pending: first.pending, approved: false, ai, mcp, model: "m" });

  assert.equal(mcp.calls.length, 0);
  assert.equal(second.trace[0].result.status, "rejected");
  assert.match(lastUserParts(ai)[0].functionResponse.response.error, /rejected/);
  assert.match(second.reply, /rejected by you/);
});

test("a read and a write in one turn: the read runs, the write waits, order is kept", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor(
      { name: "get_schedule", args: { date: "2026-12-07" } },
      { name: "create_task", args: { title: "Rehearse slides" } }
    ),
    says("Done."),
  ]);

  const first = await runChat({ message: "Plan my day", ai, mcp, model: "m" });
  assert.deepEqual(mcp.calls.map((call) => call.name), ["get_schedule"]);
  assert.deepEqual(first.trace.map((entry) => entry.result.status), [
    "completed",
    "awaiting_approval",
  ]);
  assert.equal(first.plan.actions.length, 1);

  await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });
  assert.deepEqual(mcp.calls.map((call) => call.name), ["get_schedule", "create_task"]);
  assert.deepEqual(
    lastUserParts(ai).map((part) => part.functionResponse.name),
    ["get_schedule", "create_task"]
  );
});

test("missing details are not run or approved: the model is told to ask", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: {} }),
    says("What should the task be called?"),
  ]);

  const result = await runChat({ message: "Save a task", ai, mcp, model: "m" });

  assert.equal(mcp.calls.length, 0);
  assert.equal(result.pending, undefined);
  assert.equal(result.trace[0].result.status, "needs_details");
  assert.match(result.trace[0].result.output, /Missing required details: title/);
  assert.match(lastUserParts(ai)[0].functionResponse.response.error, /title/);
  assert.equal(result.reply, "What should the task be called?");
});

test("a write that fails after approval is reported as failed", async () => {
  const mcp = fakeMcp({ failTool: "create_task" });
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "   " } }),
    says("I could not save it."),
  ]);

  const first = await runChat({ message: "Save", ai, mcp, model: "m" });
  const second = await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });

  assert.equal(second.trace[0].result.status, "failed");
  assert.equal(second.outcome.failed, 1);
  assert.match(second.reply, /1 failed/);
});

test("a tool that throws is reported as failed, not as success", async () => {
  const mcp = fakeMcp({ throwTool: "get_schedule" });
  const ai = fakeAi([
    asksFor({ name: "get_schedule", args: { date: "2026-12-07" } }),
    says("I could not read the schedule."),
  ]);

  const result = await runChat({ message: "Schedule?", ai, mcp, model: "m" });

  assert.equal(result.trace[0].result.status, "failed");
  assert.equal(result.trace[0].result.output, "connection lost");
});

test("a tool that never answers is timed_out, with the outcome marked unknown", async () => {
  const mcp = fakeMcp({ hangTool: "create_task" });
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    says("I am not sure the task was saved."),
  ]);

  const first = await runChat({ message: "Save", ai, mcp, model: "m", toolTimeoutMs: 20 });
  const second = await resumeChat({
    pending: first.pending,
    approved: true,
    ai,
    mcp,
    model: "m",
    toolTimeoutMs: 20,
  });

  assert.equal(second.trace[0].result.status, "timed_out");
  assert.match(second.trace[0].result.output, /may or may not have finished/);
  assert.equal(second.outcome.timed_out, 1);
  assert.match(second.reply, /timed out \(outcome unknown\)/);
  assert.match(lastUserParts(ai)[0].functionResponse.response.error, /outcome is unknown/);
});

test("a Gemini call that never answers stops with a clear error", async () => {
  const mcp = fakeMcp();
  const ai = {
    models: { generateContent: () => new Promise(() => {}) },
  };

  await assert.rejects(
    runChat({ message: "Hi", ai, mcp, model: "m", aiTimeoutMs: 20 }),
    /did not answer in time/
  );
});

test("if the AI fails after an approved action ran, the real outcome is still reported", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    Object.assign(new Error("model offline"), { status: 400 }),
  ]);

  const first = await runChat({ message: "Save", ai, mcp, model: "m" });
  const second = await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });

  assert.equal(second.aiError, true);
  assert.equal(second.trace[0].result.status, "completed");
  assert.match(second.reply, /could not get a final summary/);
  assert.match(second.reply, /create_task.*completed/);
});

test("a tool the server does not list is never called", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "send_email", args: { to: "a@b.c" } }),
    says("I cannot send email."),
  ]);

  const result = await runChat({ message: "Email my boss", ai, mcp, model: "m" });

  assert.equal(mcp.calls.length, 0);
  assert.equal(result.trace[0].result.status, "failed");
  assert.match(result.trace[0].result.output, /Unknown tool/);
});

test("the loop stops at the step limit and lists what was done", async () => {
  const mcp = fakeMcp();
  const script = Array.from({ length: 10 }, () =>
    asksFor({ name: "get_schedule", args: { date: "2026-12-07" } })
  );
  const ai = fakeAi(script);

  const result = await runChat({ message: "Loop", ai, mcp, model: "m", maxSteps: 3 });

  assert.equal(result.stoppedEarly, true);
  assert.equal(result.trace.length, 3);
  assert.equal(mcp.calls.length, 3);
  assert.equal(ai.requests.length, 3);
  assert.match(result.reply, /stopped/);
  assert.match(result.reply, /get_schedule/);
});

test("a plain answer needs no tools and has an empty trace", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([says("Hello! How can I help?")]);

  const result = await runChat({ message: "Hi", ai, mcp, model: "m" });

  assert.equal(result.reply, "Hello! How can I help?");
  assert.deepEqual(result.trace, []);
  assert.equal(mcp.calls.length, 0);
});

test("a busy model (503) is retried, then the request succeeds", async () => {
  const mcp = fakeMcp();
  let attempts = 0;
  const ai = {
    models: {
      async generateContent() {
        attempts += 1;
        if (attempts < 3) {
          const error = new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}');
          error.status = 503;
          throw error;
        }
        return says("Here you go.");
      },
    },
  };

  const result = await runChat({ message: "Hi", ai, mcp, model: "m", retryDelayMs: 1 });

  assert.equal(result.reply, "Here you go.");
  assert.equal(attempts, 3);
});

test("a busy model that never recovers fails with the original error", async () => {
  const mcp = fakeMcp();
  let attempts = 0;
  const ai = {
    models: {
      async generateContent() {
        attempts += 1;
        const error = new Error("still busy");
        error.status = 503;
        throw error;
      },
    },
  };

  await assert.rejects(
    runChat({ message: "Hi", ai, mcp, model: "m", retryDelayMs: 1 }),
    /still busy/
  );
  assert.equal(attempts, 3); // the first try plus two retries
});

test("an error that is not temporary is not retried", async () => {
  const mcp = fakeMcp();
  let attempts = 0;
  const ai = {
    models: {
      async generateContent() {
        attempts += 1;
        const error = new Error("API key not valid");
        error.status = 400;
        throw error;
      },
    },
  };

  await assert.rejects(
    runChat({ message: "Hi", ai, mcp, model: "m", retryDelayMs: 1 }),
    /API key not valid/
  );
  assert.equal(attempts, 1);
});

test("earlier turns are sent to the model and the final answer joins the history", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([says("First answer."), says("Second answer.")]);

  const first = await runChat({ message: "One", ai, mcp, model: "m" });
  assert.deepEqual(first.history.map((turn) => turn.role), ["user", "model"]);

  const second = await runChat({ message: "Two", history: first.history, ai, mcp, model: "m" });
  const sent = ai.requests[1].contents;
  assert.deepEqual(sent.slice(0, 3).map((turn) => turn.role), ["user", "model", "user"]);
  assert.equal(sent[0].parts[0].text, "One");
  assert.equal(sent[2].parts[0].text, "Two");
  assert.deepEqual(second.history.map((turn) => turn.role), ["user", "model", "user", "model"]);
  assert.equal(first.history.length, 2); // the earlier history was not changed
});

test("after an approved action the history holds the whole tool exchange", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    says("Saved your task."),
  ]);

  const first = await runChat({ message: "Save a task", ai, mcp, model: "m" });
  assert.equal("history" in first, false); // nothing to keep until the plan is answered

  const second = await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });
  assert.deepEqual(second.history.map((turn) => turn.role), ["user", "model", "user", "model"]);
  assert.ok(second.history[1].parts[0].functionCall);
  assert.ok(second.history[2].parts[0].functionResponse);
});

test("hitting the step limit keeps a plain summary in the history", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi(
    Array.from({ length: 5 }, () =>
      asksFor({ name: "get_schedule", args: { date: "2026-12-07" } })
    )
  );

  const result = await runChat({ message: "Loop", ai, mcp, model: "m", maxSteps: 2 });

  assert.equal(result.stoppedEarly, true);
  assert.deepEqual(result.history.map((turn) => turn.role), ["user", "model"]);
  assert.match(result.history[1].parts[0].text, /stopped/);
});

test("an AI failure after an approved action keeps a plain summary in the history", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    Object.assign(new Error("model offline"), { status: 400 }),
  ]);

  const first = await runChat({ message: "Save", ai, mcp, model: "m" });
  const second = await resumeChat({ pending: first.pending, approved: true, ai, mcp, model: "m" });

  assert.equal(second.aiError, true);
  assert.deepEqual(second.history.map((turn) => turn.role), ["user", "model"]);
  assert.match(second.history[1].parts[0].text, /could not get a final summary/);
});

test("an empty model answer gets a fallback message and a clean history", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([says("")]);

  const result = await runChat({ message: "Hi", ai, mcp, model: "m" });

  assert.equal(result.reply, "I could not produce an answer. Please try again.");
  assert.deepEqual(result.history.map((turn) => turn.role), ["user", "model"]);
});

test("the model is told earlier tool results may be out of date", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([says("Hello.")]);

  await runChat({ message: "Hi", ai, mcp, model: "m" });

  assert.match(ai.requests[0].config.systemInstruction, /out of date/);
});