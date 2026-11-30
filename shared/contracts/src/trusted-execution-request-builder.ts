import {
  convertWorkflowGraphToUps,
  type AdapterCatalogDocument,
  type AdapterCatalogEntry
} from "./pipeline-format-converter";
import {
  validateExecutionPolicy,
  validateExecutionRequest,
  type ExecutionAction,
  type ExecutionPolicy,
  type ExecutionRequest
} from "./execution-authorization";

export interface TrustedExecutionRequestBuildIssue {
  code: string;
  path: string;
  message: string;
}

export interface TrustedExecutionRequestBuildInput {
  workflowGraph: unknown;
  adapterCatalog: unknown;
  projectFilePaths: readonly string[];
  workspace: { canonicalUri: string; identityDigest: string };
  documentDigest: string;
  catalogDigest: string;
  policy: unknown;
  createdAt: string;
  requestIdForStep(jobId: string, stepId: string): string;
  resolveWorkingDirectory(input: {
    workspaceUri: string;
    relativePath: string;
  }): { path: string; withinWorkspace: boolean };
}

export interface TrustedExecutionRequestBuildResult {
  valid: boolean;
  requests: ExecutionRequest[];
  issues: TrustedExecutionRequestBuildIssue[];
}

interface GraphStep {
  id: string;
  timeoutSeconds?: number;
  run: {
    executable: string;
    args: string[];
    cwd?: string;
    env?: Record<string, string>;
  };
}

interface GraphJob { needs?: string[]; steps: GraphStep[]; }
interface WorkflowGraph { jobs: Record<string, GraphJob>; }

function slugStepId(jobId: string, stepId: string): string {
  let value = (jobId + "-" + stepId).toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!/^[a-z]/.test(value)) value = "step-" + value;
  return value;
}

function addIssue(
  issues: TrustedExecutionRequestBuildIssue[],
  code: string,
  path: string,
  message: string
): void {
  issues.push({ code, path, message });
}

function resolveCatalogCommand(
  adapter: AdapterCatalogEntry,
  projectFiles: ReadonlySet<string>
): { tool: string; args: string[] } | undefined {
  if (adapter.tool !== undefined && adapter.arguments !== undefined) {
    return { tool: adapter.tool, args: adapter.arguments };
  }
  let fallback: { tool: string; args: string[] } | undefined;
  for (const variant of adapter.variants ?? []) {
    if (variant.when.fileExists !== undefined &&
        projectFiles.has(variant.when.fileExists.replace(/\\/g, "/"))) {
      return { tool: variant.tool, args: variant.arguments };
    }
    if (variant.when.default === true) {
      fallback = { tool: variant.tool, args: variant.arguments };
    }
  }
  return fallback;
}

function sameCommand(
  left: { executable: string; args: string[] },
  right: { tool: string; args: string[] }
): boolean {
  return left.executable === right.tool &&
    left.args.length === right.args.length &&
    left.args.every((argument, index) => argument === right.args[index]);
}

/**
 * Build host-owned, allowlisted execution requests from a validated graph.
 *
 * The graph's executable string is never copied into executableId. Instead,
 * the command must exactly match one catalog entry and the catalog's stable
 * adapter ID/version/actions become the execution identity. No environment
 * values are copied. Working-directory containment is delegated to a trusted
 * host resolver and must be explicitly confirmed for every step.
 *
 * This function only creates request documents; it does not approve them,
 * mint grants, launch processes, access secrets, or execute repository code.
 */
