#!/usr/bin/env bash
# Runs the server's Vitest suites once, non-watch (projects: vitest.config.ts).
#
#   pnpm test               both projects: unit, then integration
#   pnpm test:unit          unit only: no database or Docker needed
#   pnpm test:integration   integration and admin tests: need the local Supabase
#                           stack (`pnpm supabase:start`) on port 54322, or
#                           CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE
#                           pointing at a migrated database
#
# Extra arguments are passed to vitest, e.g.
#   pnpm test:integration test/integration/loos.read.spec.ts
set -euo pipefail

cd "$(dirname "$0")/.."

# Every project imports src/, which needs the generated Prisma clients.
# Use the lockfile-pinned binaries rather than whatever npx resolves.
pnpm exec prisma generate --schema prisma/schema.prisma

# Drop a bare `--` (as in `pnpm test:unit -- <file>`): vitest would otherwise
# ignore the file filter after it and run the whole project.
args=()
for arg in "$@"; do
  [ "$arg" = "--" ] || args+=("$arg")
done
pnpm exec vitest run ${args[@]+"${args[@]}"}
