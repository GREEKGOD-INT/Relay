import { randomUUID } from "node:crypto";

function isPlainUserTurn(turn) {
  return (
    turn?.role === "user" &&
    Array.isArray(turn.parts) &&
    turn.parts.length > 0 &&
    turn.parts.every((part) => typeof part.text === "string")
  );
}

// Keeps the most recent turns, but only ever starts at a plain user message,
// so a tool call is never separated from its result.
export function trimHistory(history, maxMessages) {
  if (history.length <= maxMessages) return history;
  const start = history.length - maxMessages;
  for (let i = start; i < history.length; i++) {
    if (isPlainUserTurn(history[i])) return history.slice(i);
  }
  for (let i = start - 1; i >= 0; i--) {
    if (isPlainUserTurn(history[i])) return history.slice(i);
  }
  return [];
}

// Remembers each conversation in memory only. Lost when the server restarts.
export function createConversationStore({
  ttlMs = 30 * 60 * 1000,
  maxSize = 200,
  maxMessages = 40,
  now = Date.now,
} = {}) {
  const items = new Map();

  function sweep() {
    const current = now();
    for (const [id, item] of items) {
      if (item.expiresAt <= current) items.delete(id);
    }
  }

  function makeRoom() {
    while (items.size >= maxSize) {
      items.delete(items.keys().next().value); // drop the oldest
    }
  }

  return {
    create() {
      sweep();
      makeRoom();
      const id = `conv_${randomUUID()}`;
      items.set(id, { value: { history: [], planId: null }, expiresAt: now() + ttlMs });
      return id;
    },
    get(id) {
      sweep();
      const item = items.get(id);
      if (!item) return null;
      return { history: [...item.value.history], planId: item.value.planId };
    },
    set(id, { history, planId = null }) {
      sweep();
      items.delete(id); // re-adding moves it to the "newest" end
      makeRoom();
      items.set(id, {
        value: { history: trimHistory(history, maxMessages), planId },
        expiresAt: now() + ttlMs,
      });
    },
    get size() {
      sweep();
      return items.size;
    },
  };
}