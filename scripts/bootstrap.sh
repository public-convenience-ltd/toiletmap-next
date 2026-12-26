#!/usr/bin/env bash
# One-time local setup (`pnpm bootstrap`): installs dependencies, turns on the
# git pre-commit hook, copies the server's .env.example if .env is missing (never
# overwrites), generates the Prisma clients and the Worker types and starts local
# Supabase (Docker must be running). Safe to re-run. Both workers' local settings are
# in env.development of their wrangler.jsonc, so no .dev.vars is needed.
set -euo pipefail

cd "$(dirname "$0")/.."

pnpm install --frozen-lockfile

# The pre-commit hook (Biome on staged files) lives in .husky/; git runs it from there.
if git rev-parse --git-dir >/dev/null 2>&1; then
  git config core.hooksPath .husky
fi

if [ -e apps/toiletmap-server/.env ]; then
  echo "bootstrap: apps/toiletmap-server/.env exists, leaving it alone"
else
  cp apps/toiletmap-server/.env.example apps/toiletmap-server/.env
  echo "bootstrap: created apps/toiletmap-server/.env from .env.example"
fi

pnpm --filter toiletmap-server prisma:generate
pnpm -r run cf-typegen
pnpm --filter toiletmap-server supabase:start
# A stack that was already running may predate newer migrations (non-destructive).
pnpm --filter toiletmap-server exec supabase migration up --local

echo "bootstrap: done. Start everything with \`pnpm dev\`."
