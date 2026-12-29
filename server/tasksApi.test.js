import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchTasks } from "./tasksApi.js";

const textResult = (text, extra = {}) => ({ content: [{ type: "text", text }], ...extra });

test("fetchTasks asks get_next_actions for the tasks and returns them", async () => {
  const requests = [];
  const mcp = {
    async callTool(request) {
      requests.push(request);
      return textResult(JSON.stringify({ count: 1, tasks: [{ id: 1, title: "Prepare slides" }] }));
    },
  };

  const tasks = await fetchTasks(mcp, { limit: 10 });

  assert.deepEqual(tasks, [{ id: 1, title: "Prepare slides" }]);
  assert.deepEqual(requests[0], { name: "get_next_actions", arguments: { limit: 10 } });
});

test("an empty task list is an empty array, not an error", async () => {
  const mcp = { async callTool() { return textResult(JSON.stringify({ count: 0, tasks: [] })); } };
  assert.deepEqual(await fetchTasks(mcp), []);
});

test("an error result from the tool is thrown with its message", async () => {
  const mcp = {
    async callTool() {
      return textResult("limit must be a whole number from 1 to 50.", { isError: true });
    },
  };
  await assert.rejects(fetchTasks(mcp, { limit: 0 }), /limit must be/);
});

test("an answer that is not the expected JSON is rejected", async () => {
  await assert.rejects(
    fetchTasks({ async callTool() { return textResult("not json"); } }),
    /unexpected answer/
  );
  await assert.rejects(
    fetchTasks({ async callTool() { return textResult(JSON.stringify({ nope: true })); } }),
    /unexpected answer/
  );
});

test("a tool that never answers stops with a clear error", async () => {
  const mcp = { callTool: () => new Promise(() => {}) };
  await assert.rejects(fetchTasks(mcp, { timeoutMs: 20 }), /did not answer in time/);
});