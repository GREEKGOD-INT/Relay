import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "./db.js";
import { createTask, getNextActions } from "./tasks.js";
import { seedDemo } from "./seed.js";

const count = (db, table) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);

test("an empty database gets five demo tasks dated from today", () => {
  const db = openDb(":memory:");
  const result = seedDemo(db, { today: "2026-12-29" });

  assert.equal(result.seeded, true);
  assert.equal(result.created.length, 5);
  assert.deepEqual(
    getNextActions(db).map((task) => task.title),
    [
      "Rehearse the presentation",
      "Send slides to the team",
      "Review project feedback",
      "Book a room for the demo",
      "Write the weekly summary",
    ]
  );
  assert.equal(getNextActions(db)[0].dueDate, "2026-12-30");
  db.close();
});

test("dates roll over the end of a month and year correctly", () => {
  const db = openDb(":memory:");
  const { created } = seedDemo(db, { today: "2026-12-31" });
  assert.equal(created[0].dueDate, "2027-01-01");
  assert.equal(created[2].dueDate, "2027-01-02");
  assert.equal(created[3].dueDate, "2027-01-03");
  db.close();
});

test("a database that already has tasks is left alone without reset", () => {
  const db = openDb(":memory:");
  createTask(db, { title: "My own task" });

  const result = seedDemo(db, { today: "2026-12-29" });

  assert.equal(result.seeded, false);
  assert.equal(result.existing, 1);
  assert.deepEqual(getNextActions(db).map((task) => task.title), ["My own task"]);
  db.close();
});

test("reset replaces everything, restarts the ids and writes a clean action log", () => {
  const db = openDb(":memory:");
  createTask(db, { title: "Old task one" });
  createTask(db, { title: "Old task two" });

  const result = seedDemo(db, { reset: true, today: "2026-12-29" });

  assert.equal(result.seeded, true);
  assert.equal(result.created[0].id, 1);
  assert.equal(count(db, "Task"), 5);
  assert.equal(count(db, "ActionLog"), 5);
  assert.ok(getNextActions(db).every((task) => !task.title.startsWith("Old task")));
  db.close();
});

test("an invalid date stops the seed before anything is changed", () => {
  const db = openDb(":memory:");
  assert.throws(() => seedDemo(db, { today: "tomorrow" }), /Invalid today/);
  assert.equal(count(db, "Task"), 0);
  db.close();
});