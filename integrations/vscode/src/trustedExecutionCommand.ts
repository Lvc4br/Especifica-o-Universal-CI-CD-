import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import {
  validateWorkflowGraph,
  type ExecutionPolicy
} from "@universal-cicd/contracts";
import {
  canonicalizeExecutionValue,
  HostApprovalGrantStore
} from "./executionAuthorization.js";
import { createHostExecutionCoordinator } from "./hostExecutionCoordinator.js";
import { loadTrustedAdapterCatalog } from "./trustedAdapterCatalog.js";
import { TrustedExecutableResolver, type TrustedExecutablePathMap } from "./trustedExecutableResolver.js";
import { TrustedProcessRunner } from "./trustedProcessRunner.js";

const MAX_GRAPH_BYTES = 1_000_000;

function digestWorkspace(uri: string, physicalRoot: string): string {
  return createHash("sha256").update(uri + "\n" + physicalRoot, "utf8").digest("hex");
}
function isWithin(root: string, candidate: string): boolean {
  const relativePath = path.relative(root, candidate);
  return relativePath === "" || (relativePath !== ".." &&
    !relativePath.startsWith(".." + path.sep) && !path.isAbsolute(relativePath));
}
function redactCommonCredentials(value: string): string {
  return value
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "[REDACTED_SLACK_TOKEN]");
}
function getGlobal<T>(configuration: vscode.WorkspaceConfiguration, key: string): T | undefined {
  return configuration.inspect<T>(key)?.globalValue;
}
function createPolicy(
  configuration: vscode.WorkspaceConfiguration,
  expectedExecutablePathsSnapshot: string,
  expectedEnvironmentKeysSnapshot: string
): ExecutionPolicy {
  if (getGlobal<boolean>(configuration, "enableTrustedLocalExecution") !== true) {
    throw new Error("Trusted local execution is disabled in global settings.");
  }
  const configuredIds = getGlobal<unknown>(configuration, "trustedAdapterIds");
  if (!Array.isArray(configuredIds) || configuredIds.length === 0 ||
      !configuredIds.every(id => typeof id === "string") ||
      new Set(configuredIds).size !== configuredIds.length) {
    throw new Error("Configure a non-empty global adapter allowlist before execution.");
  }
  const executablePaths = getGlobal<unknown>(configuration, "trustedExecutablePaths");
  if (!executablePaths || typeof executablePaths !== "object" || Array.isArray(executablePaths)) {
    throw new Error("Configure trustedExecutablePaths como um mapa global de IDs para caminhos absolutos.");
  }
  if (canonicalizeExecutionValue(executablePaths) !== expectedExecutablePathsSnapshot) {
    throw new Error("A configuração global de executáveis mudou durante a execução; inicie novamente.");
  }
  const configuredEnvironmentKeys = getGlobal<unknown>(configuration, "trustedEnvironmentKeys") ?? [];
  if (!Array.isArray(configuredEnvironmentKeys) ||
      !configuredEnvironmentKeys.every(key => typeof key === "string" &&
        /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) &&
        !/(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|API[_-]?KEY)/i.test(key)) ||
      new Set(configuredEnvironmentKeys).size !== configuredEnvironmentKeys.length) {
    throw new Error("trustedEnvironmentKeys must contain unique, non-secret global environment key names.");
  }
  if (canonicalizeExecutionValue(configuredEnvironmentKeys) !== expectedEnvironmentKeysSnapshot) {
    throw new Error("A allowlist global de ambiente mudou durante a execução; inicie novamente.");
  }
  const policyBody: Omit<ExecutionPolicy, "revision"> = {
    protocolVersion: "1",
    defaultEffect: "deny",
    allowedAdapterIds: [...configuredIds].sort(),
    allowedActions: ["read-only", "tool-execution"],
    maxTimeoutMs: 900_000,
    maxStdoutBytes: MAX_GRAPH_BYTES,
    maxStderrBytes: MAX_GRAPH_BYTES,
    maxProcesses: 1,
    allowNetwork: false,
    allowSecrets: false,
    allowWorkspaceWrites: false,
    allowedEnvironmentKeys: [] as string[],
    requireApprovalFor: ["tool-execution"]
  };
  const revision = createHash("sha256")
    .update(canonicalizeExecutionValue({ policy: policyBody, executablePaths, configuredEnvironmentKeys }), "utf8")
    .digest("hex");
  return { ...policyBody, revision };
}

