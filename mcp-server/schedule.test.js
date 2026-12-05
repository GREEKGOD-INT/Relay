import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchedule, isValidDate } from "./schedule.js";

test("accepts real dates and rejects impossible or badly formatted ones", () => {
  assert.equal(isValidDate("2026-12-06"), true);
  assert.equal(isValidDate("2028-02-29"), true); // leap day
  assert.equal(isValidDate("2026-02-29"), false); // not a leap year
  assert.equal(isValidDate("2026-02-30"), false);
  assert.equal(isValidDate("2026-13-01"), false);
  assert.equal(isValidDate("06-12-2026"), false);
  assert.equal(isValidDate("tomorrow"), false);
  assert.equal(isValidDate(""), false);
  assert.equal(isValidDate(undefined), false);
});

test("a weekday returns three predictable events", () => {
  const events = getSchedule("2026-12-07"); // Monday
  assert.equal(events.length, 3);
  assert.equal(events[0].title, "Team standup");
  assert.equal(events[2].title, "Presentation rehearsal");
  assert.deepEqual(getSchedule("2026-12-07"), events);
});

test("a weekend returns one event", () => {
  const events = getSchedule("2026-12-06"); // Sunday
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Personal time");
});

test("an invalid date throws", () => {
  assert.throws(() => getSchedule("2026-02-30"), /Invalid date/);
});