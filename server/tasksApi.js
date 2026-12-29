// Reads the saved tasks through the MCP tool, so the server never touches the
// database directly.
export async function fetchTasks(mcp, { limit = 50, timeoutMs = 10000 } = {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The task service did not answer in time.")),
      timeoutMs
    );
  });

  try {
    const result = await Promise.race([
      mcp.callTool({ name: "get_next_actions", arguments: { limit } }),
      timeout,
    ]);
    const text = (result.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    if (result.isError) {
      throw new Error(text || "The task service reported an error.");
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("The task service returned an unexpected answer.");
    }
    if (!data || !Array.isArray(data.tasks)) {
      throw new Error("The task service returned an unexpected answer.");
    }
    return data.tasks;
  } finally {
    clearTimeout(timer);
  }
}