import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  createDockerExecutionServices
} from "./dockerExecutionServices";
import type {
  DockerAdapterRuntime
} from "./dockerSandboxProvider";
import type {
  ModalApprovalHost
} from "./vscodeExecutionApprovalPrompt";

export interface SandboxExecutionSettings {
  enabled: boolean;
  runtimeImage: string;
  adapters: Readonly<Record<string, DockerAdapterRuntime>>;
  dockerExecutable: string;
  maxTimeoutSeconds: number;
  memoryMb: number;
  cpuCount: number;
  tmpfsMb: number;
  maxProcesses: number;
}

export interface SandboxExecutionWorkspace {
  scheme: string;
  uri: string;
  fsPath: string;
  name: string;
}

export interface SandboxExecutionOutput {
  clear(): void;
  appendLine(value: string): void;
  show(preserveFocus?: boolean): void;
}

export interface SandboxExecutionCommandHost {
  workspace: SandboxExecutionWorkspace;
  settings: SandboxExecutionSettings;
  output: SandboxExecutionOutput;
  selectWorkflowGraph(defaultDirectory: string): Promise<string | undefined>;
  findProjectFiles(exclude: string, limit: number): Promise<string[]>;
  showApprovalModal: ModalApprovalHost["showWarningMessage"];
  showWarningMessage(message: string, ...items: string[]): PromiseLike<string | undefined>;
  showInformationMessage(message: string): PromiseLike<unknown>;
  showErrorMessage(message: string): PromiseLike<unknown>;
  openSettings(section: string): Promise<void>;
}

export interface SandboxExecutionCommandContext {
  extensionPath: string;
  appVersion: string;
}

export type SandboxExecutionCommandResult =
  | { status: "disabled" | "cancelled" }
  | { status: "blocked"; issues: Array<{ code: string; path: string; message: string }> }
  | { status: "denied"; requestId: string; completedSteps: number }
  | { status: "failed"; requestId: string; reason: string; completedSteps: number }
  | { status: "completed"; completedSteps: number };

const MAX_INPUT_BYTES = 1_000_000;
const MAX_PROJECT_FILES = 10_000;
const OUTPUT_LIMIT_BYTES = 1_048_576;