async function readWorkspaceGraph(workspace: vscode.WorkspaceFolder): Promise<{
  graph: unknown;
  workspaceRoot: string;
}> {
  const workspaceRoot = await realpath(workspace.uri.fsPath);
  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false,
    canSelectFiles: true,
    canSelectFolders: false,
    defaultUri: workspace.uri,
    openLabel: "Selecionar Workflow Graph",
    title: "Universal CI/CD — Selecionar pipeline",
    filters: { "Workflow Graph": ["json"] }
  });
  if (!selected?.[0]) throw new Error("Nenhum Workflow Graph foi selecionado.");
  const graphPath = await realpath(selected[0].fsPath);
  if (!isWithin(workspaceRoot, graphPath) || !(await stat(graphPath)).isFile()) {
    throw new Error("O arquivo do workflow precisa ser um arquivo regular dentro do workspace.");
  }
  const info = await stat(graphPath);
  if (info.size > MAX_GRAPH_BYTES) throw new Error("O Workflow Graph excede o limite de 1 MB.");
  const graph = JSON.parse(await readFile(graphPath, "utf8")) as unknown;
  const validation = validateWorkflowGraph(graph);
  if (!validation.valid) {
    throw new Error("Workflow Graph inválido: " + validation.issues.map(issue => issue.code).join(", "));
  }
  return { graph, workspaceRoot };
}