export function buildTrustedExecutionRequests(
  input: TrustedExecutionRequestBuildInput
): TrustedExecutionRequestBuildResult {
  const issues: TrustedExecutionRequestBuildIssue[] = [];
  const requests: ExecutionRequest[] = [];

  const policyValidation = validateExecutionPolicy(input.policy);
  if (!policyValidation.valid) {
    for (const issue of policyValidation.issues) {
      addIssue(issues, issue.code, "policy." + issue.path, issue.message);
    }
    return { valid: false, requests, issues };
  }

  if (!Array.isArray(input.projectFilePaths) || input.projectFilePaths.length > 10_000 ||
      input.projectFilePaths.some(path => typeof path !== "string")) {
    addIssue(issues, "EXECUTION_PROJECT_EVIDENCE", "projectFilePaths", "Project file evidence must contain at most 10000 string paths.");
    return { valid: false, requests, issues };
  }
  if (!input.workspace || typeof input.workspace.canonicalUri !== "string" ||
      !input.workspace.canonicalUri.trim() || input.workspace.canonicalUri.length > 2048 ||
      !/^[a-f0-9]{64}$/i.test(input.workspace.identityDigest ?? "")) {
    addIssue(issues, "EXECUTION_WORKSPACE_IDENTITY", "workspace", "A canonical workspace URI and trusted SHA-256 identity digest are required.");
    return { valid: false, requests, issues };
  }
  if (!/^[a-f0-9]{64}$/i.test(input.documentDigest) ||
      !/^[a-f0-9]{64}$/i.test(input.catalogDigest)) {
    addIssue(issues, "EXECUTION_SOURCE_DIGEST", "$", "Workflow document and adapter catalog SHA-256 digests are required.");
    return { valid: false, requests, issues };
  }
  if (typeof input.createdAt !== "string" || !Number.isFinite(Date.parse(input.createdAt))) {
    addIssue(issues, "EXECUTION_CREATED_AT", "createdAt", "A valid request creation timestamp is required.");
    return { valid: false, requests, issues };
  }
  if (typeof input.requestIdForStep !== "function" ||
      typeof input.resolveWorkingDirectory !== "function") {
    addIssue(issues, "EXECUTION_HOST_RESOLVER", "$", "Trusted request ID and workspace path resolvers are required.");
    return { valid: false, requests, issues };
  }

  const conversion = convertWorkflowGraphToUps(
    input.workflowGraph,
    input.adapterCatalog,
    input.projectFilePaths
  );
  if (!conversion.success) {
    for (const issue of conversion.issues.filter(item => item.severity === "error")) {
      addIssue(issues, issue.code, issue.path, issue.message);
    }
    return { valid: false, requests, issues };
  }

  const graph = input.workflowGraph as WorkflowGraph;
  const catalog = input.adapterCatalog as AdapterCatalogDocument;
  const policy = input.policy as ExecutionPolicy;
  const projectFiles = new Set(input.projectFilePaths.map(path => path.replace(/\\/g, "/")));

  const stepByGeneratedId = new Map<string, { jobId: string; step: GraphStep }>();
  for (const [jobId, job] of Object.entries(graph.jobs)) {
    for (const step of job.steps) {
      stepByGeneratedId.set(slugStepId(jobId, step.id), { jobId, step });
    }
  }
  const orderedSteps = (conversion.document?.steps ?? []) as Array<{ id: string }>;
  for (const convertedStep of orderedSteps) {
      const resolvedStep = stepByGeneratedId.get(convertedStep.id);
      if (!resolvedStep) {
        addIssue(issues, "EXECUTION_STEP_ORDER", "steps." + convertedStep.id, "Converted topological order could not be mapped back to the original workflow step.");
        continue;
      }
      const { jobId, step } = resolvedStep;
      const path = "jobs." + jobId + ".steps." + step.id;
      if (step.run.env && Object.keys(step.run.env).length > 0) {
        addIssue(issues, "EXECUTION_ENV_VALUES_DENIED", path + ".run.env", "Environment values are not accepted in execution requests.");
        continue;
      }

      const matches = catalog.adapters.filter(adapter => {
        const command = resolveCatalogCommand(adapter, projectFiles);
        return command !== undefined && sameCommand(step.run, command);
      });
      if (matches.length !== 1) {
        addIssue(issues, "EXECUTION_ADAPTER_MATCH", path + ".run", "Each step must match exactly one trusted adapter.");
        continue;
      }

      const adapter = matches[0];
      if (!adapter.version || !Array.isArray(adapter.actions) || adapter.actions.length === 0) {
        addIssue(issues, "EXECUTION_ADAPTER_METADATA", "catalog.adapters." + adapter.id, "Executable adapters require a version and explicit action classification.");
        continue;
      }
      if (!policy.allowedAdapterIds.includes(adapter.id)) {
        addIssue(issues, "EXECUTION_ADAPTER_DENIED", "catalog.adapters." + adapter.id, "Adapter is not allowlisted by the default-deny policy.");
        continue;
      }
      if (adapter.actions.some(action => !policy.allowedActions.includes(action))) {
        addIssue(issues, "EXECUTION_ACTION_DENIED", "catalog.adapters." + adapter.id + ".actions", "Adapter requests an action denied by policy.");
        continue;
      }

      const requestedTimeoutMs = step.timeoutSeconds === undefined
        ? policy.maxTimeoutMs
        : step.timeoutSeconds * 1000;
      if (requestedTimeoutMs > policy.maxTimeoutMs) {
        addIssue(issues, "EXECUTION_TIMEOUT_DENIED", path + ".timeoutSeconds", "Step timeout exceeds the policy maximum.");
        continue;
      }

      let resolvedDirectory: { path: string; withinWorkspace: boolean };
      try {
        resolvedDirectory = input.resolveWorkingDirectory({
          workspaceUri: input.workspace.canonicalUri,
          relativePath: step.run.cwd ?? "."
        });
      } catch {
        addIssue(issues, "EXECUTION_WORKDIR_RESOLUTION", path + ".run.cwd", "Host could not resolve the step working directory.");
        continue;
      }
      if (!resolvedDirectory || resolvedDirectory.withinWorkspace !== true ||
          typeof resolvedDirectory.path !== "string" ||
          !resolvedDirectory.path.trim() || resolvedDirectory.path.length > 2048 ||
          /[\\u0000-\\u001f\\u007f]/.test(resolvedDirectory.path)) {
        addIssue(issues, "EXECUTION_WORKDIR_ESCAPE", path + ".run.cwd", "Resolved working directory must remain inside the canonical workspace.");
        continue;
      }

      let requestId: string;
      try {
        requestId = input.requestIdForStep(jobId, step.id);
      } catch {
        addIssue(issues, "EXECUTION_REQUEST_ID", path, "Host could not allocate a request ID.");
        continue;
      }

      const request: ExecutionRequest = {
        protocolVersion: "1",
        requestId,
        createdAt: input.createdAt,
        workspace: {
          canonicalUri: input.workspace.canonicalUri,
          identityDigest: input.workspace.identityDigest
        },
        source: {
          format: "universal-workflow-graph",
          version: "1",
          documentDigest: input.documentDigest,
          jobId,
          stepId: step.id
        },
        adapter: {
          id: adapter.id,
          version: adapter.version,
          catalogDigest: input.catalogDigest
        },
        invocation: {
          executableId: adapter.id,
          args: [...resolveCatalogCommand(adapter, projectFiles)!.args],
          workingDirectory: resolvedDirectory.path,
          environmentKeys: []
        },
        action: [...adapter.actions] as ExecutionAction[],
        limits: {
          timeoutMs: requestedTimeoutMs,
          maxStdoutBytes: policy.maxStdoutBytes,
          maxStderrBytes: policy.maxStderrBytes,
          maxProcesses: policy.maxProcesses
        },
        policyRevision: policy.revision
      };

      const validation = validateExecutionRequest(request);
      if (!validation.valid) {
        for (const issue of validation.issues) {
          addIssue(issues, issue.code, path + "." + issue.path, issue.message);
        }
        continue;
      }
      requests.push(request);
  }

  if (issues.length > 0) {
    return { valid: false, requests: [], issues };
  }
  return { valid: true, requests, issues: [] };
}
