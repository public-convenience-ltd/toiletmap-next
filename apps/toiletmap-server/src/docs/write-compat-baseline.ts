/**
 * `pnpm api:baseline`: rewrites test/fixtures/api-compat/stable-surface.json from the current
 * OpenAPI document. Run it only for a deliberate change to the stable operations (a new one,
 * or a breaking change that followed the compatibility policy in the server README), so the
 * change shows in the pull request's diff.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSurface, stableSurface } from "./compatibility";
import { buildOpenApiDocument } from "./openapi";

const OUTPUT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../test/fixtures/api-compat/stable-surface.json",
);

// Round-trip through JSON, as docs/openapi.json is written.
const document = JSON.parse(JSON.stringify(buildOpenApiDocument()));
mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
writeFileSync(OUTPUT_PATH, formatSurface(stableSurface(document)));

console.log(`Stable API baseline written to ${OUTPUT_PATH}`);
