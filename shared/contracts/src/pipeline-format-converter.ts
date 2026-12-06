import { validateWorkflowGraph } from "./workflow-graph-validator";
import type { ExecutionAction } from "./execution-authorization";

export interface AdapterCatalogVariant {
  when: { fileExists?: string; default?: true };
  tool: string;
  arguments: string[];
}

export interface AdapterCatalogEntry {
  id: string;
  ecosystem: string;
  category: "quality" | "test" | "build" | "security" | "delivery";
  capability?: "lint" | "code-analysis" | "build" | "test" | "security" | "delivery";
  diagnosticsFormat?: "ruff-json" | "rubocop-json" | "stylelint-json";
  /** Required by trusted execution; optional for inspection-only catalogs. */
  version?: string;
  /** Declared capabilities of the adapter, not inferred from command text. */
  actions?: ExecutionAction[];
  tool?: string;
  arguments?: string[];
  variants?: AdapterCatalogVariant[];
}

export interface AdapterCatalogDocument {
  schemaVersion: "1.0";
  kind: "universal-adapter-catalog";
  adapters: AdapterCatalogEntry[];
}

export interface PipelineConversionIssue {
  severity: "error" | "warning";
  code: string;
  path: string;
  message: string;
}

export interface PipelineConversionResult {
  success: boolean;
  sourceFormat: "Universal Workflow Graph 1" | "UPS Adapter Pipeline 1.0";
  targetFormat: "Universal Workflow Graph 1" | "UPS Adapter Pipeline 1.0";
  document?: Record<string, unknown>;
  issues: PipelineConversionIssue[];
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: PipelineConversionIssue[],
  severity: "error" | "warning",
  code: string,
  path: string,
  message: string
): void {
  issues.push({ severity, code, path, message });
}

function safeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 1024) return false;
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const normalized = value.replace(/\\/g, "/");
  if (normalized === ".") return true;
  return normalized.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

