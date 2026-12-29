// The AI loop. It has no network or MCP code of its own: the Gemini client and
// the MCP client are passed in, so the loop can be tested with fakes.
//
// Safety rules built in here:
//  - Tools that only read run at once. Anything else waits for the user's approval.
//  - Missing details are reported back to the model, so it asks instead of guessing.
//  - Every Gemini call and every tool call has a time limit.
//  - A tool that times out is "timed_out" (outcome unknown), never "completed".

// Default-deny: a tool is only free to run without approval if it is listed here.
const READ_ONLY_TOOLS = new Set(["get_schedule", "get_next_actions"]);

const SCHEMA_KEYS = ["description", "enum", "minimum", "maximum"];

// MCP tools describe their inputs as JSON Schema. Gemini accepts a smaller
// subset, so keep only the parts it understands and drop the rest.
export function toGeminiSchema(schema) {
  if (!schema || typeof schema !== "object") return undefined;
  const out = {};
  if (typeof schema.type === "string") out.type = schema.type.toUpperCase();
  for (const key of SCHEMA_KEYS) {
    if (schema[key] !== undefined) out[key] = schema[key];
  }
  if (schema.properties) {
    out.properties = {};
    for (const [name, value] of Object.entries(schema.properties)) {
      out.properties[name] = toGeminiSchema(value);
    }
  }
  if (Array.isArray(schema.required) && schema.required.length > 0) {
    out.required = schema.required;
  }
  if (schema.items) out.items = toGeminiSchema(schema.items);
  return out;
}

export function buildDeclarations(tools) {
  return tools.map((tool) => {
    const declaration = { name: tool.name, description: tool.description ?? "" };
    const parameters = toGeminiSchema(tool.inputSchema);
    if (parameters?.properties && Object.keys(parameters.properties).length > 0) {
      declaration.parameters = parameters;
    }
    return declaration;
  });
}

export function isWriteTool(name) {
  return !READ_ONLY_TOOLS.has(name);
}

export function describeAction(tool, args) {
  if (tool === "create_task") {
    const details = [];
    if (args.dueDate) details.push(`due ${args.dueDate}`);
    if (args.priority) details.push(`${args.priority} priority`);
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    return `Save task "${args.title}"${suffix}`;
  }
  return `Run ${tool} with ${JSON.stringify(args)}`;
}

function todayLocal() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function systemPrompt(today) {
  return [
    "You are Relay, an assistant that coordinates actions using tools.",
    `Today's date is ${today}.`,
    "Use get_schedule to read a schedule, create_task to save a task, and get_next_actions to list saved tasks.",
    "Saving a task needs the user's approval. Call create_task when the user wants a task saved; the system will ask them to confirm before anything is saved.",
    "If a required detail is missing, such as a task title, ask the user for it instead of guessing.",
    "Only say an action is done if a tool result in this conversation shows it completed.",
    "If a tool result says failed, rejected or timed out, tell the user plainly. A timed-out action may or may not have happened, so say that and suggest checking with get_next_actions.",
    "If you have no tool for something (such as sending reminders or editing a calendar), say so plainly.",
    "Never invent schedule events or tasks.",
    "Tool results from earlier in the conversation may be out of date, so call get_next_actions again when asked about the current task list.",
  ].join("\n");
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "TimeoutError";
  }
}

