import * as vscode from "vscode";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep, join } from "node:path";
import type { ExecutionPolicy } from "@universal-cicd/contracts";
import { buildTrustedExecutionRequests } from "./executionRequestBuilder";
import { digestExecutionRequest, issueExecutionApprovalGrant } from "./executionApproval";
import { ExecutionAuditStore } from "./executionAuditStore";
import { clearLocalExecutionGrants, storeLocalExecutionGrant } from "./executionGrantVault";

const MAX_JSON_BYTES = 2_000_000;
const EXCLUDES = "**/{node_modules,.git,.hg,.svn,dist,build,out,.next,.venv,coverage}/**";

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

function readWorkspaceJson(filePath: string, workspaceRoot: string): string {
  const root = realpathSync(workspaceRoot);
  const linkInfo = lstatSync(filePath);
  if (linkInfo.isSymbolicLink() || !linkInfo.isFile() || linkInfo.size > MAX_JSON_BYTES) {
    throw new Error("O arquivo selecionado precisa ser um JSON regular de até 2 MB, sem symlink.");
  }
  const resolved = realpathSync(filePath);
  if (!isWithin(root, resolved)) throw new Error("O arquivo selecionado está fora do workspace.");
  const info = statSync(resolved);
  if (!info.isFile() || info.size > MAX_JSON_BYTES) throw new Error("O arquivo JSON excede o limite de 2 MB.");
  return readFileSync(resolved, "utf8");
}

function readPackagedCatalog(extensionPath: string): string {
  const extensionRoot = realpathSync(extensionPath);
  const staged = join(extensionRoot, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json");
  const development = join(extensionRoot, "..", "..", "Schemas", "adapter-catalog.json");
  const candidate = existsSync(staged) ? staged : development;
  const trustedRoot = existsSync(staged) ? extensionRoot : realpathSync(join(extensionRoot, "..", ".."));
  const linkInfo = lstatSync(candidate);
  if (linkInfo.isSymbolicLink() || !linkInfo.isFile() || linkInfo.size > MAX_JSON_BYTES) {
    throw new Error("O Adapter Catalog está ausente, inválido ou excede 2 MB. Recompile e empacote a extensão.");
  }
  const resolved = realpathSync(candidate);
  if (!isWithin(trustedRoot, resolved)) throw new Error("O Adapter Catalog resolve para fora da raiz confiável.");
  return readFileSync(resolved, "utf8");
}

function globalNumber(config: vscode.WorkspaceConfiguration, key: string, fallback: number): number {
  const value = config.inspect<unknown>(key)?.globalValue;
  return typeof value === "number" && Number.isSafeInteger(value) ? value : fallback;
}

function createUserPolicy(config: vscode.WorkspaceConfiguration): ExecutionPolicy {
  const configured = config.inspect<unknown[]>("execution.allowedAdapterIds")?.globalValue;
  const allowedAdapterIds = Array.isArray(configured)
    ? [...new Set(configured.filter((item): item is string =>
        typeof item === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(item)
      ))].sort()
    : [];
  const policyLimits = {
    allowedAdapterIds,
    maxTimeoutMs: globalNumber(config, "execution.maxTimeoutMs", 600_000),
    maxStdoutBytes: globalNumber(config, "execution.maxStdoutBytes", 65_536),
    maxStderrBytes: globalNumber(config, "execution.maxStderrBytes", 65_536)
  };
  const revisionDigest = createHash("sha256").update(JSON.stringify(policyLimits)).digest("hex").slice(0, 20);
  return {
    protocolVersion: "1",
    revision: "local-user-" + revisionDigest,
    defaultEffect: "deny",
    allowedAdapterIds,
    allowedActions: ["tool-execution"],
    maxTimeoutMs: policyLimits.maxTimeoutMs,
    maxStdoutBytes: policyLimits.maxStdoutBytes,
    maxStderrBytes: policyLimits.maxStderrBytes,
    maxProcesses: 1,
    allowNetwork: false,
    allowSecrets: false,
    allowWorkspaceWrites: false,
    allowedEnvironmentKeys: [],
    requireApprovalFor: ["tool-execution"]
  };
}

function catalogMarkers(catalogJson: string): string[] {
  try {
    const catalog = JSON.parse(catalogJson) as {
      adapters?: Array<{ variants?: Array<{ when?: { fileExists?: unknown } }> }>;
    };
    const markers = new Set<string>();
    for (const adapter of catalog.adapters ?? []) {
      for (const variant of adapter.variants ?? []) {
        const marker = variant.when?.fileExists;
        if (typeof marker === "string" && marker.length > 0 && marker.length <= 1024 &&
            !marker.startsWith("/") && !marker.startsWith("\\") && !/^[A-Za-z]:/.test(marker) && !/[*?{}\[\]]/.test(marker) &&
            !marker.split(/[\\/]/).some(part => part === ".." || part === "." || part.length === 0)) {
          markers.add(marker.replace(/\\/g, "/"));
        }
      }
    }
    return [...markers].slice(0, 100);
  } catch {
    return [];
  }
}

async function findProjectMarkers(workspace: vscode.WorkspaceFolder, root: string, catalogJson: string): Promise<string[]> {
  const markers = catalogMarkers(catalogJson);
  const found = new Set<string>();
  for (const marker of markers) {
    const matches = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspace, "**/" + marker),
      EXCLUDES,
      1000
    );
    for (const uri of matches) {
      const relativePath = relative(root, resolve(uri.fsPath)).replace(/\\/g, "/");
      if (relativePath && relativePath !== ".." && !relativePath.startsWith("../") && !isAbsolute(relativePath)) {
        found.add(relativePath);
        if (found.size >= 10_000) return [...found];
      }
    }
  }
  return [...found];
}