function validateCatalog(value: unknown, issues: PipelineConversionIssue[]): AdapterCatalogDocument | undefined {
  if (!isRecord(value) || value.schemaVersion !== "1.0" ||
      value.kind !== "universal-adapter-catalog" || !Array.isArray(value.adapters) ||
      value.adapters.length < 1 || value.adapters.length > 500 ||
      Object.keys(value).some(key => !["schemaVersion", "kind", "description", "adapters"].includes(key))) {
    addIssue(issues, "error", "CONVERSION_CATALOG_INVALID", "catalog", "A valid Adapter Catalog 1.0 is required.");
    return undefined;
  }

  const ids = new Set<string>();
  for (let index = 0; index < value.adapters.length; index++) {
    const entry = value.adapters[index];
    const path = "catalog.adapters[" + index + "]";
    if (!isRecord(entry) || Object.keys(entry).some(key => !["id", "ecosystem", "category", "capability", "diagnosticsFormat", "version", "actions", "tool", "arguments", "variants"].includes(key)) ||
        typeof entry.id !== "string" || !/^[a-z][a-z0-9-]{1,63}$/.test(entry.id) || ids.has(entry.id) ||
        typeof entry.ecosystem !== "string" || entry.ecosystem.length === 0 ||
        !["quality", "test", "build", "security", "delivery"].includes(String(entry.category))) {
      addIssue(issues, "error", "CONVERSION_CATALOG_ENTRY", path, "Catalog entry is malformed or has a duplicate ID.");
      continue;
    }
    ids.add(entry.id);
    if (entry.capability !== undefined) {
      const validCapability = entry.category === "quality"
        ? ["lint", "code-analysis"].includes(String(entry.capability))
        : String(entry.capability) === String(entry.category);
      if (!validCapability) {
        addIssue(issues, "error", "CONVERSION_CATALOG_CAPABILITY", path + ".capability", "Adapter capability must match its category.");
      }
    }
    if (entry.diagnosticsFormat !== undefined &&
        (!["ruff-json", "rubocop-json", "stylelint-json"].includes(String(entry.diagnosticsFormat)) || entry.category !== "quality" || entry.capability !== "lint")) {
      addIssue(issues, "error", "CONVERSION_CATALOG_DIAGNOSTICS_FORMAT", path + ".diagnosticsFormat", "Diagnostic output format must be supported by a lint adapter.");
    }
    if (entry.version !== undefined &&
        (typeof entry.version !== "string" || !entry.version.trim() || entry.version.length > 64)) {
      addIssue(issues, "error", "CONVERSION_CATALOG_VERSION", path + ".version", "Adapter version must be a non-empty string up to 64 characters.");
    }
    if (entry.actions !== undefined) {
      const allowedActions = ["read-only", "tool-execution", "workspace-write", "network-access", "secret-access", "publish", "deploy"];
      if (!Array.isArray(entry.actions) || entry.actions.length < 1 ||
          entry.actions.some(action => typeof action !== "string" || !allowedActions.includes(action)) ||
          new Set(entry.actions).size !== entry.actions.length) {
        addIssue(issues, "error", "CONVERSION_CATALOG_ACTIONS", path + ".actions", "Adapter actions must be unique supported action classes.");
      }
    }
    const hasStatic = typeof entry.tool === "string" && Array.isArray(entry.arguments);
    const hasVariants = Array.isArray(entry.variants) && entry.variants.length > 0;
    if (hasStatic === hasVariants) {
      addIssue(issues, "error", "CONVERSION_CATALOG_STRATEGY", path, "Each adapter must define either static tool/arguments or conditional variants.");
      continue;
    }
    if (hasStatic) {
      if (!(entry.tool as string).trim() || (entry.arguments as unknown[]).length > 100 ||
          !(entry.arguments as unknown[]).every(argument => typeof argument === "string" && argument.length <= 200)) {
        addIssue(issues, "error", "CONVERSION_CATALOG_ARGUMENTS", path + ".arguments", "Adapter arguments must be strings.");
      }
    } else {
      const variants = entry.variants as unknown[];
      let defaults = 0;
      for (let variantIndex = 0; variantIndex < variants.length; variantIndex++) {
        const variant = variants[variantIndex];
        if (!isRecord(variant) || Object.keys(variant).some(key => !["when", "tool", "arguments"].includes(key)) ||
            typeof variant.tool !== "string" || !variant.tool.trim() ||
            !Array.isArray(variant.arguments) || variant.arguments.length > 100 ||
            !variant.arguments.every(argument => typeof argument === "string" && argument.length <= 200) ||
            !isRecord(variant.when)) {
          addIssue(issues, "error", "CONVERSION_CATALOG_VARIANT", path + ".variants[" + variantIndex + "]", "Catalog variant is malformed.");
          continue;
        }
        if (variant.when.default === true && Object.keys(variant.when).length === 1) defaults++;
        else if (typeof variant.when.fileExists === "string" &&
                 safeRelativePath(variant.when.fileExists) && Object.keys(variant.when).length === 1) {
          // A safe project marker selects this variant.
        } else {
          addIssue(issues, "error", "CONVERSION_CATALOG_CONDITION", path + ".variants[" + variantIndex + "].when", "Unsupported or unsafe catalog condition.");
        }
      }
      if (defaults !== 1) addIssue(issues, "error", "CONVERSION_CATALOG_FALLBACK", path + ".variants", "Conditional adapters require exactly one default variant.");
    }
  }
  if (issues.some(item => item.severity === "error")) return undefined;
  return value as unknown as AdapterCatalogDocument;
}

function resolveAdapter(entry: AdapterCatalogEntry, projectFiles: ReadonlySet<string>): { tool: string; arguments: string[]; usedDefault: boolean } | undefined {
  if (entry.tool !== undefined && entry.arguments !== undefined) return { tool: entry.tool, arguments: entry.arguments, usedDefault: false };
  let fallback: AdapterCatalogVariant | undefined;
  for (const variant of entry.variants ?? []) {
    if (variant.when.fileExists !== undefined && projectFiles.has(variant.when.fileExists.replace(/\\/g, "/"))) {
      return { tool: variant.tool, arguments: variant.arguments, usedDefault: false };
    }
    if (variant.when.default === true) fallback = variant;
  }
  return fallback ? { tool: fallback.tool, arguments: fallback.arguments, usedDefault: true } : undefined;
}

function matchesCommand(
  command: { executable: string; args: string[] },
  catalog: AdapterCatalogDocument,
  projectFiles: ReadonlySet<string>
): AdapterCatalogEntry[] {
  return catalog.adapters.filter(entry => {
    const resolved = resolveAdapter(entry, projectFiles);
    return resolved !== undefined && resolved.tool === command.executable &&
      resolved.arguments.length === command.args.length &&
      resolved.arguments.every((argument, index) => argument === command.args[index]);
  });
}