export async function executeWorkflowInSandbox(
  host: SandboxExecutionCommandHost,
  context: SandboxExecutionCommandContext
): Promise<SandboxExecutionCommandResult> {
  if (!host.settings.enabled) {
    const choice = await host.showWarningMessage(
      "A execução Docker está desabilitada por padrão. Habilite-a somente depois de configurar uma imagem confiável pinada por digest e adapters globais.",
      "Abrir configurações"
    );
    if (choice === "Abrir configurações") await host.openSettings("universalCicd.execution");
    return { status: "disabled" };
  }
  if (host.workspace.scheme !== "file") {
    await host.showWarningMessage("A execução Docker local aceita somente workspaces locais com URI file://.");
    return { status: "blocked", issues: [{
      code: "SANDBOX_LOCAL_WORKSPACE_REQUIRED",
      path: "workspace",
      message: "A workspace atual não é um diretório local file://."
    }] };
  }

  // Fail closed before selecting a workflow or asking for approval. The current
  // Docker provider mounts the entire workspace, so repository code could read
  // credentials stored in project files even though the mount is read-only.
  const workspaceSafetyIssue = getWorkspaceSnapshotSafetyIssue();
  if (workspaceSafetyIssue) {
    host.output.clear();
    host.output.appendLine("Universal CI/CD — execução bloqueada por segurança");
    host.output.appendLine(workspaceSafetyIssue.message);
    host.output.show(true);
    await host.showErrorMessage("Universal CI/CD: execução bloqueada até a proteção dos arquivos sensíveis do workspace.");
    return { status: "blocked", issues: [workspaceSafetyIssue] };
  }

  try {
    const workspaceRoot = realpathSync(host.workspace.fsPath);
    const workspaceInfo = lstatSync(workspaceRoot);
    if (!workspaceInfo.isDirectory()) throw new Error("A pasta do workspace não é um diretório.");
    const workflowPath = await host.selectWorkflowGraph(workspaceRoot);
    if (!workflowPath) return { status: "cancelled" };
    const workflowBytes = readBoundedWorkspaceFile(workspaceRoot, workflowPath, "Workflow Graph");
    const workflowGraph = JSON.parse(workflowBytes.toString("utf8")) as unknown;

    const catalogPath = resolveCatalogPath(context.extensionPath);
    const catalogBytes = readBoundedExtensionFile(catalogPath, "Adapter Catalog");
    const adapterCatalog = JSON.parse(catalogBytes.toString("utf8")) as {
      adapters?: Array<{ id: string; version?: string; actions?: string[] }>;
    };
    const catalogAdapters = new Map((adapterCatalog.adapters ?? []).map(adapter => [adapter.id, adapter]));
    const configuredAdapterIds = Object.keys(host.settings.adapters ?? {}).sort();
    if (configuredAdapterIds.length === 0) {
      throw new Error("Nenhum adapter runtime global foi configurado em universalCicd.execution.adapters.");
    }
    for (const adapterId of configuredAdapterIds) {
      const configured = host.settings.adapters[adapterId];
      const catalogAdapter = catalogAdapters.get(adapterId);
      if (!catalogAdapter) {
        throw new Error(`O adapter global "${adapterId}" não existe no catálogo empacotado.`);
      }
      if (!catalogAdapter.version || !catalogAdapter.actions?.includes("tool-execution")) {
        throw new Error(`O adapter "${adapterId}" não possui version/actions para execução segura.`);
      }
      if (configured.version !== catalogAdapter.version) {
        throw new Error(`A versão do runtime adapter "${adapterId}" não corresponde ao catálogo.`);
      }
    }

    const projectPaths = await host.findProjectFiles(
      "**/{.git,node_modules,.venv,venv,vendor,dist,build,out}/**",
      MAX_PROJECT_FILES
    );
    const projectFilePaths = collectProjectEvidence(workspaceRoot, projectPaths);
    const policy = createLocalDefaultDenyPolicy(host.settings);
    const workspaceIdentityDigest = sha256(host.workspace.uri + "\0" + workspaceRoot);
    const documentDigest = sha256(workflowBytes);
    const catalogDigest = sha256(catalogBytes);

    const services = createDockerExecutionServices({
      runtimeImage: host.settings.runtimeImage,
      adapters: host.settings.adapters,
      dockerExecutable: host.settings.dockerExecutable || "docker",
      appVersion: context.appVersion,
      createReceiptId: randomUUID,
      createGrantId: randomUUID,
      memoryBytes: host.settings.memoryMb * 1024 * 1024,
      cpuCount: host.settings.cpuCount,
      tmpfsBytes: host.settings.tmpfsMb * 1024 * 1024,
      maxProcesses: host.settings.maxProcesses,
      modalHost: { showWarningMessage: host.showApprovalModal }
    });

    host.output.clear();
    host.output.appendLine("Universal CI/CD — execução local isolada");
    host.output.appendLine(`Workspace: ${host.workspace.name}`);
    host.output.appendLine(`Runtime: ${host.settings.runtimeImage}`);
    host.output.appendLine("Segurança: arquivos do workspace ainda seriam legíveis; a execução permanece bloqueada até snapshot filtrado.");
    host.output.appendLine("Aprovação: modal única por etapa; execução sequencial na ordem topológica.");
    host.output.show(true);

    const result = await services.workflowOrchestrator.executeWorkflow({
      workflowGraph,
      adapterCatalog,
      projectFilePaths,
      workspace: {
        canonicalUri: host.workspace.uri,
        identityDigest: workspaceIdentityDigest
      },
      documentDigest,
      catalogDigest,
      policy,
      createdAt: new Date().toISOString(),
      requestIdForStep: () => randomUUID(),
      resolveWorkingDirectory: ({ relativePath }) => {
        const candidate = resolve(workspaceRoot, relativePath);
        const resolvedPath = realpathSync(candidate);
        const pathFromRoot = relative(workspaceRoot, resolvedPath);
        const withinWorkspace = pathFromRoot === "" ||
          (pathFromRoot !== ".." && !pathFromRoot.startsWith(".." + sep) && !isAbsolute(pathFromRoot));
        return { path: resolvedPath, withinWorkspace };
      }
    });

    if (result.status === "blocked") {
      host.output.appendLine("");
      host.output.appendLine("Execução bloqueada antes de iniciar:");
      for (const issue of result.issues) {
        host.output.appendLine(`• [${issue.code}] ${issue.path}: ${issue.message}`);
      }
      await host.showErrorMessage("Universal CI/CD: o workflow foi bloqueado pela validação de segurança. Consulte Output.");
      return result;
    }
    if (result.status === "denied") {
      appendReceipts(host.output, result.completedSteps);
      host.output.appendLine(`Execução interrompida por recusa na etapa ${result.requestId}.`);
      await host.showWarningMessage("Universal CI/CD: execução interrompida pela decisão do usuário.");
      return {
        status: "denied",
        requestId: result.requestId,
        completedSteps: result.completedSteps.length
      };
    }
    if (result.status === "failed") {
      appendReceipts(host.output, result.completedSteps);
      host.output.appendLine(`Falha na etapa ${result.requestId}: ${result.reason}`);
      await host.showErrorMessage("Universal CI/CD: uma etapa falhou ou foi bloqueada. As etapas seguintes não foram executadas.");
      return {
        status: "failed",
        requestId: result.requestId,
        reason: result.reason,
        completedSteps: result.completedSteps.length
      };
    }

    appendReceipts(host.output, result.steps);
    host.output.appendLine(`Concluído: ${result.steps.length} etapa(s).`);
    await host.showInformationMessage(`Universal CI/CD: ${result.steps.length} etapa(s) concluída(s) no sandbox Docker.`);
    return { status: "completed", completedSteps: result.steps.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro desconhecido";
    host.output.appendLine("");
    host.output.appendLine("Falha ao preparar/usar o sandbox Docker: " + message);
    host.output.show(true);
    await host.showErrorMessage("Universal CI/CD: não foi possível iniciar a execução isolada. Consulte Output e as configurações.");
    return {
      status: "blocked",
      issues: [{
        code: "SANDBOX_COMMAND_SETUP",
        path: "$",
        message
      }]
    };
  }
}

export function createLocalDefaultDenyPolicy(settings: SandboxExecutionSettings) {
  assertBoundedInteger(settings.maxTimeoutSeconds, 1, 3600, "maxTimeoutSeconds");
  assertBoundedInteger(settings.memoryMb, 64, 8192, "memoryMb");
  assertBoundedInteger(settings.tmpfsMb, 1, 1024, "tmpfsMb");
  assertBoundedInteger(settings.maxProcesses, 1, 32, "maxProcesses");
  if (!Number.isFinite(settings.cpuCount) || settings.cpuCount < 0.1 || settings.cpuCount > 8) {
    throw new TypeError("cpuCount must be between 0.1 and 8");
  }

  const allowedAdapterIds = Object.keys(settings.adapters ?? {}).sort();
  if (allowedAdapterIds.length === 0) throw new TypeError("At least one trusted adapter must be configured.");
  const policyBase = {
    protocolVersion: "1" as const,
    defaultEffect: "deny" as const,
    allowedAdapterIds,
    allowedActions: ["tool-execution" as const],
    maxTimeoutMs: settings.maxTimeoutSeconds * 1000,
    maxStdoutBytes: OUTPUT_LIMIT_BYTES,
    maxStderrBytes: OUTPUT_LIMIT_BYTES,
    maxProcesses: settings.maxProcesses,
    allowNetwork: false as const,
    allowSecrets: false as const,
    allowWorkspaceWrites: false as const,
    allowedEnvironmentKeys: [] as string[],
    requireApprovalFor: ["tool-execution" as const]
  };
  const revisionMaterial = {
    policyBase,
    runtimeImage: settings.runtimeImage,
    dockerExecutable: settings.dockerExecutable,
    memoryMb: settings.memoryMb,
    cpuCount: settings.cpuCount,
    tmpfsMb: settings.tmpfsMb,
    adapters: allowedAdapterIds.map(id => [
      id,
      settings.adapters[id].version,
      settings.adapters[id].entrypoint
    ])
  };
  const revision = "local-" + sha256(JSON.stringify(revisionMaterial)).slice(0, 24);
  return { ...policyBase, revision };
}

function getWorkspaceSnapshotSafetyIssue(): { code: string; path: string; message: string } | undefined {
  return {
    code: "SANDBOX_WORKSPACE_SECRET_FILTER_UNAVAILABLE",
    path: "workspace",
    message: "A execução Docker está bloqueada: arquivos sensíveis do workspace ainda podem ser lidos. Um snapshot filtrado e verificado é obrigatório antes de habilitar a execução."
  };
}

function collectProjectEvidence(workspaceRoot: string, paths: readonly string[]): string[] {
  if (paths.length > MAX_PROJECT_FILES) {
    throw new Error(`A evidência do workspace excede ${MAX_PROJECT_FILES} arquivos.`);
  }
  const result = new Set<string>();
  for (const candidate of paths) {
    try {
      const info = lstatSync(candidate);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      const resolved = realpathSync(candidate);
      const relativePath = relative(workspaceRoot, resolved);
      if (relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) continue;
      result.add(relativePath.replace(/\\/g, "/"));
    } catch {
      // Files can disappear or become inaccessible during the read-only scan.
    }
  }
  return [...result].slice(0, MAX_PROJECT_FILES);
}

function readBoundedWorkspaceFile(workspaceRoot: string, candidate: string, label: string): Buffer {
  const originalInfo = lstatSync(candidate);
  if (!originalInfo.isFile() || originalInfo.isSymbolicLink() || originalInfo.size > MAX_INPUT_BYTES) {
    throw new Error(`${label} deve ser um arquivo regular de até 1 MB.`);
  }
  const resolved = realpathSync(candidate);
  const relativePath = relative(workspaceRoot, resolved);
  if (relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
    throw new Error(`${label} precisa estar dentro do workspace.`);
  }
  const info = lstatSync(resolved);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_INPUT_BYTES) {
    throw new Error(`${label} deve ser um arquivo regular de até 1 MB.`);
  }
  return readFileSync(resolved);
}

