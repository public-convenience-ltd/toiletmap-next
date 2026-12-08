import { mkdirSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { buildOpenApiDocument } from "./openapi";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const OUTPUT_DIR = resolve(__dirname, "../../docs");
const OUTPUT_PATH = resolve(OUTPUT_DIR, "openapi.json");

mkdirSync(OUTPUT_DIR, { recursive: true });
writeFileSync(OUTPUT_PATH, JSON.stringify(buildOpenApiDocument(), null, 2));

console.log(`OpenAPI document written to ${OUTPUT_PATH}`);