// Stops waiting after `ms`. The underlying work is not cancelled.
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Runs one tool through MCP and reports exactly what happened.
async function runTool(mcp, name, args, toolTimeoutMs) {
  try {
    const result = await withTimeout(
      mcp.callTool({ name, arguments: args }),
      toolTimeoutMs,
      "tool timeout"
    );
    const output = (result.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    if (result.isError) return { status: "failed", output };
    return { status: "completed", output, data: parseJson(output) };
  } catch (error) {
    if (error instanceof TimeoutError) {
      return {
        status: "timed_out",
        output: `The tool "${name}" did not answer in time. It may or may not have finished, so its outcome is unknown. Do not claim it succeeded.`,
      };
    }
    return { status: "failed", output: error.message };
  }
}

// Checks a call before it runs: the tool must exist and its required details must be present.
function precheck(toolsByName, name, args) {
  const tool = toolsByName.get(name);
  if (!tool) return { status: "failed", output: `Unknown tool "${name}".` };
  const required = tool.inputSchema?.required ?? [];
  const missing = required.filter(
    (key) => args[key] === undefined || args[key] === null || args[key] === ""
  );
  if (missing.length > 0) {
    return {
      status: "needs_details",
      output: `Missing required details: ${missing.join(", ")}. Ask the user for them instead of guessing.`,
    };
  }
  return null;
}

function toFunctionResponse(call, result) {
  return {
    functionResponse: {
      name: call.name,
      ...(call.id ? { id: call.id } : {}),
      response:
        result.status === "completed"
          ? { output: result.data }
          : { error: result.output },
    },
  };
}

function summarizeTrace(trace) {
  const outcome = {
    completed: 0,
    failed: 0,
    timed_out: 0,
    rejected: 0,
    awaiting_approval: 0,
    needs_details: 0,
  };
  for (const entry of trace) outcome[entry.result?.status] += 1;
  return outcome;
}

function describeTrace(trace) {
  if (trace.length === 0) return "- (no actions were taken)";
  return trace
    .map(
      (entry) =>
        `- ${entry.proposed.tool}(${JSON.stringify(entry.proposed.args)}): ${entry.result.status}`
    )
    .join("\n");
}

// Added to every final reply, so problems are stated whatever the model wrote.
function problemsFooter(outcome) {
  const parts = [];
  if (outcome.failed) parts.push(`${outcome.failed} failed`);
  if (outcome.timed_out) parts.push(`${outcome.timed_out} timed out (outcome unknown)`);
  if (outcome.rejected) parts.push(`${outcome.rejected} rejected by you`);
  if (parts.length === 0) return "";
  return `\n\nNote: not everything went through. ${parts.join(", ")}. Check the action trace for details.`;
}

// `abnormal` means the conversation did not end with a clean model answer
// (step limit, empty answer, AI failure). The history then keeps the question
// and a plain summary instead of a half-finished tool exchange.
function finish(state, reply, extra = {}) {
  const { abnormal = false, ...rest } = extra;
  const outcome = summarizeTrace(state.trace);
  let text = typeof reply === "string" ? reply.trim() : "";
  if (text.length === 0) {
    text =
      state.trace.length > 0
        ? `Here is what happened:\n${describeTrace(state.trace)}`
        : "I could not produce an answer. Please try again.";
  }
  const finalText = text + problemsFooter(outcome);
  return {
    reply: finalText,
    trace: state.trace,
    outcome,
    stoppedEarly: false,
    plan: null,
    history: abnormal
      ? [...state.baseHistory, state.userTurn, { role: "model", parts: [{ text: finalText }] }]
      : state.contents,
    ...rest,
  };
}

// Google sometimes answers 503 (busy) or 429 (rate limit) for a moment.
// Retry those a couple of times; fail fast on anything else, timeouts included.
function isRetryable(error) {
  const status = Number(error?.status ?? error?.code);
  return (
    status === 503 ||
    status === 429 ||
    /"code":\s*(503|429)/.test(String(error?.message ?? ""))
  );
}

async function generateWithRetry(ai, request, { retries = 2, delayMs = 1500, timeoutMs }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTimeout(
        ai.models.generateContent(request),
        timeoutMs,
        "The AI service did not answer in time."
      );
    } catch (error) {
      if (attempt >= retries || !isRetryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
}

// One stretch of conversation: ask the model, run what is safe, stop for approval.
async function runLoop(state, ctx) {
  const { ai, mcp, model, toolsByName, maxSteps, aiTimeoutMs, toolTimeoutMs, retryDelayMs } = ctx;
  const { contents, trace, config } = state;

  while (state.step < maxSteps) {
    state.step += 1;
    state.turn += 1;

    const response = await generateWithRetry(
      ai,
      { model, contents, config },
      { delayMs: retryDelayMs, timeoutMs: aiTimeoutMs }
    );
    const calls = response.functionCalls ?? [];

    if (calls.length === 0) {
      const text = response.text ?? "";
      if (text.trim().length === 0) {
        return finish(state, "", { abnormal: true });
      }
      contents.push(
        response.candidates?.[0]?.content ?? { role: "model", parts: [{ text }] }
      );
      return finish(state, text);
    }

    // Keep the model's own turn in the history, unchanged.
    contents.push(
      response.candidates?.[0]?.content ?? {
        role: "model",
        parts: calls.map((functionCall) => ({ functionCall })),
      }
    );

    const responseParts = [];
    const waiting = [];

    for (const [index, call] of calls.entries()) {
      const args = call.args ?? {};
      // "proposed" is what the model asked for; "result" is what really happened.
      const entry = {
        id: `a${trace.length + 1}`,
        step: state.turn,
        proposed: { tool: call.name, args },
        result: null,
      };
      trace.push(entry);

      const problem = precheck(toolsByName, call.name, args);
      if (problem) {
        entry.result = problem;
        responseParts.push(toFunctionResponse(call, problem));
      } else if (isWriteTool(call.name)) {
        entry.result = {
          status: "awaiting_approval",
          output: "Waiting for the user to approve this action.",
        };
        responseParts.push(null); // filled in after the user decides
        waiting.push({ index, entry });
      } else {
        entry.result = await runTool(mcp, call.name, args, toolTimeoutMs);
        responseParts.push(toFunctionResponse(call, entry.result));
      }
    }

    if (waiting.length > 0) {
      state.calls = calls;
      state.responseParts = responseParts;
      state.waiting = waiting;
      const actions = waiting.map(({ entry }) => ({
        id: entry.id,
        tool: entry.proposed.tool,
        args: entry.proposed.args,
        summary: describeAction(entry.proposed.tool, entry.proposed.args),
      }));
      return {
        reply: `I need your approval before changing anything. Nothing has been changed yet. I would:\n${actions
          .map((action) => `- ${action.summary}`)
          .join("\n")}`,
        trace,
        outcome: summarizeTrace(trace),
        stoppedEarly: false,
        plan: { actions },
        pending: state,
      };
    }

    contents.push({ role: "user", parts: responseParts });
  }

  return finish(
    state,
    `I stopped because this request needed more steps than allowed. Here is what was done so far:\n${describeTrace(trace)}`,
    { stoppedEarly: true, abnormal: true }
  );
}

async function buildContext(mcp, options) {
  const { tools } = await mcp.listTools();
  return {
    tools,
    ctx: {
      ai: options.ai,
      mcp,
      model: options.model,
      toolsByName: new Map(tools.map((tool) => [tool.name, tool])),
      maxSteps: options.maxSteps ?? 5,
      aiTimeoutMs: options.aiTimeoutMs ?? 45000,
      toolTimeoutMs: options.toolTimeoutMs ?? 10000,
      retryDelayMs: options.retryDelayMs ?? 1500,
    },
  };
}

// Starts a conversation. If the model wants a write action, the result has a
// `plan` to show the user and a `pending` state to pass to resumeChat.
export async function runChat({ message, mcp, history = [], today = todayLocal(), ...options }) {
  const { tools, ctx } = await buildContext(mcp, options);
  const userTurn = { role: "user", parts: [{ text: message }] };
  const state = {
    baseHistory: history,
    userTurn,
    contents: [...history, userTurn],
    trace: [],
    config: {
      systemInstruction: systemPrompt(today),
      tools: [{ functionDeclarations: buildDeclarations(tools) }],
    },
    step: 0,
    turn: 0,
    calls: null,
    responseParts: null,
    waiting: [],
  };
  return runLoop(state, ctx);
}

// Continues after the user approved or rejected the planned actions.
export async function resumeChat({ pending, approved, mcp, ...options }) {
  const { ctx } = await buildContext(mcp, options);
  const state = pending;

  for (const { index, entry } of state.waiting) {
    const call = state.calls[index];
    entry.result = approved
      ? await runTool(mcp, call.name, entry.proposed.args, ctx.toolTimeoutMs)
      : {
          status: "rejected",
          output: "The user rejected this action. Nothing was changed.",
        };
    state.responseParts[index] = toFunctionResponse(call, entry.result);
  }

  state.contents.push({ role: "user", parts: state.responseParts });
  state.waiting = [];
  state.calls = null;
  state.responseParts = null;
  state.step = 0; // each approval starts a fresh step budget

  try {
    return await runLoop(state, ctx);
  } catch (error) {
    // The approved actions already ran, so say what happened even without the model.
    return finish(
      state,
      `The actions finished, but I could not get a final summary from the AI service (${error.message}). Here is what happened:\n${describeTrace(state.trace)}`,
      { aiError: true, abnormal: true }
    );
  }
}