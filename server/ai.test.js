import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDeclarations, runChat, toGeminiSchema } from "./ai.js";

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

function fakeMcp({ failTool, throwTool } = {}) {
  const calls = [];
  return {
    calls,
    async listTools() {
      return { tools: TOOLS };
    },
    async callTool({ name, arguments: args }) {
      calls.push({ name, args });
      if (name === throwTool) throw new Error("connection lost");
      if (name === failTool) {
        return { isError: true, content: [{ type: "text", text: "Title is required." }] };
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

test("a request with tool calls runs them in order and records the trace", async () => {
  const mcp = fakeMcp();
  const ai = fakeAi([
    asksFor({ name: "get_schedule", args: { date: "2026-12-07" }, id: "a" }),
    asksFor({ name: "create_task", args: { title: "Rehearse slides" } }),
    says("Saved your task."),
  ]);

  const result = await runChat({
    message: "Help me prepare",
    ai,
    mcp,
    model: "test-model",
    today: "2026-12-06",
  });

  assert.equal(result.reply, "Saved your task.");
  assert.equal(result.stoppedEarly, false);
  assert.deepEqual(mcp.calls.map((call) => call.name), ["get_schedule", "create_task"]);
  assert.deepEqual(result.trace.map((entry) => entry.result.status), ["completed", "completed"]);
  assert.deepEqual(result.trace[0].proposed, {
    tool: "get_schedule",
    args: { date: "2026-12-07" },
  });

  const first = ai.requests[0];
  assert.equal(first.model, "test-model");
  assert.deepEqual(
    first.config.tools[0].functionDeclarations.map((declaration) => declaration.name),
    ["get_schedule", "create_task"]
  );
  assert.match(first.config.systemInstruction, /2026-12-06/);

  const history = ai.requests.at(-1).contents;
  assert.equal(history.length, 5);
  assert.equal(history[2].parts[0].functionResponse.id, "a");
  assert.equal(history.at(-1).parts[0].functionResponse.name, "create_task");
});

test("a failed tool is recorded as failed and the error goes back to the model", async () => {
  const mcp = fakeMcp({ failTool: "create_task" });
  const ai = fakeAi([
    asksFor({ name: "create_task", args: { title: "" } }),
    says("That did not work: the title was missing."),
  ]);

  const result = await runChat({ message: "Add a task", ai, mcp, model: "m" });

  assert.equal(result.trace[0].result.status, "failed");
  assert.equal(result.trace[0].result.output, "Title is required.");
  const sent = ai.requests.at(-1).contents.at(-1).parts[0].functionResponse;
  assert.deepEqual(sent.response, { error: "Title is required." });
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

test("the loop stops at the step limit and says so", async () => {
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