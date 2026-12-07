#!/usr/bin/env bash
# One-time local setup (`pnpm bootstrap`): installs dependencies, copies the
# example env files that are missing (never overwrites), generates the Prisma
# clients and starts local Supabase (Docker must be running). Safe to re-run.
set -euo pipefail

cd "$(dirname "$0")/.."

pnpm install --frozen-lockfile

for example in apps/toiletmap-server/.env.example apps/toiletmap-server/.dev.vars.example \
  apps/toiletmap-client/.dev.vars.example; do
  target=${example%.example}
  if [ -e "$target" ]; then
    echo "bootstrap: $target exists, leaving it alone"
  else
    cp "$example" "$target"
    echo "bootstrap: created $target from $example"
  fi
done

pnpm --filter toiletmap-server prisma:generate
pnpm --filter toiletmap-server supabase:start
# A stack that was already running may predate newer migrations (non-destructive).
pnpm --filter toiletmap-server exec supabase migration up --local

echo "bootstrap: done. Start everything with \`pnpm dev\`."