function slugStepId(jobId: string, stepId: string): string {
  let value = (jobId + "-" + stepId).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z]/.test(value)) value = "step-" + value;
  return value;
}

function validateUpsDocument(value: unknown, catalog: AdapterCatalogDocument, issues: PipelineConversionIssue[]): value is RecordValue {
  if (!isRecord(value) || value.schemaVersion !== "1.0" || value.kind !== "universal-pipeline" ||
      !isRecord(value.project) || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 500) {
    addIssue(issues, "error", "CONVERSION_UPS_ROOT", "$", "Document is not a valid UPS Adapter Pipeline 1.0 root.");
    return false;
  }
  if (Object.keys(value).some(key => !["schemaVersion", "kind", "project", "steps"].includes(key))) {
    addIssue(issues, "error", "CONVERSION_UPS_UNKNOWN_FIELD", "$", "UPS contains unsupported root fields.");
  }
  if (Object.keys(value.project).some(key => key !== "name") ||
      typeof value.project.name !== "string" || value.project.name.trim().length === 0 || value.project.name.length > 120) {
    addIssue(issues, "error", "CONVERSION_UPS_PROJECT", "project", "UPS project must contain only a valid name up to 120 characters.");
  }

  const adapterIds = new Set(catalog.adapters.map(adapter => adapter.id));
  const stepIds = new Set<string>();
  const dependencies = new Map<string, string[]>();
  const disabled = new Set<string>();
  for (let index = 0; index < value.steps.length; index++) {
    const step = value.steps[index];
    const path = "steps[" + index + "]";
    if (!isRecord(step) || Object.keys(step).some(key => !["id", "name", "adapter", "enabled", "dependsOn", "workingDirectory", "timeoutSeconds"].includes(key)) ||
        typeof step.id !== "string" || !/^[a-z][a-z0-9-]{1,63}$/.test(step.id) ||
        typeof step.name !== "string" || step.name.trim().length === 0 || step.name.length > 120 ||
        typeof step.adapter !== "string" || !adapterIds.has(step.adapter)) {
      addIssue(issues, "error", "CONVERSION_UPS_STEP", path, "UPS step is malformed or references an unknown adapter.");
      continue;
    }
    if (stepIds.has(step.id)) addIssue(issues, "error", "CONVERSION_UPS_DUPLICATE_ID", path + ".id", "UPS step IDs must be unique.");
    stepIds.add(step.id);
    if (step.enabled !== undefined && typeof step.enabled !== "boolean") {
      addIssue(issues, "error", "CONVERSION_UPS_ENABLED", path + ".enabled", "enabled must be boolean.");
    }
    if (step.enabled === false) disabled.add(step.id);
    const needs = step.dependsOn === undefined ? [] : step.dependsOn;
    if (!Array.isArray(needs) || !needs.every(item => typeof item === "string") ||
        new Set(needs).size !== needs.length) {
      addIssue(issues, "error", "CONVERSION_UPS_DEPENDENCIES", path + ".dependsOn", "dependsOn must contain unique string IDs.");
      dependencies.set(step.id, []);
    } else {
      dependencies.set(step.id, needs as string[]);
    }
    if (step.workingDirectory !== undefined && !safeRelativePath(step.workingDirectory)) {
      addIssue(issues, "error", "CONVERSION_UPS_WORKING_DIRECTORY", path + ".workingDirectory", "workingDirectory must be a safe relative path.");
    }
    if (step.timeoutSeconds !== undefined &&
        (!Number.isInteger(step.timeoutSeconds) || Number(step.timeoutSeconds) < 1 || Number(step.timeoutSeconds) > 3600)) {
      addIssue(issues, "error", "CONVERSION_UPS_TIMEOUT", path + ".timeoutSeconds", "timeoutSeconds must be an integer between 1 and 3600.");
    }
  }

  for (const [id, needs] of dependencies) {
    for (const dependency of needs) {
      if (!stepIds.has(dependency)) addIssue(issues, "error", "CONVERSION_UPS_UNKNOWN_DEPENDENCY", "steps." + id + ".dependsOn", "Unknown dependency: " + dependency);
      if (disabled.has(dependency) && !disabled.has(id)) addIssue(issues, "error", "CONVERSION_UPS_DISABLED_DEPENDENCY", "steps." + id + ".dependsOn", "An enabled step cannot depend on a disabled step.");
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      addIssue(issues, "error", "CONVERSION_UPS_CYCLE", "steps", "Circular dependency detected.");
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of dependencies.get(id) ?? []) if (stepIds.has(dependency)) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of stepIds) visit(id);
  return !issues.some(item => item.severity === "error");
}