export function registerTrustedExecutionCommand(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel
): vscode.Disposable {
  const command = vscode.commands.registerCommand("universalCicd.executeTrustedStep", async () => {
    try {
      const workspace = vscode.workspace.workspaceFolders?.[0];
      if (!workspace) {
        void vscode.window.showWarningMessage("Abra uma pasta de workspace antes de executar um adapter confiável.");
        return;
      }
      const configuration = vscode.workspace.getConfiguration("universalCicd");
      if (getGlobal<boolean>(configuration, "enableTrustedLocalExecution") !== true) {
        void vscode.window.showWarningMessage(
          "Execução local confiável está desativada. Habilite-a nas configurações globais do Universal CI/CD."
        );
        return;
      }

      const catalog = await loadTrustedAdapterCatalog(context.extensionPath);
      const configuredIds = getGlobal<unknown>(configuration, "trustedAdapterIds");
      if (!Array.isArray(configuredIds) || configuredIds.some(id =>
        typeof id !== "string" || !catalog.adapters.some(adapter => adapter.id === id))) {
        throw new Error("A allowlist global contém IDs ausentes do catálogo confiável.");
      }
      const executablePaths = getGlobal<unknown>(configuration, "trustedExecutablePaths");
      if (!executablePaths || typeof executablePaths !== "object" || Array.isArray(executablePaths)) {
        throw new Error("Configure trustedExecutablePaths como um mapa global de IDs para caminhos absolutos.");
      }
      const executablePathsSnapshot = canonicalizeExecutionValue(executablePaths);
      const configuredEnvironmentKeys = getGlobal<unknown>(configuration, "trustedEnvironmentKeys") ?? [];
      if (!Array.isArray(configuredEnvironmentKeys) || !configuredEnvironmentKeys.every(key => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key))) {
        throw new Error("Configure trustedEnvironmentKeys como uma lista global de nomes de variáveis.");
      }
      const environmentKeysSnapshot = canonicalizeExecutionValue(configuredEnvironmentKeys);
      const executableResolver = new TrustedExecutableResolver(executablePaths as TrustedExecutablePathMap);
      const { graph, workspaceRoot } = await readWorkspaceGraph(workspace);
      const workflow = graph as {
        jobs: Record<string, { name?: string; steps: Array<{ id: string; name?: string; run: Record<string, unknown> }> }>;
      };
      const stepOptions = Object.entries(workflow.jobs).flatMap(([jobId, job]) =>
        job.steps.map(step => ({
          label: step.name || step.id,
          description: job.name || jobId,
          detail: jobId + " / " + step.id,
          jobId,
          stepId: step.id
        }))
      );
      if (stepOptions.length === 0) throw new Error("O Workflow Graph não contém etapas executáveis.");
      const selected = await vscode.window.showQuickPick(stepOptions, {
        placeHolder: "Selecione uma etapa do Workflow Graph",
        matchOnDescription: true,
        matchOnDetail: true
      });
      if (!selected) return;

      const canonicalWorkspaceUri = workspace.uri.toString(true);
      const physicalWorkspaceRoot = workspaceRoot;
      const workspaceIdentityDigest = digestWorkspace(canonicalWorkspaceUri, physicalWorkspaceRoot);
      const grantStore = new HostApprovalGrantStore();
      let selectedAdapter: Awaited<ReturnType<typeof catalog.resolveAdapter>> = undefined;

      const getPolicy = () => createPolicy(configuration, executablePathsSnapshot, environmentKeysSnapshot);
      const getCurrentContext = () => {
        try {
          const currentWorkspace = (vscode.workspace.workspaceFolders ?? [])
            .find(folder => folder.uri.toString(true) === canonicalWorkspaceUri);
          if (!currentWorkspace || !selectedAdapter) return undefined;
          const currentRoot = realpathSync(currentWorkspace.uri.fsPath);
          const policy = getPolicy();
          return {
            workspaceIdentityDigest: digestWorkspace(canonicalWorkspaceUri, currentRoot),
            policyRevision: policy.revision,
            adapterId: selectedAdapter.id,
            adapterVersion: selectedAdapter.version,
            catalogDigest: selectedAdapter.catalogDigest
          };
        } catch {
          return undefined;
        }
      };

      const runner = new TrustedProcessRunner({
        grantStore,
        resolveExecutable: executableId => executableResolver.resolve(executableId),
        resolveWorkspaceRoot: async uri => {
          if (uri !== canonicalWorkspaceUri) throw new Error("Workspace URI changed.");
          const current = (vscode.workspace.workspaceFolders ?? [])
            .find(folder => folder.uri.toString(true) === canonicalWorkspaceUri);
          if (!current) throw new Error("Workspace was closed.");
          return realpath(current.uri.fsPath);
        },
        validateWorkspaceIdentity: async identity => {
          const current = (vscode.workspace.workspaceFolders ?? [])
            .find(folder => folder.uri.toString(true) === canonicalWorkspaceUri);
          if (!current || identity.canonicalUri !== canonicalWorkspaceUri) return false;
          const currentRoot = await realpath(current.uri.fsPath);
          return identity.identityDigest === digestWorkspace(canonicalWorkspaceUri, currentRoot);
        },
        validateAdapter: async (adapter, executableId) => {
          const freshCatalog = await loadTrustedAdapterCatalog(context.extensionPath);
          if (freshCatalog.digest !== adapter.catalogDigest || adapter.version !== "1.0.0") return false;
          const definition = freshCatalog.adapters.find(item => item.id === adapter.id) as
            | { id: string; tool?: string; variants?: Array<{ tool: string }> }
            | undefined;
          if (!definition) return false;
          const tools = [
            ...(definition.tool ? [definition.tool] : []),
            ...(definition.variants ?? []).map(variant => variant.tool)
          ];
          return tools.includes(executableId);
        },
        resolveEnvironment: async keys => {
          const environment: Record<string, string> = Object.create(null) as Record<string, string>;
          for (const key of keys) {
            if (/(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|API[_-]?KEY)/i.test(key)) {
              throw new Error("Secret-like environment keys are not available to trusted adapters.");
            }
            const value = process.env[key];
            if (typeof value !== "string") throw new Error("Required host environment key is unavailable: " + key);
            environment[key] = value;
          }
          return environment;
        },
        redactOutput: text => redactCommonCredentials(text),
        appVersion: String(context.extension.packageJSON.version ?? "0.0.0")
      });

      const coordinator = createHostExecutionCoordinator({
        grantStore,
        runner,
        getPolicy,
        getCurrentContext,
        resolveAdapter: async (step, root) => {
          const resolved = await catalog.resolveAdapter(step, root);
          if (!resolved) {
            selectedAdapter = undefined;
            return undefined;
          }
          selectedAdapter = {
            ...resolved,
            async buildInvocation(currentStep, currentRoot) {
              const invocation = await resolved.buildInvocation(currentStep, currentRoot);
              // Resolve the binary before presenting approval; the runner resolves it again after approval.
              const executable = await executableResolver.resolveDefinition(invocation.executableId);
              return {
                ...invocation,
                args: [...executable.prefixArgs, ...invocation.args],
                environmentKeys: [...configuredEnvironmentKeys]
              };
            }
          };
          return selectedAdapter;
        },
        showModal: async preview => {
          const message = [
            "EXECUÇÃO LOCAL EXPLÍCITA — Revise antes de aprovar",
            "",
            "Adapter: " + preview.adapter + " (" + preview.adapterId + ")",
            "Versão: " + preview.adapterVersion,
            "Executable ID confiável: " + preview.executableId,
            "Argumentos exatos (JSON):",
            ...preview.args.map((argument, index) => (index + 1) + ". " + argument),
            "Diretório de trabalho: " + preview.workingDirectory,
            "Environment keys: " + (preview.environmentKeys.join(", ") || "(nenhuma)"),
            "Timeout: " + preview.timeoutMs + " ms",
            "Limites stdout/stderr: " + preview.maxStdoutBytes + " / " + preview.maxStderrBytes + " bytes",
            "Processos de topo: " + preview.maxProcesses,
            "Efeitos conhecidos:",
            ...preview.knownSideEffects.map(effect => "- " + effect),
            "",
            preview.warning,
            "",
            "A aprovação não é um sandbox. Código do projeto pode executar subprocessos e acessar recursos da conta do sistema."
          ].join("\n");
          const choice = await vscode.window.showWarningMessage(
            message,
            { modal: true },
            "Aprovar uma vez",
            "Negar"
          );
          if (choice === "Aprovar uma vez") return "approve";
          if (choice === "Negar") return "deny";
          return undefined;
        }
      });

      const result = await coordinator.execute({
        graph,
        jobId: selected.jobId,
        stepId: selected.stepId,
        canonicalWorkspaceUri,
        workspaceRoot,
        workspaceIdentityDigest
      });
      if (result.status !== "completed") {
        output.appendLine("Execução confiável não iniciada: " + result.status + ".");
        if (result.status === "denied") void vscode.window.showInformationMessage("Execução negada.");
        else if (result.status === "cancelled") void vscode.window.showInformationMessage("Execução cancelada.");
        else void vscode.window.showWarningMessage("Execução bloqueada. Verifique a allowlist, o catálogo, os caminhos e a política global.");
        return;
      }

      const receipt = result.receipt;
      output.appendLine("Trusted local execution: " + receipt.outcome);
      output.appendLine("Adapter: " + receipt.adapterId + "@" + receipt.adapterVersion);
      output.appendLine("Request digest: " + receipt.requestDigest);
      if (receipt.stdout.redactedPreview) output.appendLine("stdout (redacted):\n" + receipt.stdout.redactedPreview);
      if (receipt.stderr.redactedPreview) output.appendLine("stderr (redacted):\n" + receipt.stderr.redactedPreview);
      for (const warning of receipt.warnings) output.appendLine("Warning: " + warning);
      output.show(true);
      if (receipt.outcome === "succeeded") {
        void vscode.window.showInformationMessage("Universal CI/CD: etapa concluída com sucesso.");
      } else {
        void vscode.window.showWarningMessage("Universal CI/CD: etapa terminou com resultado " + receipt.outcome + ".");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido.";
      output.appendLine("Trusted local execution blocked: " + message);
      void vscode.window.showErrorMessage("Execução confiável bloqueada: " + message);
    }
  });
  context.subscriptions.push(command);
  return command;
}
