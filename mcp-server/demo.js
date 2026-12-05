// Tries the task functions against the real database file, no MCP client needed.
//   node demo.js create "Prepare slides" 2026-12-08 high
//   node demo.js next
import { openDb } from "./db.js";
import { createTask, getNextActions } from "./tasks.js";

const [command, ...args] = process.argv.slice(2);
const db = openDb();

try {
  if (command === "create") {
    const [title, dueDate, priority] = args;
    console.log(createTask(db, { title, dueDate, priority }));
  } else if (command === "next") {
    console.log(getNextActions(db));
  } else {
    console.log('Usage:\n  node demo.js create "Title" [YYYY-MM-DD] [low|medium|high]\n  node demo.js next');
  }
} catch (error) {
  console.error("Error:", error.message);
  process.exitCode = 1;
} finally {
  db.close();
}