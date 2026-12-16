/**
 * Loads the server's `.env` (from the working directory, where `pnpm test:integration`
 * runs) into `process.env` before setup.ts's other imports run. Variables already set win.
 * No `.env` is fine.
 */
try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
