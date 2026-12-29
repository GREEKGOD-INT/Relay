import { randomUUID } from "node:crypto";

// Holds plans that are waiting for the user's approval, in memory only.
// A plan can be taken once, so approving twice can never run an action twice.
export function createPlanStore({ ttlMs = 10 * 60 * 1000, maxSize = 100, now = Date.now } = {}) {
  const items = new Map();

  function sweep() {
    const current = now();
    for (const [id, item] of items) {
      if (item.expiresAt <= current) items.delete(id);
    }
  }

  return {
    add(value) {
      sweep();
      if (items.size >= maxSize) {
        items.delete(items.keys().next().value); // drop the oldest
      }
      const id = `plan_${randomUUID()}`;
      items.set(id, { value, expiresAt: now() + ttlMs });
      return id;
    },
    take(id) {
      sweep();
      const item = items.get(id);
      if (!item) return null;
      items.delete(id);
      return item.value;
    },
    get size() {
      sweep();
      return items.size;
    },
  };
}