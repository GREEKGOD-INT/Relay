import { createTask } from "./tasks.js";
import { isValidDate } from "./schedule.js";

function addDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

// Demo tasks are dated relative to today, so a demo always looks current.
function demoTasks(today) {
  return [
    { title: "Rehearse the presentation", dueDate: addDays(today, 1), priority: "high" },
    { title: "Send slides to the team", dueDate: addDays(today, 1), priority: "medium" },
    { title: "Review project feedback", dueDate: addDays(today, 2), priority: "medium" },
    { title: "Book a room for the demo", dueDate: addDays(today, 3), priority: "low" },
    { title: "Write the weekly summary", priority: "low" },
  ];
}

// Puts known demo tasks in the database. It never deletes anything unless
// `reset` is true; without it, a database that already has tasks is left alone.
export function seedDemo(db, { reset = false, today } = {}) {
  if (!isValidDate(today)) {
    throw new Error(`Invalid today "${today}". Use YYYY-MM-DD.`);
  }
  const existing = Number(db.prepare("SELECT COUNT(*) AS count FROM Task").get().count);
  if (existing > 0 && !reset) {
    return { seeded: false, existing, created: [] };
  }

  db.exec("BEGIN");
  try {
    if (reset) {
      // ActionLog points at Task, so it goes first. Clearing sqlite_sequence
      // makes the ids start again at 1.
      db.exec(
        "DELETE FROM ActionLog; DELETE FROM Task; DELETE FROM sqlite_sequence WHERE name IN ('Task', 'ActionLog');"
      );
    }
    const created = demoTasks(today).map((task) => createTask(db, task));
    db.exec("COMMIT");
    return { seeded: true, existing, created };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}