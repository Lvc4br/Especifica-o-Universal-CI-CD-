import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const allowedArgs = new Set(["--check"]);
if (process.argv.slice(2).some(arg => !allowedArgs.has(arg))) {
  throw new Error("Usage: node scripts/generate-adapter-projections.mjs [--check]");
}

const catalogPath = path.join(root, "shared/contracts/adapters/adapter-catalog.v1.json");
const schemaPath = path.join(root, "Schemas/ups.schema.json");
const enginePath = path.join(root, "Modules/Engine/Ups.ps1");

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const ids = catalog.adapters.map(adapter => adapter.id);
if (catalog.schemaVersion !== "1.0" || ids.length === 0 || new Set(ids).size !== ids.length) {
  throw new Error("Adapter catalog must have schemaVersion 1.0 and unique non-empty IDs.");
}
for (const id of ids) {
  if (!/^[a-z][a-z0-9-]+$/.test(id)) throw new Error("Unsafe adapter ID in catalog: " + id);
}

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
if (!schema.properties?.steps?.items?.properties?.adapter) {
  throw new Error("UPS schema adapter enum location was not found.");
}
schema.properties.steps.items.properties.adapter.enum = ids;
const expectedSchema = JSON.stringify(schema, null, 2) + "\n";

const engine = fs.readFileSync(enginePath, "utf8");
const allowlistPattern = /function Get-CicdUpsAllowedAdapters\s*\{\s*@\([\s\S]*?\)\s*\}/;
if (!allowlistPattern.test(engine)) throw new Error("PowerShell UPS adapter allowlist function was not found.");
const lines = ids.map(id => "        \"" + id + "\"");
const allowlist = "function Get-CicdUpsAllowedAdapters {\n    @(\n" + lines.join(",\n") + "\n    )\n}";
const expectedEngine = engine.replace(allowlistPattern, allowlist);

const currentSchema = fs.readFileSync(schemaPath, "utf8");
const currentEngine = engine;
const mismatches = [];
if (currentSchema !== expectedSchema) mismatches.push("Schemas/ups.schema.json");
if (currentEngine !== expectedEngine) mismatches.push("Modules/Engine/Ups.ps1");

if (checkOnly) {
  if (mismatches.length) {
    console.error("Adapter catalog projections are stale: " + mismatches.join(", "));
    process.exitCode = 1;
  } else {
    console.log("Adapter catalog projections are synchronized (" + ids.length + " IDs).");
  }
} else {
  fs.writeFileSync(schemaPath, expectedSchema, "utf8");
  fs.writeFileSync(enginePath, expectedEngine, "utf8");
  console.log("Generated adapter projections for " + ids.length + " IDs.");
}