function readBoundedExtensionFile(candidate: string, label: string): Buffer {
  const originalInfo = lstatSync(candidate);
  if (!originalInfo.isFile() || originalInfo.isSymbolicLink() || originalInfo.size > MAX_INPUT_BYTES) {
    throw new Error(`${label} deve ser um arquivo regular de até 1 MB.`);
  }
  const resolved = realpathSync(candidate);
  const info = lstatSync(resolved);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_INPUT_BYTES) {
    throw new Error(`${label} deve ser um arquivo regular de até 1 MB.`);
  }
  return readFileSync(resolved);
}

function resolveCatalogPath(extensionPath: string): string {
  const packaged = join(
    extensionPath, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json"
  );
  const development = resolve(extensionPath, "..", "..", "Schemas", "adapter-catalog.json");
  if (existsSync(packaged)) return packaged;
  if (existsSync(development)) return development;
  throw new Error("O catálogo canônico de adapters não foi encontrado na extensão.");
}

function assertBoundedInteger(value: number, minimum: number, maximum: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`${field} must be between ${minimum} and ${maximum}`);
  }
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function appendReceipts(output: SandboxExecutionOutput, steps: Array<{
  request: {
    source: { jobId: string; stepId: string };
    adapter: { id: string; version: string };
  };
  receipt: {
    outcome: string;
    exitCode?: number;
    stdout: { bytes: number };
    stderr: { bytes: number };
  };
}>): void {
  output.appendLine("");
  output.appendLine("Recibos de execução:");
  for (const step of steps) {
    const { request, receipt } = step;
    output.appendLine(
      `• ${request.source.jobId}/${request.source.stepId} — ${request.adapter.id}@${request.adapter.version}: ${receipt.outcome}` +
      ` (exit=${receipt.exitCode ?? "n/a"}, stdout=${receipt.stdout.bytes} B, stderr=${receipt.stderr.bytes} B)`
    );
  }
}
