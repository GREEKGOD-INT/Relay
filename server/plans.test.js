import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlanStore } from "./plans.js";

test("a plan can be taken once, so it can never run twice", () => {
  const store = createPlanStore();
  const id = store.add({ hello: "world" });
  assert.deepEqual(store.take(id), { hello: "world" });
  assert.equal(store.take(id), null);
});

test("an unknown plan id returns null", () => {
  const store = createPlanStore();
  assert.equal(store.take("plan_does-not-exist"), null);
});

test("a plan expires after its time limit", () => {
  let time = 1000;
  const store = createPlanStore({ ttlMs: 500, now: () => time });
  const id = store.add("pending");
  time = 1400;
  assert.equal(store.size, 1);
  time = 1600;
  assert.equal(store.take(id), null);
  assert.equal(store.size, 0);
});

test("the store drops the oldest plan when it is full", () => {
  const store = createPlanStore({ maxSize: 2 });
  const first = store.add("one");
  const second = store.add("two");
  const third = store.add("three");
  assert.equal(store.take(first), null);
  assert.equal(store.take(second), "two");
  assert.equal(store.take(third), "three");
});