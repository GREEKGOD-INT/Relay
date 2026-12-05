import { isValidDate } from "./schedule.js";

const PRIORITIES = ["low", "medium", "high"];

// Rows from node:sqlite have no prototype, so copy them into plain objects.
function toTask(row) {
  return {
    id: row.id,
    title: row.title,
    dueDate: row.due_date,
    priority: row.priority,
    status: row.status,
    createdAt: row.created_at,
  };
}

function logAction(db, tool, status, taskId, detail) {
  db.prepare(
    "INSERT INTO ActionLog (tool, status, task_id, detail, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(tool, status, taskId, detail, new Date().toISOString());
}

export function createTask(db, { title, dueDate, priority = "medium" } = {}) {
  try {
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    if (cleanTitle.length === 0 || cleanTitle.length > 200) {
      throw new Error("Title is required and must be 1 to 200 characters.");
    }
    if (dueDate !== undefined && !isValidDate(dueDate)) {
      throw new Error(`Invalid dueDate "${dueDate}". Use YYYY-MM-DD.`);
    }
    if (!PRIORITIES.includes(priority)) {
      throw new Error(`Invalid priority "${priority}". Use low, medium or high.`);
    }

    const result = db
      .prepare(
        "INSERT INTO Task (title, due_date, priority, created_at) VALUES (?, ?, ?, ?)"
      )
      .run(cleanTitle, dueDate ?? null, priority, new Date().toISOString());
    const id = Number(result.lastInsertRowid);

    logAction(db, "create_task", "confirmed", id, `Created task "${cleanTitle}"`);
    return toTask(db.prepare("SELECT * FROM Task WHERE id = ?").get(id));
  } catch (error) {
    try {
      logAction(db, "create_task", "failed", null, error.message);
    } catch {
      // If logging fails too, report the original error.
    }
    throw error;
  }
}

// Open tasks first by due date (undated last), then priority, then oldest.
export function getNextActions(db, { limit = 5 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("limit must be a whole number from 1 to 50.");
  }
  const rows = db
    .prepare(
      `SELECT * FROM Task
       WHERE status = 'open'
       ORDER BY (due_date IS NULL), due_date ASC,
                CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                id ASC
       LIMIT ?`
    )
    .all(limit);
  return rows.map(toTask);
}