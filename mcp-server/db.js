import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The database file lives next to this code, whatever folder the server is
// started from. Set RELAY_DB_PATH to use a different file.
const DEFAULT_PATH = fileURLToPath(new URL("./data/relay.db", import.meta.url));

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS Task (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    due_date   TEXT,
    priority   TEXT NOT NULL DEFAULT 'medium'
               CHECK (priority IN ('low', 'medium', 'high')),
    status     TEXT NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'done')),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS ActionLog (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tool       TEXT NOT NULL,
    status     TEXT NOT NULL
               CHECK (status IN ('proposed', 'confirmed', 'failed')),
    task_id    INTEGER REFERENCES Task(id),
    detail     TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
`;

export function openDb(path = process.env.RELAY_DB_PATH || DEFAULT_PATH) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}