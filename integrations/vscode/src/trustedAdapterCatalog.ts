import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type {
  TrustedAdapterInvocation,
  TrustedExecutionAdapter,
  TrustedWorkflowStep
} from "./trustedExecutionRequestBuilder.js";

type JsonRecord = Record<string, unknown>;
interface CatalogVariant {
  when: { fileExists: string } | { default: true };
  tool: string;
  arguments: string[];
}
interface CatalogAdapter {
  id: string;
  ecosystem: string;
  category: "quality" | "test" | "build" | "security" | "delivery";
  tool?: string;
  arguments?: string[];
  variants?: CatalogVariant[];
}
interface CatalogDocument {
  schemaVersion: "1.0";
  kind: "universal-adapter-catalog";
  description?: string;
  adapters: CatalogAdapter[];
}
export interface TrustedAdapterCatalog {
  readonly schemaVersion: "1.0";
  readonly digest: string;
  readonly adapters: readonly CatalogAdapter[];
  resolveAdapter(
    step: Readonly<TrustedWorkflowStep>,
    workspaceRoot: string
  ): Promise<TrustedExecutionAdapter | undefined>;
}

const ROOT_KEYS = ["schemaVersion", "kind", "description", "adapters"];
const ADAPTER_KEYS = ["id", "ecosystem", "category", "tool", "arguments", "variants"];
const VARIANT_KEYS = ["when", "tool", "arguments"];

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function hasOnlyKeys(value: JsonRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}
function assertString(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > max ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError("Adapter catalog contains an invalid " + label + ".");
  }
}
function assertArguments(value: unknown, label: string): asserts value is string[] {
  if (!Array.isArray(value) || value.length > 100 ||
      !value.every(argument => typeof argument === "string" &&
        argument.length <= 200 && !/[\u0000]/.test(argument))) {
    throw new TypeError("Adapter catalog contains invalid " + label + ".");
  }
}
function validateMarker(marker: unknown): asserts marker is string {
  assertString(marker, "fileExists marker", 240);
  if (path.isAbsolute(marker) || /^[A-Za-z]:[\\/]/.test(marker) ||
      marker.startsWith("\\\\") ||
      marker.split(/[\\/]/).some(part => part === ".." || part === "")) {
    throw new TypeError("Adapter catalog contains an unsafe fileExists marker.");
  }
}
function validateCatalog(value: unknown): asserts value is CatalogDocument {
  if (!isRecord(value) || !hasOnlyKeys(value, ROOT_KEYS) ||
      value.schemaVersion !== "1.0" || value.kind !== "universal-adapter-catalog" ||
      !Array.isArray(value.adapters) || value.adapters.length < 1 || value.adapters.length > 500) {
    throw new TypeError("Adapter catalog root is invalid.");
  }
  if (value.description !== undefined) assertString(value.description, "description", 500);
  const ids = new Set<string>();
  for (const raw of value.adapters) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ADAPTER_KEYS)) {
      throw new TypeError("Adapter catalog contains an invalid adapter object.");
    }
    assertString(raw.id, "adapter ID", 64);
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(raw.id) || ids.has(raw.id)) {
      throw new TypeError("Adapter catalog contains a duplicate or invalid adapter ID.");
    }
    ids.add(raw.id);
    assertString(raw.ecosystem, "ecosystem", 40);
    if (!/^[A-Za-z0-9._+-]+$/.test(raw.ecosystem)) {
      throw new TypeError("Adapter catalog ecosystem contains unsupported characters.");
    }
    if (!["quality", "test", "build", "security", "delivery"].includes(String(raw.category))) {
      throw new TypeError("Adapter catalog category is invalid.");
    }
    const hasVariants = raw.variants !== undefined;
    if (hasVariants) {
      if (!Array.isArray(raw.variants) || raw.variants.length < 1 || raw.variants.length > 20 ||
          raw.tool !== undefined || raw.arguments !== undefined) {
        throw new TypeError("Adapter catalog variants conflict with static tool/arguments.");
      }
      let defaultCount = 0;
      for (const variant of raw.variants) {
        if (!isRecord(variant) || !hasOnlyKeys(variant, VARIANT_KEYS)) {
          throw new TypeError("Adapter catalog contains an invalid variant.");
        }
        assertString(variant.tool, "variant tool", 120);
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(variant.tool)) {
          throw new TypeError("Adapter catalog variant tool is not a stable executable ID.");
        }
        assertArguments(variant.arguments, "variant arguments");
        if (!isRecord(variant.when) || Object.keys(variant.when).length !== 1) {
          throw new TypeError("Adapter catalog variant condition is invalid.");
        }
        if (hasOnlyKeys(variant.when, ["fileExists"]) && "fileExists" in variant.when) {
          validateMarker(variant.when.fileExists);
        } else if (hasOnlyKeys(variant.when, ["default"]) && variant.when.default === true) {
          defaultCount += 1;
        } else {
          throw new TypeError("Adapter catalog variant condition is unsupported.");
        }
      }
      if (defaultCount !== 1) throw new TypeError("Every variant adapter must have exactly one default fallback.");
    } else {
      assertString(raw.tool, "tool", 120);
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(raw.tool)) {
        throw new TypeError("Adapter catalog tool is not a stable executable ID.");
      }
      assertArguments(raw.arguments, "arguments");
    }
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as unknown as JsonRecord)) deepFreeze(child);
  }
  return value;
}
function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." &&
    !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}
