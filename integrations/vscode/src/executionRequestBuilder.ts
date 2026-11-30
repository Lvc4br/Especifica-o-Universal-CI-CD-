import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { buildWorkspaceSnapshotManifest } from "./workspaceSnapshot";
import {
  convertWorkflowGraphToUps,
  validateExecutionPolicy,
  validateExecutionRequest,
  type AdapterCatalogDocument,
  type AdapterCatalogEntry,
  type ExecutionPolicy,
  type ExecutionRequest
} from "@universal-cicd/contracts";

export interface ExecutionRequestBuildInput {
  graphJson: string;
  catalogJson: string;
  workspaceRootPath: string;
  projectFilePaths?: readonly string[];
  policy: ExecutionPolicy;
  requestIdPrefix: string;
  createdAt: string;
}

export interface ExecutionRequestBuildIssue {
  code: string;
  path: string;
  message: string;
}

export interface ExecutionRequestBuildResult {
  valid: boolean;
  requests: ExecutionRequest[];
  issues: ExecutionRequestBuildIssue[];
}

interface GraphStep {
  id: string;
  run: { executable: string; args: string[]; cwd?: string; env?: Record<string, string> };
  timeoutSeconds?: number;
}
interface GraphDocument {
  jobs: Record<string, { steps: GraphStep[] }>;
}
interface ResolvedCommand { tool: string; args: string[]; }

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function add(issues: ExecutionRequestBuildIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}
function safeRelativePath(value: string): boolean {
  if (!value || value.length > 1024 || value.startsWith("/") || value.startsWith("\\") ||
      /^[A-Za-z]:/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const normalized = value.replace(/\\/g, "/");
  return normalized.split("/").every(part => part.length > 0 && part !== "." && part !== "..");
}
function withinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}
function slugStepId(jobId: string, stepId: string): string {
  let value = (jobId + "-" + stepId).toLowerCase()
    .replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z]/.test(value)) value = "step-" + value;
  return value;
}
function resolveCatalogCommand(
  adapter: AdapterCatalogEntry,
  projectFiles: ReadonlySet<string>
): ResolvedCommand | undefined {
  if (adapter.tool !== undefined && adapter.arguments !== undefined) {
    return { tool: adapter.tool, args: [...adapter.arguments] };
  }
  let fallback: { tool: string; arguments: string[] } | undefined;
  for (const variant of adapter.variants ?? []) {
    if (variant.when.fileExists !== undefined &&
        projectFiles.has(variant.when.fileExists.replace(/\\/g, "/"))) {
      return { tool: variant.tool, args: [...variant.arguments] };
    }
    if (variant.when.default === true) fallback = variant;
  }
  return fallback ? { tool: fallback.tool, args: [...fallback.arguments] } : undefined;
}

/**
 * Trusted-host builder. Workflow content is treated as untrusted data; executable
 * identity and arguments are taken only from an exact catalog match. This
 * function creates authorization requests, never grants approval or executes.
 */
