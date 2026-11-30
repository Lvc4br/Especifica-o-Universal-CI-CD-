/** Runtime contracts for the host-owned Execution Authorization Protocol v1.
 * These contracts validate data only. They do not mint grants or execute processes.
 */
export type ExecutionAction =
  | "read-only"
  | "tool-execution"
  | "workspace-write"
  | "network-access"
  | "secret-access"
  | "publish"
  | "deploy";

export interface ExecutionRequest {
  protocolVersion: "1";
  requestId: string;
  createdAt: string;
  workspace: { canonicalUri: string; identityDigest: string; snapshotDigest: string };
  source: { format: "universal-workflow-graph"; version: "1"; documentDigest: string; jobId: string; stepId: string };
  adapter: { id: string; version: string; catalogDigest: string };
  invocation: { executableId: string; args: string[]; workingDirectory: string; environmentKeys: string[] };
  action: ExecutionAction[];
  limits: { timeoutMs: number; maxStdoutBytes: number; maxStderrBytes: number; maxProcesses: number };
  policyRevision: string;
}

export interface ExecutionPolicy {
  protocolVersion: "1";
  revision: string;
  defaultEffect: "deny";
  allowedAdapterIds: string[];
  allowedActions: ExecutionAction[];
  maxTimeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  maxProcesses: number;
  allowNetwork: false;
  allowSecrets: false;
  allowWorkspaceWrites: false;
  allowedEnvironmentKeys: string[];
  requireApprovalFor: ExecutionAction[];
}

export interface ApprovalGrant {
  grantId: string;
  protocolVersion: "1";
  requestDigest: string;
  workspaceIdentityDigest: string;
  workspaceSnapshotDigest: string;
  adapterId: string;
  adapterVersion: string;
  action: ExecutionAction[];
  policyRevision: string;
  approvedAt: string;
  expiresAt: string;
  usage: "single";
  issuer: "trusted-host";
}

export interface ExecutionReceipt {
  receiptVersion: "1";
  receiptId: string;
  requestDigest: string;
  workspaceIdentityDigest: string;
  workspaceSnapshotDigest: string;
  adapterId: string;
  adapterVersion: string;
  policyRevision: string;
  grantId: string;
  startedAt: string;
  completedAt: string;
  outcome: "succeeded" | "failed" | "timed-out" | "cancelled" | "blocked";
  exitCode?: number;
  stdout: { bytes: number; redactedPreview?: string; truncated: boolean };
  stderr: { bytes: number; redactedPreview?: string; truncated: boolean };
  warnings: string[];
  host: { platform: string; appVersion: string };
}

export interface ExecutionAuthorizationIssue { code: string; path: string; message: string; }
export interface ExecutionAuthorizationValidationResult { valid: boolean; issues: ExecutionAuthorizationIssue[]; }