function sameArguments(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
function stepMatches(step: Readonly<TrustedWorkflowStep>, tool: string, args: readonly string[]): boolean {
  const run = step.run as Record<string, unknown>;
  if (run.executable !== tool || !Array.isArray(run.args) || !sameArguments(run.args as string[], args)) return false;
  if (run.cwd !== undefined && run.cwd !== "." && run.cwd !== "") return false;
  if (run.env !== undefined && (!isRecord(run.env) || Object.keys(run.env).length !== 0)) return false;
  return true;
}

async function selectCommand(adapter: CatalogAdapter, workspaceRoot: string): Promise<{ tool: string; args: string[] } | undefined> {
  if (adapter.tool !== undefined && adapter.arguments !== undefined) {
    return { tool: adapter.tool, args: [...adapter.arguments] };
  }
  let fallback: CatalogVariant | undefined;
  for (const variant of adapter.variants ?? []) {
    if ("default" in variant.when) {
      fallback = variant;
      continue;
    }
    const markerPath = path.resolve(workspaceRoot, ...variant.when.fileExists.split(/[\\/]/));
    if (!isWithin(workspaceRoot, markerPath)) throw new Error("Adapter marker escaped the workspace.");
    try {
      const physicalMarker = await realpath(markerPath);
      if (!isWithin(workspaceRoot, physicalMarker)) {
        throw new Error("Adapter marker resolves outside the physical workspace.");
      }
      if ((await stat(physicalMarker)).isFile()) return { tool: variant.tool, args: [...variant.arguments] };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  return fallback ? { tool: fallback.tool, args: [...fallback.arguments] } : undefined;
}

export function parseTrustedAdapterCatalog(raw: string): TrustedAdapterCatalog {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new TypeError("Packaged adapter catalog is not valid JSON."); }
  validateCatalog(parsed);
  const document = deepFreeze(parsed as CatalogDocument);
  const digest = createHash("sha256").update(raw, "utf8").digest("hex");

  return Object.freeze({
    schemaVersion: document.schemaVersion,
    digest,
    adapters: document.adapters,
    async resolveAdapter(
      step: Readonly<TrustedWorkflowStep>,
      workspaceRoot: string
    ): Promise<TrustedExecutionAdapter | undefined> {
      const matches: CatalogAdapter[] = [];
      for (const adapter of document.adapters) {
        if (adapter.variants) {
          const run = step.run as Record<string, unknown>;
          const args = Array.isArray(run.args) ? run.args as string[] : [];
          if (!adapter.variants.some(variant => variant.tool === run.executable && sameArguments(variant.arguments, args))) continue;
        } else if (!stepMatches(step, adapter.tool as string, adapter.arguments as string[])) {
          continue;
        }
        const selected = await selectCommand(adapter, workspaceRoot);
        if (selected && stepMatches(step, selected.tool, selected.args)) matches.push(adapter);
      }
      let selectedAdapter = matches[0];
      if (matches.length > 1) {
        const explicitIdMatch = matches.filter(adapter => adapter.id === step.id);
        if (explicitIdMatch.length !== 1) {
          throw new Error("Workflow step matches multiple trusted catalog adapters; set its step ID to one exact catalog adapter ID or make the command unique.");
        }
        selectedAdapter = explicitIdMatch[0];
      }
      if (!selectedAdapter) return undefined;

      const sideEffects = [
        "Runs the catalog-pinned tool with an exact argument vector.",
        "May read project files and invoke project-defined plugins, scripts, or hooks."
      ];
      return {
        id: selectedAdapter.id,
        version: "1.0.0",
        catalogDigest: digest,
        displayName: selectedAdapter.ecosystem + " " + selectedAdapter.category + " (" + selectedAdapter.id + ")",
        effectsKnown: true,
        knownSideEffects: sideEffects,
        mayRunProjectCode: true,
        async buildInvocation(currentStep, currentWorkspaceRoot): Promise<TrustedAdapterInvocation> {
          const selected = await selectCommand(selectedAdapter, currentWorkspaceRoot);
          if (!selected || !stepMatches(currentStep, selected.tool, selected.args)) {
            throw new Error("Workflow step no longer matches the trusted catalog adapter.");
          }
          return {
            executableId: selected.tool,
            args: [...selected.args],
            workingDirectory: currentWorkspaceRoot,
            environmentKeys: []
          };
        }
      };
    }
  });
}

/** Load only the adapter catalog staged inside the installed extension package. */
export async function loadTrustedAdapterCatalog(extensionPath: string): Promise<TrustedAdapterCatalog> {
  const physicalExtensionPath = await realpath(extensionPath);
  const catalogPath = path.join(
    physicalExtensionPath, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json"
  );
  const physicalCatalogPath = await realpath(catalogPath);
  if (!isWithin(physicalExtensionPath, physicalCatalogPath) ||
      !(await stat(physicalCatalogPath)).isFile()) {
    throw new Error("Packaged adapter catalog is missing or outside the installed extension.");
  }
  const raw = await readFile(physicalCatalogPath, "utf8");
  return parseTrustedAdapterCatalog(raw);
}