export function buildTrustedExecutionRequests(
  input: ExecutionRequestBuildInput
): ExecutionRequestBuildResult {
  const issues: ExecutionRequestBuildIssue[] = [];
  const requests: ExecutionRequest[] = [];
  if (!input || typeof input !== "object") {
    return { valid: false, requests, issues: [{ code: "REQUEST_INPUT", path: "$", message: "Input is required." }] };
  }
  if (typeof input.graphJson !== "string" || input.graphJson.length === 0 || input.graphJson.length > 2_000_000) {
    add(issues, "REQUEST_GRAPH_SIZE", "graphJson", "Workflow Graph JSON must be between 1 byte and 2 MB.");
  }
  if (typeof input.catalogJson !== "string" || input.catalogJson.length === 0 || input.catalogJson.length > 2_000_000) {
    add(issues, "REQUEST_CATALOG_SIZE", "catalogJson", "Adapter Catalog JSON must be between 1 byte and 2 MB.");
  }
  if (typeof input.requestIdPrefix !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(input.requestIdPrefix)) {
    add(issues, "REQUEST_ID_PREFIX", "requestIdPrefix", "A bounded trusted request ID prefix is required.");
  }
  if (typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))) {
    add(issues, "REQUEST_CREATED_AT", "createdAt", "A valid creation timestamp is required.");
  }
  const policyValidation = validateExecutionPolicy(input.policy);
  if (!policyValidation.valid) {
    for (const issue of policyValidation.issues) add(issues, issue.code, "policy." + issue.path, issue.message);
  } else {
    if (input.policy.defaultEffect !== "deny" ||
        input.policy.allowNetwork !== false ||
        input.policy.allowSecrets !== false ||
        input.policy.allowWorkspaceWrites !== false) {
      add(issues, "REQUEST_POLICY_UNSAFE", "policy", "Execution policy must remain default-deny with network, secrets and workspace writes disabled.");
    }
    if (!input.policy.allowedActions.includes("tool-execution") ||
        !input.policy.requireApprovalFor.includes("tool-execution")) {
      add(issues, "REQUEST_APPROVAL_REQUIRED", "policy", "Tool execution must be allowlisted and require trusted-host approval.");
    }
  }
  if (issues.length) return { valid: false, requests, issues };

  let graph: GraphDocument;
  let catalog: AdapterCatalogDocument;
  try {
    graph = JSON.parse(input.graphJson) as GraphDocument;
  } catch {
    add(issues, "REQUEST_GRAPH_JSON", "graphJson", "Workflow Graph JSON is malformed.");
    return { valid: false, requests, issues };
  }
  try {
    catalog = JSON.parse(input.catalogJson) as AdapterCatalogDocument;
  } catch {
    add(issues, "REQUEST_CATALOG_JSON", "catalogJson", "Adapter Catalog JSON is malformed.");
    return { valid: false, requests, issues };
  }

  let workspaceRoot: string;
  try {
    workspaceRoot = realpathSync(input.workspaceRootPath);
    if (!statSync(workspaceRoot).isDirectory()) throw new Error("not a directory");
  } catch {
    add(issues, "REQUEST_WORKSPACE_ROOT", "workspaceRootPath", "Workspace root must resolve to an existing directory.");
    return { valid: false, requests, issues };
  }

  const markerPaths = input.projectFilePaths ?? [];
  if (!Array.isArray(markerPaths) || markerPaths.length > 10_000) {
    add(issues, "REQUEST_MARKER_LIMIT", "projectFilePaths", "At most 10000 workspace marker paths may be supplied.");
    return { valid: false, requests, issues };
  }
  const projectFiles = new Set<string>();
  for (const [index, marker] of markerPaths.entries()) {
    if (typeof marker !== "string" || !safeRelativePath(marker)) {
      add(issues, "REQUEST_MARKER_PATH", "projectFilePaths[" + index + "]", "Marker path must be safe and workspace-relative.");
      continue;
    }
    try {
      const resolved = realpathSync(resolve(workspaceRoot, marker));
      if (!withinRoot(workspaceRoot, resolved) || !statSync(resolved).isFile()) {
        add(issues, "REQUEST_MARKER_ESCAPE", "projectFilePaths[" + index + "]", "Marker must be a file inside the canonical workspace.");
        continue;
      }
      projectFiles.add(marker.replace(/\\/g, "/"));
    } catch {
      add(issues, "REQUEST_MARKER_MISSING", "projectFilePaths[" + index + "]", "Declared marker does not resolve to an existing workspace file.");
    }
  }
  if (issues.length) return { valid: false, requests, issues };

  const conversion = convertWorkflowGraphToUps(graph, catalog, [...projectFiles]);
  if (!conversion.success || !conversion.document) {
    for (const issue of conversion.issues) add(issues, issue.code, issue.path, issue.message);
    return { valid: false, requests, issues };
  }

  const canonicalUri = pathToFileURL(workspaceRoot).href;
  const workspaceIdentityDigest = sha256(canonicalUri);
  let workspaceSnapshotDigest: string;
  try {
    workspaceSnapshotDigest = buildWorkspaceSnapshotManifest(workspaceRoot).digest;
  } catch (error) {
    const code = error instanceof RangeError ? "REQUEST_WORKSPACE_SNAPSHOT_LIMIT" : "REQUEST_WORKSPACE_SNAPSHOT";
    add(issues, code, "workspace.snapshotDigest", "Workspace content could not be safely snapshotted within the configured limits.");
    return { valid: false, requests: [], issues };
  }
  const documentDigest = sha256(input.graphJson);
  const catalogDigest = sha256(input.catalogJson);
  const sourceSteps = new Map<string, { jobId: string; step: GraphStep }>();
  for (const [jobId, job] of Object.entries(graph.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      sourceSteps.set(slugStepId(jobId, step.id), { jobId, step });
    }
  }

  const convertedSteps = conversion.document.steps as Array<{ id: string; adapter: string }>;
  for (const converted of convertedSteps) {
    const source = sourceSteps.get(converted.id);
    const adapter = catalog.adapters.find(entry => entry.id === converted.adapter);
    if (!source || !adapter) {
      add(issues, "REQUEST_SOURCE_MAPPING", "steps." + converted.id, "Converted step could not be mapped to one trusted source step and adapter.");
      continue;
    }
    if (!input.policy.allowedAdapterIds.includes(adapter.id)) {
      add(issues, "REQUEST_ADAPTER_DENIED", "steps." + converted.id, "Adapter is not allowlisted by the active execution policy.");
      continue;
    }
    const command = resolveCatalogCommand(adapter, projectFiles);
    if (!command || source.step.run.executable !== command.tool ||
        source.step.run.args.length !== command.args.length ||
        !command.args.every((arg, index) => arg === source.step.run.args[index])) {
      add(issues, "REQUEST_ADAPTER_MISMATCH", "steps." + converted.id, "Workflow command does not exactly match the selected trusted catalog adapter.");
      continue;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(command.tool)) {
      add(issues, "REQUEST_EXECUTABLE_ID", "steps." + converted.id, "Catalog executable must be a trusted executable identifier, not a path or command string.");
      continue;
    }

    const relativeCwd = source.step.run.cwd ?? ".";
    if (relativeCwd !== "." && !safeRelativePath(relativeCwd)) {
      add(issues, "REQUEST_CWD_PATH", "steps." + converted.id + ".cwd", "Working directory must be a safe workspace-relative path.");
      continue;
    }
    let workingDirectory: string;
    try {
      workingDirectory = realpathSync(resolve(workspaceRoot, relativeCwd));
      if (!withinRoot(workspaceRoot, workingDirectory) || !statSync(workingDirectory).isDirectory()) {
        add(issues, "REQUEST_CWD_ESCAPE", "steps." + converted.id + ".cwd", "Working directory must resolve to a directory inside the canonical workspace.");
        continue;
      }
    } catch {
      add(issues, "REQUEST_CWD_MISSING", "steps." + converted.id + ".cwd", "Working directory must exist inside the workspace.");
      continue;
    }

    const timeoutMs = Math.min(
      input.policy.maxTimeoutMs,
      source.step.timeoutSeconds === undefined
        ? input.policy.maxTimeoutMs
        : source.step.timeoutSeconds * 1000
    );
    const request: ExecutionRequest = {
      protocolVersion: "1",
      requestId: "req-" + sha256(input.requestIdPrefix + ":" + source.jobId + ":" + source.step.id).slice(0, 32),
      createdAt: input.createdAt,
      workspace: { canonicalUri, identityDigest: workspaceIdentityDigest, snapshotDigest: workspaceSnapshotDigest },
      source: {
        format: "universal-workflow-graph",
        version: "1",
        documentDigest,
        jobId: source.jobId,
        stepId: source.step.id
      },
      adapter: { id: adapter.id, version: catalog.schemaVersion, catalogDigest },
      invocation: {
        executableId: command.tool,
        args: [...command.args],
        workingDirectory,
        environmentKeys: []
      },
      action: ["tool-execution"],
      limits: {
        timeoutMs,
        maxStdoutBytes: input.policy.maxStdoutBytes,
        maxStderrBytes: input.policy.maxStderrBytes,
        maxProcesses: 1
      },
      policyRevision: input.policy.revision
    };
    const validation = validateExecutionRequest(request);
    if (!validation.valid) {
      for (const issue of validation.issues) add(issues, issue.code, "request." + issue.path, issue.message);
      continue;
    }
    requests.push(request);
  }

  if (issues.length || requests.length !== convertedSteps.length) {
    return { valid: false, requests: [], issues };
  }
  return { valid: true, requests, issues: [] };
}
