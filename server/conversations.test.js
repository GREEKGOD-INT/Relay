import { test } from "node:test";
import assert from "node:assert/strict";
import { createConversationStore, trimHistory } from "./conversations.js";

const user = (text) => ({ role: "user", parts: [{ text }] });
const model = (text) => ({ role: "model", parts: [{ text }] });
const call = () => ({ role: "model", parts: [{ functionCall: { name: "get_schedule", args: {} } }] });
const result = () => ({ role: "user", parts: [{ functionResponse: { name: "get_schedule", response: {} } }] });

test("a new conversation starts empty and can be saved and read back", () => {
  const store = createConversationStore();
  const id = store.create();
  assert.deepEqual(store.get(id), { history: [], planId: null });

  store.set(id, { history: [user("hi"), model("hello")], planId: "plan_1" });
  const saved = store.get(id);
  assert.equal(saved.history.length, 2);
  assert.equal(saved.planId, "plan_1");
});

test("reading a conversation gives a copy, so callers cannot change the stored one", () => {
  const store = createConversationStore();
  const id = store.create();
  store.set(id, { history: [user("hi"), model("hello")] });
  store.get(id).history.push(user("sneaky"));
  assert.equal(store.get(id).history.length, 2);
});

test("an unknown conversation id returns null", () => {
  const store = createConversationStore();
  assert.equal(store.get("conv_missing"), null);
});

test("a conversation expires after its time limit", () => {
  let time = 1000;
  const store = createConversationStore({ ttlMs: 500, now: () => time });
  const id = store.create();
  time = 1400;
  assert.notEqual(store.get(id), null);
  time = 1600;
  assert.equal(store.get(id), null);
});

test("saving a turn extends the conversation's life", () => {
  let time = 1000;
  const store = createConversationStore({ ttlMs: 500, now: () => time });
  const id = store.create();
  time = 1400;
  store.set(id, { history: [user("hi"), model("hello")] });
  time = 1800; // past the original expiry, within the new one
  assert.notEqual(store.get(id), null);
});

test("the store drops the oldest conversation when it is full", () => {
  const store = createConversationStore({ maxSize: 2 });
  const first = store.create();
  const second = store.create();
  const third = store.create();
  assert.equal(store.get(first), null);
  assert.notEqual(store.get(second), null);
  assert.notEqual(store.get(third), null);
});

test("a short history is left alone", () => {
  const history = [user("a"), model("b")];
  assert.equal(trimHistory(history, 10), history);
});

test("a long history is cut at a plain user message, never in the middle of a tool exchange", () => {
  const history = [
    user("one"), model("1"),
    user("two"), call(), result(), model("2"),
    user("three"), model("3"),
  ];
  // keeping the last 4 would start at result(), so it moves on to "three"
  const trimmed = trimHistory(history, 4);
  assert.deepEqual(trimmed.map((turn) => turn.role), ["user", "model"]);
  assert.equal(trimmed[0].parts[0].text, "three");
});

test("if the recent turns hold no plain user message, it goes back to the last one", () => {
  const history = [user("one"), model("1"), user("two"), call(), result(), call(), result(), model("2")];
  const trimmed = trimHistory(history, 3);
  assert.equal(trimmed[0].parts[0].text, "two");
});

test("saving trims a very long conversation", () => {
  const store = createConversationStore({ maxMessages: 4 });
  const id = store.create();
  const history = [];
  for (let i = 0; i < 10; i++) history.push(user(`q${i}`), model(`a${i}`));
  store.set(id, { history });
  const saved = store.get(id).history;
  assert.ok(saved.length <= 4);
  assert.equal(saved[0].role, "user");
});