/**
 * Converts Workflow Graph 1 into an UPS Adapter Pipeline 1.0 inspection document.
 * This is a data transformation only: it does not write files, approve actions or execute tools.
 */
export function convertWorkflowGraphToUps(
  value: unknown,
  catalogValue: unknown,
  projectFilePaths: readonly string[] = []
): PipelineConversionResult {
  const issues: PipelineConversionIssue[] = [];
  const sourceFormat = "Universal Workflow Graph 1" as const;
  const targetFormat = "UPS Adapter Pipeline 1.0" as const;
  const catalog = validateCatalog(catalogValue, issues);
  if (!catalog) return { success: false, sourceFormat, targetFormat, issues };
  const graphValidation = validateWorkflowGraph(value);
  if (!graphValidation.valid) {
    for (const issue of graphValidation.issues) addIssue(issues, "error", issue.code, issue.path, issue.message);
    return { success: false, sourceFormat, targetFormat, issues };
  }
  const graph = value as {
    name: string; description?: string; trigger?: string[];
    jobs: Record<string, {
      name?: string; needs?: string[]; runsOn?: string[]; timeoutSeconds?: number; continueOnError?: boolean;
      steps: Array<{ id: string; name?: string; run: { executable: string; args: string[]; cwd?: string; env?: Record<string, string> }; timeoutSeconds?: number; continueOnError?: boolean }>;
    }>;
  };
  if (graph.name.length > 120) addIssue(issues, "error", "CONVERSION_PROJECT_NAME", "name", "UPS project.name is limited to 120 characters.");
  if (graph.trigger?.length) addIssue(issues, "error", "CONVERSION_TRIGGER_UNSUPPORTED", "trigger", "UPS Adapter Pipeline 1.0 has no trigger field.");
  if (graph.description !== undefined) addIssue(issues, "warning", "CONVERSION_DESCRIPTION_DROPPED", "description", "UPS 1.0 has no description field; the description will not be copied.");
  for (const [jobId, job] of Object.entries(graph.jobs)) {
    if (job.name !== undefined) addIssue(issues, "warning", "CONVERSION_JOB_NAME_DROPPED", "jobs." + jobId + ".name", "UPS 1.0 has no job-level name; the step names are preserved.");
  }

  if (projectFilePaths.length > 10000) {
    addIssue(issues, "error", "CONVERSION_PROJECT_EVIDENCE_LIMIT", "projectFilePaths", "At most 10000 project marker paths may be supplied.");
    return { success: false, sourceFormat, targetFormat, issues };
  }
  const jobs = Object.entries(graph.jobs);
  const totalSteps = jobs.reduce((count, [, job]) => count + job.steps.length, 0);
  if (totalSteps > 500) {
    addIssue(issues, "error", "CONVERSION_STEP_LIMIT", "jobs", "UPS Adapter Pipeline 1.0 supports at most 500 steps.");
    return { success: false, sourceFormat, targetFormat, issues };
  }
  const projectFiles = new Set(projectFilePaths.map(path => path.replace(/\\/g, "/")));
  for (const [jobId, job] of jobs) {
    const path = "jobs." + jobId;
    if (job.runsOn?.length) addIssue(issues, "error", "CONVERSION_RUNNER_UNSUPPORTED", path + ".runsOn", "UPS 1.0 does not represent runner/capability requirements.");
    if (job.timeoutSeconds !== undefined) addIssue(issues, "error", "CONVERSION_JOB_TIMEOUT_UNSUPPORTED", path + ".timeoutSeconds", "UPS 1.0 has only per-step timeouts; job-level timeout cannot be preserved.");
    if (job.continueOnError === true) addIssue(issues, "error", "CONVERSION_CONTINUE_ON_ERROR_UNSUPPORTED", path + ".continueOnError", "UPS 1.0 has no continue-on-error semantics.");
    for (let index = 0; index < job.steps.length; index++) {
      const step = job.steps[index];
      const stepPath = path + ".steps[" + index + "]";
      if (step.continueOnError === true) addIssue(issues, "error", "CONVERSION_CONTINUE_ON_ERROR_UNSUPPORTED", stepPath + ".continueOnError", "UPS 1.0 has no continue-on-error semantics.");
      if (step.name !== undefined && step.name.length > 120) addIssue(issues, "error", "CONVERSION_STEP_NAME_LIMIT", stepPath + ".name", "UPS step names are limited to 120 characters.");
      if (step.run.cwd !== undefined && step.run.cwd !== ".") addIssue(issues, "warning", "CONVERSION_DIRECTORY_RECHECK", stepPath + ".run.cwd", "The relative directory is copied; the PowerShell UPS inspector must verify that it exists and resolves inside the project root.");
      if (step.timeoutSeconds !== undefined && step.timeoutSeconds > 3600) addIssue(issues, "error", "CONVERSION_TIMEOUT_RANGE", stepPath + ".timeoutSeconds", "UPS 1.0 limits per-step timeout to 3600 seconds.");
      if (step.run.cwd !== undefined && !safeRelativePath(step.run.cwd)) addIssue(issues, "error", "CONVERSION_WORKING_DIRECTORY", stepPath + ".run.cwd", "cwd must be a safe project-relative path.");
      if (step.run.env && Object.keys(step.run.env).length) addIssue(issues, "error", "CONVERSION_ENV_UNSUPPORTED", stepPath + ".run.env", "UPS 1.0 cannot preserve per-step environment values.");
      const matches = matchesCommand(step.run, catalog, projectFiles);
      if (matches.length !== 1) addIssue(issues, "error", matches.length ? "CONVERSION_AMBIGUOUS_ADAPTER" : "CONVERSION_UNSUPPORTED_COMMAND", stepPath + ".run", matches.length ? "Command matches more than one catalog adapter." : "Command does not exactly match a catalog adapter and cannot be converted safely.");
    }
  }
  if (issues.some(item => item.severity === "error")) return { success: false, sourceFormat, targetFormat, issues };

  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [id, job] of jobs) {
    const needs = job.needs ?? [];
    indegree.set(id, needs.length);
    for (const dependency of needs) dependents.set(dependency, [...(dependents.get(dependency) ?? []), id]);
  }
  const ready = jobs.map(([id]) => id).filter(id => indegree.get(id) === 0).sort();
  const orderedJobs: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    orderedJobs.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }
  if (orderedJobs.length !== jobs.length) {
    addIssue(issues, "error", "CONVERSION_GRAPH_CYCLE", "jobs", "Cannot convert a cyclic Workflow Graph.");
    return { success: false, sourceFormat, targetFormat, issues };
  }

  const graphJobs = new Map(jobs);
  const finalStepByJob = new Map<string, string>();
  const outputSteps: RecordValue[] = [];
  const generatedIds = new Set<string>();
  for (const jobId of orderedJobs) {
    const job = graphJobs.get(jobId)!;
    let previousStepId: string | undefined;
    for (const step of job.steps) {
      const id = slugStepId(jobId, step.id);
      if (id.length < 2 || id.length > 64 || generatedIds.has(id)) {
        addIssue(issues, "error", "CONVERSION_STEP_ID_COLLISION", "jobs." + jobId + ".steps", "Generated UPS step IDs must be unique and between 2 and 64 characters.");
        continue;
      }
      generatedIds.add(id);
      const matches = matchesCommand(step.run, catalog, projectFiles);
      const adapter = matches[0];
      const dependencies = previousStepId
        ? [previousStepId]
        : (job.needs ?? []).map(dependency => finalStepByJob.get(dependency)).filter((item): item is string => Boolean(item));
      const output: RecordValue = {
        id,
        name: (step.name?.trim() || step.id).slice(0, 120),
        adapter: adapter.id
      };
      if (dependencies.length) output.dependsOn = [...new Set(dependencies)];
      if (step.run.cwd !== undefined && step.run.cwd !== ".") output.workingDirectory = step.run.cwd.replace(/\\/g, "/");
      if (step.timeoutSeconds !== undefined) output.timeoutSeconds = step.timeoutSeconds;
      outputSteps.push(output);
      previousStepId = id;
    }
    if (previousStepId) finalStepByJob.set(jobId, previousStepId);
  }
  if (outputSteps.length > 500) addIssue(issues, "error", "CONVERSION_STEP_LIMIT", "steps", "UPS Adapter Pipeline 1.0 supports at most 500 steps.");
  if (issues.some(item => item.severity === "error")) return { success: false, sourceFormat, targetFormat, issues };

  const document: RecordValue = {
    schemaVersion: "1.0",
    kind: "universal-pipeline",
    project: { name: graph.name },
    steps: outputSteps
  };
  const validationIssues: PipelineConversionIssue[] = [];
  if (!validateUpsDocument(document, catalog, validationIssues)) {
    return { success: false, sourceFormat, targetFormat, issues: [...issues, ...validationIssues] };
  }
  return { success: true, sourceFormat, targetFormat, document, issues };
}

