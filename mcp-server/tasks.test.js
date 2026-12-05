import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "./db.js";
import { createTask, getNextActions } from "./tasks.js";

function logSummary(db) {
  return db
    .prepare("SELECT tool, status FROM ActionLog ORDER BY id")
    .all()
    .map((row) => `${row.tool}:${row.status}`);
}

test("create_task saves a task and logs a confirmed action", () => {
  const db = openDb(":memory:");
  const task = createTask(db, { title: "  Prepare slides  ", dueDate: "2026-12-08" });
  assert.equal(task.title, "Prepare slides");
  assert.equal(task.priority, "medium");
  assert.equal(task.status, "open");
  assert.equal(task.dueDate, "2026-12-08");
  assert.deepEqual(logSummary(db), ["create_task:confirmed"]);
  db.close();
});

test("bad input is rejected, saves nothing, and is logged as failed", () => {
  const db = openDb(":memory:");
  assert.throws(() => createTask(db, { title: "" }), /Title/);
  assert.throws(() => createTask(db, { title: "   " }), /Title/);
  assert.throws(() => createTask(db, { title: "x".repeat(201) }), /Title/);
  assert.throws(() => createTask(db, { title: "Ok", dueDate: "2026-02-30" }), /dueDate/);
  assert.throws(() => createTask(db, { title: "Ok", priority: "urgent" }), /priority/);
  assert.equal(getNextActions(db).length, 0);
  assert.equal(logSummary(db).length, 5);
  assert.ok(logSummary(db).every((entry) => entry === "create_task:failed"));
  db.close();
});

test("get_next_actions orders by due date, then priority, undated last", () => {
  const db = openDb(":memory:");
  createTask(db, { title: "No date, high", priority: "high" });
  createTask(db, { title: "Later, low", dueDate: "2026-12-20", priority: "low" });
  createTask(db, { title: "Soon, medium", dueDate: "2026-12-08" });
  createTask(db, { title: "Soon, high", dueDate: "2026-12-08", priority: "high" });
  const titles = getNextActions(db).map((task) => task.title);
  assert.deepEqual(titles, ["Soon, high", "Soon, medium", "Later, low", "No date, high"]);
  assert.equal(getNextActions(db, { limit: 2 }).length, 2);
  db.close();
});

test("get_next_actions rejects a bad limit", () => {
  const db = openDb(":memory:");
  assert.throws(() => getNextActions(db, { limit: 0 }), /limit/);
  assert.throws(() => getNextActions(db, { limit: 2.5 }), /limit/);
  assert.throws(() => getNextActions(db, { limit: 51 }), /limit/);
  db.close();
});

test("tasks survive closing and reopening the database file", () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
  const path = join(dir, "test.db");
  try {
    const first = openDb(path);
    createTask(first, { title: "Survive a restart", priority: "high" });
    first.close(); // the "restart"

    const second = openDb(path);
    const tasks = getNextActions(second);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, "Survive a restart");
    assert.deepEqual(logSummary(second), ["create_task:confirmed"]);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});