const ACTIONS = new Set<ExecutionAction>(["read-only","tool-execution","workspace-write","network-access","secret-access","publish","deploy"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
type RecordValue = Record<string, unknown>;
function record(v: unknown): v is RecordValue { return !!v && typeof v === "object" && !Array.isArray(v); }
function onlyKeys(v: RecordValue, keys: readonly string[]): boolean { return Object.keys(v).every(k => keys.includes(k)); }
function bounded(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
}
function digest(v: unknown): v is string { return typeof v === "string" && DIGEST.test(v); }
function date(v: unknown): v is string { return typeof v === "string" && DATE.test(v) && Number.isFinite(Date.parse(v)); }
function integer(v: unknown, min: number, max: number): v is number { return Number.isInteger(v) && Number(v) >= min && Number(v) <= max; }
function stringArray(v: unknown, maxItems: number, maxLength: number): v is string[] {
  return Array.isArray(v) && v.length <= maxItems && v.every(x => bounded(x, maxLength));
}
function actionArray(v: unknown): v is ExecutionAction[] {
  return Array.isArray(v) && v.length > 0 && v.length <= ACTIONS.size &&
    v.every(x => typeof x === "string" && ACTIONS.has(x as ExecutionAction)) &&
    new Set(v).size === v.length;
}
function environmentKeyArray(v: unknown): v is string[] {
  return stringArray(v,64,128) && v.every(x => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x)) && new Set(v).size === v.length;
}
function add(issues: ExecutionAuthorizationIssue[], code: string, path: string, message: string): void { issues.push({code,path,message}); }
function keys(v: unknown, expected: readonly string[], path: string, issues: ExecutionAuthorizationIssue[]): v is RecordValue {
  if (!record(v)) { add(issues,"AUTH_OBJECT",path,"Expected an object."); return false; }
  if (!onlyKeys(v,expected)) add(issues,"AUTH_UNKNOWN_FIELD",path,"Object contains an unknown field.");
  return true;
}

export function validateExecutionRequest(v: unknown): ExecutionAuthorizationValidationResult {
  const issues: ExecutionAuthorizationIssue[] = [];
  if (!keys(v,["protocolVersion","requestId","createdAt","workspace","source","adapter","invocation","action","limits","policyRevision"],"$",issues)) return {valid:false,issues};
  if (v.protocolVersion !== "1") add(issues,"AUTH_VERSION","protocolVersion","Expected protocol version 1.");
  if (!bounded(v.requestId,128) || !ID.test(String(v.requestId))) add(issues,"AUTH_REQUEST_ID","requestId","Invalid request ID.");
  if (!date(v.createdAt)) add(issues,"AUTH_DATE","createdAt","Expected an ISO-8601 timestamp with timezone.");
  if (keys(v.workspace,["canonicalUri","identityDigest","snapshotDigest"],"workspace",issues)) {
    if (!bounded(v.workspace.canonicalUri,2048)) add(issues,"AUTH_WORKSPACE_URI","workspace.canonicalUri","Workspace URI is required and bounded.");
    if (!digest(v.workspace.identityDigest)) add(issues,"AUTH_DIGEST","workspace.identityDigest","Expected a SHA-256 hex digest.");
    if (!digest(v.workspace.snapshotDigest)) add(issues,"AUTH_DIGEST","workspace.snapshotDigest","Expected a SHA-256 workspace snapshot digest.");
  }
  if (keys(v.source,["format","version","documentDigest","jobId","stepId"],"source",issues)) {
    if (v.source.format !== "universal-workflow-graph" || v.source.version !== "1") add(issues,"AUTH_SOURCE","source","Unsupported source format or version.");
    if (!digest(v.source.documentDigest)) add(issues,"AUTH_DIGEST","source.documentDigest","Expected a SHA-256 hex digest.");
    if (!bounded(v.source.jobId,128) || !ID.test(String(v.source.jobId))) add(issues,"AUTH_JOB_ID","source.jobId","Invalid job ID.");
    if (!bounded(v.source.stepId,128) || !ID.test(String(v.source.stepId))) add(issues,"AUTH_STEP_ID","source.stepId","Invalid step ID.");
  }
  if (keys(v.adapter,["id","version","catalogDigest"],"adapter",issues)) {
    if (!bounded(v.adapter.id,128) || !ID.test(String(v.adapter.id))) add(issues,"AUTH_ADAPTER_ID","adapter.id","Invalid adapter ID.");
    if (!bounded(v.adapter.version,64)) add(issues,"AUTH_ADAPTER_VERSION","adapter.version","Adapter version is required.");
    if (!digest(v.adapter.catalogDigest)) add(issues,"AUTH_DIGEST","adapter.catalogDigest","Expected a SHA-256 hex digest.");
  }
  if (keys(v.invocation,["executableId","args","workingDirectory","environmentKeys"],"invocation",issues)) {
    if (!bounded(v.invocation.executableId,128) || !ID.test(String(v.invocation.executableId))) add(issues,"AUTH_EXECUTABLE_ID","invocation.executableId","Executable must be a trusted executable identifier, not a raw command.");
    if (!stringArray(v.invocation.args,256,4096)) add(issues,"AUTH_ARGS","invocation.args","Arguments must be at most 256 bounded strings.");
    if (!bounded(v.invocation.workingDirectory,2048)) add(issues,"AUTH_CWD","invocation.workingDirectory","Working directory is required and bounded.");
    if (!environmentKeyArray(v.invocation.environmentKeys)) add(issues,"AUTH_ENV_KEYS","invocation.environmentKeys","Environment key names must be unique bounded strings; values are forbidden.");
  }
  if (!actionArray(v.action)) add(issues,"AUTH_ACTION","action","Action must contain unique supported action classes.");
  if (keys(v.limits,["timeoutMs","maxStdoutBytes","maxStderrBytes","maxProcesses"],"limits",issues)) {
    if (!integer(v.limits.timeoutMs,1,86_400_000)) add(issues,"AUTH_LIMIT_TIMEOUT","limits.timeoutMs","Timeout must be between 1 ms and 24 hours.");
    if (!integer(v.limits.maxStdoutBytes,0,10_485_760)) add(issues,"AUTH_LIMIT_STDOUT","limits.maxStdoutBytes","stdout cap must be at most 10 MiB.");
    if (!integer(v.limits.maxStderrBytes,0,10_485_760)) add(issues,"AUTH_LIMIT_STDERR","limits.maxStderrBytes","stderr cap must be at most 10 MiB.");
    if (!integer(v.limits.maxProcesses,1,32)) add(issues,"AUTH_LIMIT_PROCESSES","limits.maxProcesses","Process count must be between 1 and 32.");
  }
  if (!bounded(v.policyRevision,128)) add(issues,"AUTH_POLICY_REVISION","policyRevision","Policy revision is required.");
  return {valid:issues.length===0,issues};
}

export function validateExecutionPolicy(v: unknown): ExecutionAuthorizationValidationResult {
  const issues: ExecutionAuthorizationIssue[] = [];
  if (!keys(v,["protocolVersion","revision","defaultEffect","allowedAdapterIds","allowedActions","maxTimeoutMs","maxStdoutBytes","maxStderrBytes","maxProcesses","allowNetwork","allowSecrets","allowWorkspaceWrites","allowedEnvironmentKeys","requireApprovalFor"],"$",issues)) return {valid:false,issues};
  if (v.protocolVersion !== "1") add(issues,"AUTH_VERSION","protocolVersion","Expected protocol version 1.");
  if (!bounded(v.revision,128)) add(issues,"AUTH_POLICY_REVISION","revision","Policy revision is required.");
  if (v.defaultEffect !== "deny") add(issues,"AUTH_DEFAULT_EFFECT","defaultEffect","Policy must use default deny.");
  if (!stringArray(v.allowedAdapterIds,500,128) || new Set(Array.isArray(v.allowedAdapterIds)?v.allowedAdapterIds:[]).size !== (Array.isArray(v.allowedAdapterIds)?v.allowedAdapterIds.length:0)) add(issues,"AUTH_ADAPTER_ALLOWLIST","allowedAdapterIds","Adapter IDs must be unique bounded strings.");
  if (!Array.isArray(v.allowedActions) || v.allowedActions.some(x => typeof x !== "string" || !ACTIONS.has(x as ExecutionAction)) || new Set(v.allowedActions).size !== v.allowedActions.length) add(issues,"AUTH_ALLOWED_ACTIONS","allowedActions","Allowed actions must be unique known action classes.");
  else if (v.allowedActions.some(x => x !== "read-only" && x !== "tool-execution")) add(issues,"AUTH_V1_ACTION_DENY","allowedActions","Protocol v1 policy may allow only read-only and explicitly approved tool execution.");
  if (!integer(v.maxTimeoutMs,1,86_400_000)) add(issues,"AUTH_LIMIT_TIMEOUT","maxTimeoutMs","Maximum timeout must be between 1 ms and 24 hours.");
  if (!integer(v.maxStdoutBytes,0,10_485_760)) add(issues,"AUTH_LIMIT_STDOUT","maxStdoutBytes","stdout cap must be at most 10 MiB.");
  if (!integer(v.maxStderrBytes,0,10_485_760)) add(issues,"AUTH_LIMIT_STDERR","maxStderrBytes","stderr cap must be at most 10 MiB.");
  if (!integer(v.maxProcesses,1,32)) add(issues,"AUTH_LIMIT_PROCESSES","maxProcesses","Process count must be between 1 and 32.");
  if (v.allowNetwork !== false) add(issues,"AUTH_NETWORK_DEFAULT","allowNetwork","Network access must remain disabled in protocol v1.");
  if (v.allowSecrets !== false) add(issues,"AUTH_SECRET_DEFAULT","allowSecrets","Secret access must remain disabled in protocol v1.");
  if (v.allowWorkspaceWrites !== false) add(issues,"AUTH_WRITE_DEFAULT","allowWorkspaceWrites","Workspace writes must remain disabled in protocol v1.");
  if (!environmentKeyArray(v.allowedEnvironmentKeys)) add(issues,"AUTH_ENV_ALLOWLIST","allowedEnvironmentKeys","Environment key allowlist must contain unique bounded key names.");
  if (!actionArray(v.requireApprovalFor)) add(issues,"AUTH_APPROVAL_ACTIONS","requireApprovalFor","Approval action list must contain unique known actions.");
  return {valid:issues.length===0,issues};
}

export function validateApprovalGrant(v: unknown): ExecutionAuthorizationValidationResult {
  const issues: ExecutionAuthorizationIssue[] = [];
  if (!keys(v,["grantId","protocolVersion","requestDigest","workspaceIdentityDigest","workspaceSnapshotDigest","adapterId","adapterVersion","action","policyRevision","approvedAt","expiresAt","usage","issuer"],"$",issues)) return {valid:false,issues};
  if (!bounded(v.grantId,128) || !ID.test(String(v.grantId))) add(issues,"AUTH_GRANT_ID","grantId","Invalid grant ID.");
  if (v.protocolVersion !== "1") add(issues,"AUTH_VERSION","protocolVersion","Expected protocol version 1.");
  if (!digest(v.requestDigest) || !digest(v.workspaceIdentityDigest) || !digest(v.workspaceSnapshotDigest)) add(issues,"AUTH_DIGEST","requestDigest","Grant request, workspace identity and snapshot digests must be SHA-256 hex strings.");
  if (!bounded(v.adapterId,128) || !ID.test(String(v.adapterId))) add(issues,"AUTH_ADAPTER_ID","adapterId","Invalid adapter ID.");
  if (!bounded(v.adapterVersion,64)) add(issues,"AUTH_ADAPTER_VERSION","adapterVersion","Adapter version is required.");
  if (!actionArray(v.action)) add(issues,"AUTH_ACTION","action","Grant must bind unique action classes.");
  if (!bounded(v.policyRevision,128)) add(issues,"AUTH_POLICY_REVISION","policyRevision","Policy revision is required.");
  if (!date(v.approvedAt) || !date(v.expiresAt) || (date(v.approvedAt)&&date(v.expiresAt)&&Date.parse(v.expiresAt)<=Date.parse(v.approvedAt))) add(issues,"AUTH_GRANT_EXPIRY","expiresAt","Grant expiry must be later than approval.");
  if (v.usage !== "single") add(issues,"AUTH_GRANT_USAGE","usage","Only single-use grants are supported.");
  if (v.issuer !== "trusted-host") add(issues,"AUTH_GRANT_ISSUER","issuer","Only the trusted host may issue grants.");
  return {valid:issues.length===0,issues};
}

export function validateExecutionReceipt(v: unknown): ExecutionAuthorizationValidationResult {
  const issues: ExecutionAuthorizationIssue[] = [];
  if (!keys(v,["receiptVersion","receiptId","requestDigest","workspaceIdentityDigest","workspaceSnapshotDigest","adapterId","adapterVersion","policyRevision","grantId","startedAt","completedAt","outcome","exitCode","stdout","stderr","warnings","host"],"$",issues)) return {valid:false,issues};
  if (v.receiptVersion !== "1") add(issues,"AUTH_RECEIPT_VERSION","receiptVersion","Expected receipt version 1.");
  for (const key of ["receiptId","adapterId","grantId"] as const) if (!bounded(v[key],128) || !ID.test(String(v[key]))) add(issues,"AUTH_RECEIPT_ID",key,"Invalid identifier.");
  if (!digest(v.requestDigest) || !digest(v.workspaceIdentityDigest) || !digest(v.workspaceSnapshotDigest)) add(issues,"AUTH_DIGEST","requestDigest","Receipt request, workspace identity and snapshot digests must be SHA-256 hex strings.");
  if (!bounded(v.adapterVersion,64) || !bounded(v.policyRevision,128)) add(issues,"AUTH_RECEIPT_METADATA","adapterVersion","Adapter version and policy revision are required.");
  if (!date(v.startedAt) || !date(v.completedAt) || (date(v.startedAt)&&date(v.completedAt)&&Date.parse(v.completedAt)<Date.parse(v.startedAt))) add(issues,"AUTH_RECEIPT_TIME","completedAt","Receipt timestamps must be valid and ordered.");
  if (!["succeeded","failed","timed-out","cancelled","blocked"].includes(String(v.outcome))) add(issues,"AUTH_RECEIPT_OUTCOME","outcome","Unknown execution outcome.");
  if (v.exitCode !== undefined && !integer(v.exitCode,-2_147_483_648,2_147_483_647)) add(issues,"AUTH_RECEIPT_EXIT_CODE","exitCode","Exit code must be a 32-bit integer.");
  for (const stream of ["stdout","stderr"] as const) {
    if (keys(v[stream],["bytes","redactedPreview","truncated"],stream,issues)) {
      if (!integer(v[stream].bytes,0,Number.MAX_SAFE_INTEGER)) add(issues,"AUTH_RECEIPT_BYTES",stream+".bytes","Byte count must be a non-negative safe integer.");
      if (v[stream].redactedPreview !== undefined && (typeof v[stream].redactedPreview !== "string" || v[stream].redactedPreview.length>2048)) add(issues,"AUTH_RECEIPT_PREVIEW",stream+".redactedPreview","Preview must be at most 2048 characters.");
      if (typeof v[stream].truncated !== "boolean") add(issues,"AUTH_RECEIPT_TRUNCATED",stream+".truncated","truncated must be boolean.");
    }
  }
  if (!stringArray(v.warnings,100,500)) add(issues,"AUTH_RECEIPT_WARNINGS","warnings","Warnings must contain at most 100 bounded strings.");
  if (keys(v.host,["platform","appVersion"],"host",issues)) {
    if (!bounded(v.host.platform,64) || !bounded(v.host.appVersion,64)) add(issues,"AUTH_RECEIPT_HOST","host","Host platform and app version are required.");
  }
  return {valid:issues.length===0,issues};
}


export interface ExecutionAuthorizationContext {
  requestDigest: string;
  currentWorkspaceIdentityDigest: string;
  currentWorkspaceSnapshotDigest: string;
  currentSourceDigest: string;
  currentCatalogDigest: string;
  currentPolicyRevision: string;
  now: string;
}

export interface ExecutionAuthorizationEvaluationResult {
  authorized: boolean;
  issues: ExecutionAuthorizationIssue[];
}

/**
 * Re-evaluate a request against current trusted state immediately before a
 * future dispatch. This is a pure decision helper: it does not consume grants,
 * persist audit events, authenticate principals, or launch processes.
 */
export function evaluateExecutionAuthorization(
  requestValue: unknown,
  policyValue: unknown,
  grantValue: unknown,
  context: ExecutionAuthorizationContext
): ExecutionAuthorizationEvaluationResult {
  const issues: ExecutionAuthorizationIssue[] = [];
  const requestValidation = validateExecutionRequest(requestValue);
  const policyValidation = validateExecutionPolicy(policyValue);
  const grantValidation = validateApprovalGrant(grantValue);
  for (const item of requestValidation.issues) add(issues, item.code, "request." + item.path, item.message);
  for (const item of policyValidation.issues) add(issues, item.code, "policy." + item.path, item.message);
  for (const item of grantValidation.issues) add(issues, item.code, "grant." + item.path, item.message);
  if (!requestValidation.valid || !policyValidation.valid || !grantValidation.valid) {
    return { authorized: false, issues };
  }

  const request = requestValue as ExecutionRequest;
  const policy = policyValue as ExecutionPolicy;
  const grant = grantValue as ApprovalGrant;

  if (!context || typeof context !== "object") {
    add(issues, "AUTH_CONTEXT", "context", "Current trusted execution context is required.");
    return { authorized: false, issues };
  }
  if (!digest(context.requestDigest)) add(issues, "AUTH_DIGEST", "context.requestDigest", "Expected a SHA-256 request digest.");
  if (!digest(context.currentWorkspaceIdentityDigest)) add(issues, "AUTH_DIGEST", "context.currentWorkspaceIdentityDigest", "Expected a SHA-256 workspace identity digest.");
  if (!digest(context.currentWorkspaceSnapshotDigest)) add(issues, "AUTH_DIGEST", "context.currentWorkspaceSnapshotDigest", "Expected a SHA-256 workspace snapshot digest.");
  if (!digest(context.currentSourceDigest)) add(issues, "AUTH_DIGEST", "context.currentSourceDigest", "Expected a SHA-256 source document digest.");
  if (!digest(context.currentCatalogDigest)) add(issues, "AUTH_DIGEST", "context.currentCatalogDigest", "Expected a SHA-256 catalog digest.");
  if (!bounded(context.currentPolicyRevision, 128)) add(issues, "AUTH_POLICY_REVISION", "context.currentPolicyRevision", "Current policy revision is required.");
  if (!date(context.now)) add(issues, "AUTH_DATE", "context.now", "Current time must be an ISO-8601 timestamp with timezone.");
  if (issues.length) return { authorized: false, issues };

  if (request.action.length !== 1 || request.action[0] !== "tool-execution") {
    add(issues, "AUTH_ACTION_DENIED", "request.action", "Protocol v1 dispatch accepts only a single tool-execution action.");
  }
  if (policy.defaultEffect !== "deny" ||
      policy.allowNetwork !== false ||
      policy.allowSecrets !== false ||
      policy.allowWorkspaceWrites !== false) {
    add(issues, "AUTH_POLICY_UNSAFE", "policy", "Dispatch requires default-deny with network, secrets and workspace writes disabled.");
  }
  if (!policy.allowedAdapterIds.includes(request.adapter.id)) {
    add(issues, "AUTH_ADAPTER_DENIED", "request.adapter.id", "Adapter is not allowlisted by the current policy.");
  }
  if (!request.action.every(action => policy.allowedActions.includes(action))) {
    add(issues, "AUTH_ACTION_DENIED", "request.action", "Requested action is not allowed by the current policy.");
  }
  if (!request.action.every(action => policy.requireApprovalFor.includes(action))) {
    add(issues, "AUTH_APPROVAL_REQUIRED", "request.action", "Every tool-execution action must be covered by the approval policy.");
  }
  if (!request.invocation.environmentKeys.every(key => policy.allowedEnvironmentKeys.includes(key))) {
    add(issues, "AUTH_ENV_DENIED", "request.invocation.environmentKeys", "Request includes an environment key outside the current policy allowlist.");
  }
  if (request.limits.timeoutMs > policy.maxTimeoutMs ||
      request.limits.maxStdoutBytes > policy.maxStdoutBytes ||
      request.limits.maxStderrBytes > policy.maxStderrBytes ||
      request.limits.maxProcesses > policy.maxProcesses) {
    add(issues, "AUTH_LIMIT_EXCEEDED", "request.limits", "Request limits exceed the current execution policy.");
  }
  if (request.policyRevision !== policy.revision ||
      request.policyRevision !== context.currentPolicyRevision) {
    add(issues, "AUTH_POLICY_STALE", "request.policyRevision", "Request was created under a different policy revision.");
  }
  if (request.workspace.identityDigest !== context.currentWorkspaceIdentityDigest ||
      grant.workspaceIdentityDigest !== context.currentWorkspaceIdentityDigest) {
    add(issues, "AUTH_WORKSPACE_STALE", "workspace.identityDigest", "Workspace identity changed after request approval.");
  }
  if (request.workspace.snapshotDigest !== context.currentWorkspaceSnapshotDigest ||
      grant.workspaceSnapshotDigest !== context.currentWorkspaceSnapshotDigest) {
    add(issues, "AUTH_WORKSPACE_CONTENT_STALE", "workspace.snapshotDigest", "Workspace content changed after request approval.");
  }
  if (request.source.documentDigest !== context.currentSourceDigest) {
    add(issues, "AUTH_SOURCE_STALE", "source.documentDigest", "Workflow Graph document changed after request approval.");
  }
  if (request.adapter.catalogDigest !== context.currentCatalogDigest) {
    add(issues, "AUTH_CATALOG_STALE", "adapter.catalogDigest", "Adapter Catalog changed after request approval.");
  }

  if (grant.requestDigest !== context.requestDigest) {
    add(issues, "AUTH_GRANT_REQUEST_MISMATCH", "grant.requestDigest", "Approval grant is not bound to the exact current request.");
  }
  if (grant.adapterId !== request.adapter.id ||
      grant.adapterVersion !== request.adapter.version) {
    add(issues, "AUTH_GRANT_ADAPTER_MISMATCH", "grant.adapterId", "Approval grant adapter binding does not match the request.");
  }
  if (grant.policyRevision !== request.policyRevision) {
    add(issues, "AUTH_GRANT_POLICY_MISMATCH", "grant.policyRevision", "Approval grant policy binding does not match the request.");
  }
  if (grant.action.length !== request.action.length ||
      !grant.action.every(action => request.action.includes(action))) {
    add(issues, "AUTH_GRANT_ACTION_MISMATCH", "grant.action", "Approval grant action scope does not exactly match the request.");
  }
  if (grant.issuer !== "trusted-host" || grant.usage !== "single") {
    add(issues, "AUTH_GRANT_TRUST", "grant", "Only trusted-host single-use grants are accepted.");
  }

  const nowMs = Date.parse(context.now);
  const requestCreatedAtMs = Date.parse(request.createdAt);
  const approvedAtMs = Date.parse(grant.approvedAt);
  const expiresAtMs = Date.parse(grant.expiresAt);
  if (requestCreatedAtMs > nowMs || nowMs - requestCreatedAtMs > 86_400_000) {
    add(issues, "AUTH_REQUEST_STALE", "request.createdAt", "Execution request must be current and no more than 24 hours old.");
  }
  if (approvedAtMs < requestCreatedAtMs || approvedAtMs > nowMs ||
      expiresAtMs <= nowMs || expiresAtMs - approvedAtMs > 300_000) {
    add(issues, "AUTH_GRANT_EXPIRED", "grant.expiresAt", "Grant approval must follow request creation, be current, and expire within five minutes.");
  }

  return { authorized: issues.length === 0, issues };
}


/** Canonical, key-sorted JSON for hashing an already validated execution request. */
export function canonicalizeExecutionRequest(value: unknown): string {
  const validation = validateExecutionRequest(value);
  if (!validation.valid) throw new TypeError("Cannot canonicalize an invalid execution request");
  const serialize = (item: unknown): string => {
    if (item === null) return "null";
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      return JSON.stringify(item) ?? "null";
    }
    if (Array.isArray(item)) return "[" + item.map(serialize).join(",") + "]";
    if (record(item)) {
      return "{" + Object.keys(item).sort().map(key =>
        JSON.stringify(key) + ":" + serialize(item[key])
      ).join(",") + "}";
    }
    throw new TypeError("Execution request contains a non-JSON value");
  };
  return serialize(value);
}