/**
 * Converts an UPS Adapter Pipeline 1.0 inspection document into a Workflow Graph 1.
 * UPS step order is retained as object insertion order; explicit dependencies remain authoritative.
 */
export function convertUpsToWorkflowGraph(
  value: unknown,
  catalogValue: unknown,
  projectFilePaths: readonly string[] = []
): PipelineConversionResult {
  const issues: PipelineConversionIssue[] = [];
  const sourceFormat = "UPS Adapter Pipeline 1.0" as const;
  const targetFormat = "Universal Workflow Graph 1" as const;
  const catalog = validateCatalog(catalogValue, issues);
  if (!catalog) return { success: false, sourceFormat, targetFormat, issues };
  if (!validateUpsDocument(value, catalog, issues)) return { success: false, sourceFormat, targetFormat, issues };

  const ups = value as {
    project: { name: string };
    steps: Array<{ id: string; name: string; adapter: string; enabled?: boolean; dependsOn?: string[]; workingDirectory?: string; timeoutSeconds?: number }>;
  };
  if (projectFilePaths.length > 10000) {
    addIssue(issues, "error", "CONVERSION_PROJECT_EVIDENCE_LIMIT", "projectFilePaths", "At most 10000 project marker paths may be supplied.");
    return { success: false, sourceFormat, targetFormat, issues };
  }
  const projectFiles = new Set(projectFilePaths.map(path => path.replace(/\\/g, "/")));
  const jobs: RecordValue = {};
  for (let index = 0; index < ups.steps.length; index++) {
    const step = ups.steps[index];
    const path = "steps[" + index + "]";
    if (step.enabled === false) {
      addIssue(issues, "error", "CONVERSION_DISABLED_STEP", path + ".enabled", "Workflow Graph 1 has no equivalent for a disabled UPS step.");
      continue;
    }
    const adapter = catalog.adapters.find(entry => entry.id === step.adapter);
    const resolved = adapter ? resolveAdapter(adapter, projectFiles) : undefined;
    if (!adapter || !resolved) {
      addIssue(issues, "error", "CONVERSION_ADAPTER_UNRESOLVED", path + ".adapter", "Adapter could not be resolved from the supplied project evidence.");
      continue;
    }
    if (resolved.usedDefault) {
      addIssue(issues, "warning", "CONVERSION_ADAPTER_FALLBACK", path + ".adapter", "No matching project marker was supplied; the catalog default variant was selected.");
    }
    const run: RecordValue = { executable: resolved.tool, args: [...resolved.arguments] };
    if (step.workingDirectory && step.workingDirectory !== ".") run.cwd = step.workingDirectory.replace(/\\/g, "/");
    const graphStep: RecordValue = { id: "run", name: step.name, run };
    if (step.timeoutSeconds !== undefined) graphStep.timeoutSeconds = step.timeoutSeconds;
    const job: RecordValue = { steps: [graphStep] };
    if (step.name) job.name = step.name;
    if (step.dependsOn?.length) job.needs = [...step.dependsOn];
    jobs[step.id] = job;
  }
  if (issues.some(item => item.severity === "error")) return { success: false, sourceFormat, targetFormat, issues };
  const document: RecordValue = { version: "1", name: ups.project.name, jobs };
  const graphValidation = validateWorkflowGraph(document);
  if (!graphValidation.valid) {
    for (const issue of graphValidation.issues) addIssue(issues, "error", issue.code, issue.path, issue.message);
    return { success: false, sourceFormat, targetFormat, issues };
  }
  if (ups.steps.filter(step => (step.dependsOn ?? []).length === 0).length > 1) {
    addIssue(issues, "warning", "CONVERSION_INDEPENDENT_STEPS", "steps", "Independent UPS steps remain independent Workflow Graph jobs; the original array order is not converted into dependency edges.");
  }
  return { success: true, sourceFormat, targetFormat, document, issues };
}
