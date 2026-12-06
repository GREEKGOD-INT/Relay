// The AI loop. It has no network or MCP code of its own: the Gemini client and
// the MCP client are passed in, so the loop can be tested with fakes.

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
    "Only say an action is done if a tool result in this conversation confirms it.",
    "If a tool fails, or you have no tool for something (such as sending reminders or editing a calendar), say so plainly.",
    "Never invent schedule events or tasks.",
  ].join("\n");
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// Runs one tool through MCP. The model can only reach tools the server lists.
async function runTool(mcp, allowed, name, args) {
  if (!allowed.has(name)) {
    return { status: "failed", output: `Unknown tool "${name}".` };
  }
  try {
    const result = await mcp.callTool({ name, arguments: args });
    const output = (result.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    if (result.isError) return { status: "failed", output };
    return { status: "completed", output, data: parseJson(output) };
  } catch (error) {
    return { status: "failed", output: error.message };
  }
}

// Google sometimes answers 503 (busy) or 429 (rate limit) for a moment.
// Retry those a couple of times; fail fast on anything else.
function isRetryable(error) {
  const status = Number(error?.status ?? error?.code);
  return (
    status === 503 ||
    status === 429 ||
    /"code":\s*(503|429)/.test(String(error?.message ?? ""))
  );
}

async function generateWithRetry(ai, request, { retries = 2, delayMs = 1500 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ai.models.generateContent(request);
    } catch (error) {
      if (attempt >= retries || !isRetryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
}

export async function runChat({
  message,
  ai,
  mcp,
  model,
  maxSteps = 5,
  today = todayLocal(),
  retryDelayMs = 1500,
}) {
  const { tools } = await mcp.listTools();
  const allowed = new Set(tools.map((tool) => tool.name));
  const config = {
    systemInstruction: systemPrompt(today),
    tools: [{ functionDeclarations: buildDeclarations(tools) }],
  };

  const contents = [{ role: "user", parts: [{ text: message }] }];
  const trace = [];

  for (let step = 1; step <= maxSteps; step++) {
    const response = await generateWithRetry(
      ai,
      { model, contents, config },
      { delayMs: retryDelayMs }
    );
    const calls = response.functionCalls ?? [];

    if (calls.length === 0) {
      return { reply: response.text ?? "", trace, stoppedEarly: false };
    }

    // Keep the model's own turn in the history, unchanged.
    contents.push(
      response.candidates?.[0]?.content ?? {
        role: "model",
        parts: calls.map((functionCall) => ({ functionCall })),
      }
    );

    const responseParts = [];
    for (const call of calls) {
      const args = call.args ?? {};
      const result = await runTool(mcp, allowed, call.name, args);
      // "proposed" is what the model asked for; "result" is what the tool confirmed.
      trace.push({ step, proposed: { tool: call.name, args }, result });
      responseParts.push({
        functionResponse: {
          name: call.name,
          ...(call.id ? { id: call.id } : {}),
          response:
            result.status === "completed"
              ? { output: result.data }
              : { error: result.output },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return {
    reply:
      "I stopped because this request needed more steps than allowed. Check the action trace to see what was done.",
    trace,
    stoppedEarly: true,
  };
}