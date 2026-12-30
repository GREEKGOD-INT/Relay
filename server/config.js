import { fileURLToPath } from "node:url";

// Load server/.env if it exists. Variables already set in the environment win.
try {
  process.loadEnvFile(fileURLToPath(new URL("./.env", import.meta.url)));
} catch {
  // No .env file: rely on real environment variables.
}

// Override with GEMINI_MODEL in .env if Google renames or retires this model.
export const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

export function getApiKey() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY is not set. Copy server/.env.example to server/.env and add your key."
    );
  }
  return key;
}