function formatApprovalPrompt(summary: {
  requestId: string;
  workspaceSnapshotDigest: string;
  adapterId: string;
  adapterVersion: string;
  executableId: string;
  args: string[];
  workingDirectory: string;
  actions: string[];
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
}): string {
  return [
    "Aprovar esta etapa para uma autorização local de uso único?",
    "",
    "Workspace snapshot SHA-256: " + summary.workspaceSnapshotDigest.slice(0, 16) + "…",
    "Adapter: " + summary.adapterId + " (catálogo " + summary.adapterVersion + ")",
    "Executável confiável: " + summary.executableId,
    "Argumentos: " + JSON.stringify(summary.args),
    "Diretório de trabalho: " + summary.workingDirectory,
    "Ações: " + summary.actions.join(", "),
    "Timeout: " + summary.timeoutMs + " ms",
    "Limites stdout/stderr: " + summary.maxStdoutBytes + " / " + summary.maxStderrBytes + " bytes",
    "",
    "O grant expira em até 60 segundos e só pode ser consumido uma vez.",
    "Esta aprovação NÃO executa o comando. Rede, secrets e escrita no workspace permanecem bloqueados."
  ].join("\n");
}

export function registerExecutionApprovalCommand(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel
): void {
  const disposable = vscode.commands.registerCommand("universalCicd.previewExecutionRequests", async () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    if (!workspace || workspace.uri.scheme !== "file") {
      void vscode.window.showWarningMessage("Abra um workspace local para preparar solicitações de execução.");
      return;
    }

    const config = vscode.workspace.getConfiguration("universalCicd");
    const policy = createUserPolicy(config);
    if (policy.allowedAdapterIds.length === 0) {
      void vscode.window.showWarningMessage(
        "Nenhum adapter está permitido. Configure universalCicd.execution.allowedAdapterIds nas configurações de Usuário; a política padrão nega tudo."
      );
      return;
    }

    const selected = await vscode.window.showOpenDialog({
      defaultUri: workspace.uri,
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      openLabel: "Validar Workflow Graph"
    });
    if (!selected?.[0]) return;

    output.clear();
    output.appendLine("UNIVERSAL CI/CD — SOLICITAÇÕES DE EXECUÇÃO");
    output.appendLine("Modo: PREVIEW + APROVAÇÃO LOCAL; NENHUM COMANDO SERÁ EXECUTADO.");
    try {
      const auditStore = new ExecutionAuditStore(context.storageUri?.fsPath ?? context.globalStorageUri.fsPath);
      auditStore.initialize();
      const workspaceRoot = realpathSync(workspace.uri.fsPath);
      const graphJson = readWorkspaceJson(selected[0].fsPath, workspaceRoot);
      const catalogJson = readPackagedCatalog(context.extensionPath);
      const projectFilePaths = await findProjectMarkers(workspace, workspaceRoot, catalogJson);
      const result = buildTrustedExecutionRequests({
        graphJson,
        catalogJson,
        workspaceRootPath: workspaceRoot,
        projectFilePaths,
        policy,
        requestIdPrefix: randomUUID(),
        createdAt: new Date().toISOString()
      });
      if (!result.valid) {
        output.appendLine("Solicitações bloqueadas. Nenhum grant foi emitido.");
        for (const issue of result.issues) output.appendLine("[" + issue.code + "] " + issue.path + ": " + issue.message);
        output.show(true);
        void vscode.window.showErrorMessage("Universal CI/CD: o Workflow Graph não pode gerar solicitações seguras. Consulte a saída.");
        return;
      }

      output.appendLine("Solicitações validadas: " + result.requests.length);
      output.appendLine("Policy revision: " + policy.revision);
      for (const request of result.requests) {
        auditStore.append({
          type: "request-prepared",
          occurredAt: new Date().toISOString(),
          requestDigest: digestExecutionRequest(request),
          workspaceIdentityDigest: request.workspace.identityDigest,
          workspaceSnapshotDigest: request.workspace.snapshotDigest,
          sourceDigest: request.source.documentDigest,
          catalogDigest: request.adapter.catalogDigest,
          policyRevision: request.policyRevision,
          adapterId: request.adapter.id
        });
      }
      let issued = 0;
      for (const request of result.requests) {
        const approval = await issueExecutionApprovalGrant(request, {
          ttlMs: 60_000,
          confirm: async summary => {
            const choice = await vscode.window.showWarningMessage(
              formatApprovalPrompt(summary),
              { modal: true },
              "Aprovar uma vez"
            );
            return choice === "Aprovar uma vez";
          }
        });
        if (!approval.approved || !approval.grant) {
          auditStore.append({
            type: "approval-denied",
            occurredAt: new Date().toISOString(),
            requestDigest: approval.requestDigest,
            workspaceIdentityDigest: request.workspace.identityDigest,
            workspaceSnapshotDigest: request.workspace.snapshotDigest,
            sourceDigest: request.source.documentDigest,
            catalogDigest: request.adapter.catalogDigest,
            policyRevision: request.policyRevision,
            adapterId: request.adapter.id,
            outcome: "declined-or-cancelled"
          });
          output.appendLine("Aprovação recusada/cancelada. Nenhuma etapa posterior recebeu grant.");
          break;
        }
        auditStore.append({
          type: "approval-granted",
          occurredAt: new Date().toISOString(),
          requestDigest: approval.requestDigest,
          workspaceIdentityDigest: request.workspace.identityDigest,
          workspaceSnapshotDigest: request.workspace.snapshotDigest,
          sourceDigest: request.source.documentDigest,
          catalogDigest: request.adapter.catalogDigest,
          policyRevision: request.policyRevision,
          adapterId: request.adapter.id,
          grantId: approval.grant.grantId,
          outcome: "approved"
        });
        storeLocalExecutionGrant(approval.grant);
        issued += 1;
        output.appendLine("Grant local de uso único emitido para " + request.source.jobId + "/" + request.source.stepId +
          "; expira em " + approval.grant.expiresAt + ".");
      }
      output.appendLine("");
      output.appendLine("Grants emitidos: " + issued + "/" + result.requests.length);
      output.appendLine("Execução realizada: NÃO. Nenhum processo ou runner foi iniciado.");
      output.show(true);
      void vscode.window.showInformationMessage(
        "Universal CI/CD: " + issued + " grant(s) local(is) preparados. Nenhum comando foi executado."
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine("Solicitações bloqueadas: " + message);
      output.appendLine("Execução realizada: NÃO.");
      output.show(true);
      void vscode.window.showErrorMessage("Universal CI/CD: não foi possível preparar a aprovação local.");
    }
  });
  context.subscriptions.push(disposable);
}

export function clearExecutionApprovalGrants(): void {
  clearLocalExecutionGrants();
}
