// Fills the real database with demo tasks.
//   node seed-demo.js           adds them only if there are no tasks yet
//   node seed-demo.js --reset   deletes ALL current tasks and starts from the demo data
import { openDb } from "./db.js";
import { seedDemo } from "./seed.js";

const reset = process.argv.includes("--reset");
const now = new Date();
const today = [
  now.getFullYear(),
  String(now.getMonth() + 1).padStart(2, "0"),
  String(now.getDate()).padStart(2, "0"),
].join("-");

const db = openDb();
try {
  const result = seedDemo(db, { reset, today });
  if (!result.seeded) {
    console.log(`The database already has ${result.existing} task(s), so nothing was changed.`);
    console.log("Run with --reset to replace them with the demo data (this deletes your current tasks).");
  } else {
    console.log(`${reset ? "Reset the database and added" : "Added"} ${result.created.length} demo tasks:`);
    for (const task of result.created) {
      console.log(`  #${task.id} ${task.title} (${task.dueDate ?? "no due date"}, ${task.priority})`);
    }
  }
} catch (error) {
  console.error("Error:", error.message);
  process.exitCode = 1;
} finally {
  db.close();
}