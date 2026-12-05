// Sample schedule logic. No MCP code here, so it can be tested on its own.

const WEEKDAY_EVENTS = [
  { start: "09:30", end: "10:00", title: "Team standup" },
  { start: "11:00", end: "12:00", title: "Project review" },
  { start: "14:00", end: "15:00", title: "Presentation rehearsal" },
];

const WEEKEND_EVENTS = [
  { start: "10:00", end: "11:00", title: "Personal time" },
];

// True only for real calendar dates written as YYYY-MM-DD.
export function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

// Same date in, same events out. Throws on an invalid date.
export function getSchedule(date) {
  if (!isValidDate(date)) {
    throw new Error(
      `Invalid date "${date}". Use YYYY-MM-DD, for example 2026-12-06.`
    );
  }
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const template = weekday === 0 || weekday === 6 ? WEEKEND_EVENTS : WEEKDAY_EVENTS;
  return template.map((event, index) => ({
    id: `${date}-${index + 1}`,
    date,
    ...event,
  }));
}