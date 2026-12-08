import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "../../src/docs/openapi";

const committedPath = fileURLToPath(new URL("../../docs/openapi.json", import.meta.url));

describe("docs/openapi.json", () => {
  it("matches the generated document (run `pnpm docs:generate` after editing src/docs/ or a schema it documents)", () => {
    const committed: unknown = JSON.parse(readFileSync(committedPath, "utf8"));
    // Round-trip through JSON, as src/docs/generate.ts writes it.
    expect(committed).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
  });
});
