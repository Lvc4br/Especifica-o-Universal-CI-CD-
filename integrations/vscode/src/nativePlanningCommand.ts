import * as vscode from "vscode";
import { isAbsolute, relative, resolve } from "node:path";
import { analyzeWorkspaceEntries, WorkspaceEntry } from "./workspaceAnalysis";
import { createNativeWorkspacePlan } from "./nativePlan";
import type { NativeWorkspacePlan } from "./nativePlan";

const INCLUDE = "**/{package.json,pyproject.toml,requirements.txt,Pipfile,setup.py,go.mod,Cargo.toml,pom.xml,build.gradle,build.gradle.kts,*.sln,*.csproj,*.fsproj,*.vbproj,global.json,composer.json,Dockerfile,compose.yaml,compose.yml,.gitlab-ci.yml,azure-pipelines.yml,Jenkinsfile,pnpm-lock.yaml,yarn.lock,package-lock.json,bun.lock,bun.lockb}";
const EXCLUDE = "**/{node_modules,.git,.hg,.svn,dist,build,out,.next,.venv,venv,vendor,coverage}/**";

export function registerNativePlanningCommand(
  context: vscode.ExtensionContext,
  onPlan?: (plan: NativeWorkspacePlan) => void
): void {
  const output = vscode.window.createOutputChannel("Universal CI/CD — Plano nativo");
  const disposable = vscode.commands.registerCommand("universalCicd.createNativePlan", async () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    if (!workspace) {
      void vscode.window.showWarningMessage("Abra uma pasta de projeto para preparar um plano.");
      return;
    }

    output.clear();
    output.appendLine("Universal CI/CD — Planejamento nativo");
    output.appendLine("Análise somente leitura. Nenhum comando, script, build ou instalação será executado.");
    output.show(true);

    try {
      const [projectFiles, workflowFiles, circleCiFiles] = await Promise.all([
        vscode.workspace.findFiles(INCLUDE, EXCLUDE, 2000),
        vscode.workspace.findFiles("**/.github/workflows/*.{yml,yaml}", EXCLUDE, 200),
        vscode.workspace.findFiles("**/.circleci/config.{yml,yaml}", EXCLUDE, 50)
      ]);
      const root = resolve(workspace.uri.fsPath);
      const unique = new Map([...projectFiles, ...workflowFiles, ...circleCiFiles].map(uri => [uri.toString(), uri]));
      const entries: WorkspaceEntry[] = [];
      for (const uri of unique.values()) {
        const relativePath = relative(root, resolve(uri.fsPath)).replace(/\\/g, "/");
        if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) continue;
        const entry: WorkspaceEntry = { relativePath };
        if (relativePath.split("/").pop()?.toLowerCase() === "package.json") {
          try {
            const stat = await vscode.workspace.fs.stat(uri);
            if (stat.size <= 256_000) {
              entry.content = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
            }
          } catch {
            // A read-only scan tolerates files disappearing or becoming unreadable.
          }
        }
        entries.push(entry);
      }

      const analysis = analyzeWorkspaceEntries(entries);
      const plan = createNativeWorkspacePlan(analysis);
      onPlan?.(plan);
      output.appendLine("");
      output.appendLine("Resumo");
      output.appendLine("- Arquivos de evidência: " + analysis.filesInspected);
      output.appendLine("- Tecnologias: " + (analysis.technologies.map(item => item.label).join(", ") || "nenhuma reconhecida"));
      output.appendLine("- CI existente: " + (plan.existingCi.join(", ") || "não reconhecida"));
      output.appendLine("- Etapas sugeridas: " + plan.steps.length);
      output.appendLine("");
      for (const step of plan.steps) {
        output.appendLine("[" + step.category.toUpperCase() + "] " + step.title);
        output.appendLine("  Estado: revisão necessária; execução desabilitada");
        output.appendLine("  Motivo: " + step.rationale);
        if (step.evidence.length) output.appendLine("  Evidências: " + step.evidence.join(", "));
        if (step.requiredTools.length) output.appendLine("  Ferramentas necessárias: " + step.requiredTools.join(", "));
      }
      output.appendLine("");
      output.appendLine("Avisos e limites");
      for (const warning of plan.warnings) output.appendLine("- " + warning);
      void vscode.window.showInformationMessage("Universal CI/CD: plano nativo preparado para revisão.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine("Falha ao preparar plano: " + message);
      void vscode.window.showErrorMessage("Universal CI/CD: não foi possível preparar o plano nativo.");
    }
  });
  context.subscriptions.push(output, disposable);
}
