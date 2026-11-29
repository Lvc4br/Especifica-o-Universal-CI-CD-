
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { createProjectPassportSnapshot, validateProjectPassport } from "@universal-cicd/contracts";
import type { ProjectPassportSnapshot } from "@universal-cicd/contracts";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { open, realpath } from "node:fs/promises";
import { analyzeWorkspaceEntries, WorkspaceEntry } from "./workspaceAnalysis";
import { createNativeWorkspacePlan } from "./nativePlan";
import type { NativeWorkspacePlan } from "./nativePlan";

const INCLUDE = "**/{package.json,pyproject.toml,requirements.txt,Pipfile,setup.py,go.mod,Cargo.toml,pom.xml,build.gradle,build.gradle.kts,*.sln,*.csproj,*.fsproj,*.vbproj,global.json,composer.json,Dockerfile,compose.yaml,compose.yml,.gitlab-ci.yml,azure-pipelines.yml,Jenkinsfile,pnpm-lock.yaml,yarn.lock,package-lock.json,bun.lock,bun.lockb}";
const EXCLUDE = "**/{node_modules,.git,.hg,.svn,dist,build,out,.next,.venv,venv,vendor,coverage}/**";
const PASSPORT_STORAGE_KEY = "universalCicd.projectPassport.v1";

async function readWorkspaceManifest(
  uri: vscode.Uri,
  workspace: vscode.WorkspaceFolder
): Promise<string | undefined> {
  if (uri.scheme !== "file" || workspace.uri.scheme !== "file") {
    return undefined;
  }

  let rootRealPath: string;
  let fileRealPath: string;

  try {
    [rootRealPath, fileRealPath] = await Promise.all([
      realpath(workspace.uri.fsPath),
      realpath(uri.fsPath)
    ]);
  } catch {
    return undefined;
  }

  const physicalRelativePath = relative(rootRealPath, fileRealPath);

  if (
    physicalRelativePath === ".." ||
    physicalRelativePath.startsWith(".." + sep) ||
    isAbsolute(physicalRelativePath)
  ) {
    return undefined;
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined;

  try {
    handle = await open(fileRealPath, "r");

    const stat = await handle.stat();

    if (!stat.isFile() || stat.size > 256_000) {
      return undefined;
    }

    const buffer = Buffer.alloc(256_001);
    const { bytesRead } = await handle.read(
      buffer,
      0,
      buffer.length,
      0
    );

    if (bytesRead > 256_000) {
      return undefined;
    }

    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function registerNativePlanningCommand(
  context: vscode.ExtensionContext,
  onPlan?: (plan: NativeWorkspacePlan) => void
): void {
  const output = vscode.window.createOutputChannel(
    "Universal CI/CD — Plano nativo"
  );

  const disposable = vscode.commands.registerCommand(
    "universalCicd.createNativePlan",
    async () => {
      const workspace = vscode.workspace.workspaceFolders?.[0];

      if (!workspace) {
        void vscode.window.showWarningMessage(
          "Abra uma pasta de projeto para preparar um plano."
        );
        return;
      }

      output.clear();
      output.appendLine("Universal CI/CD — Planejamento nativo");
      output.appendLine(
        "Análise somente leitura. Nenhum comando, script, build ou instalação será executado."
      );
      // Keep the user in the guided overview; detailed logs remain available
      // through the explicit "Universal CI/CD: Abrir saída" command.

      try {
        const [projectFiles, workflowFiles, circleCiFiles] =
          await Promise.all([
            vscode.workspace.findFiles(INCLUDE, EXCLUDE, 2000),
            vscode.workspace.findFiles(
              "**/.github/workflows/*.{yml,yaml}",
              EXCLUDE,
              200
            ),
            vscode.workspace.findFiles(
              "**/.circleci/config.{yml,yaml}",
              EXCLUDE,
              50
            )
          ]);

        const root = resolve(workspace.uri.fsPath);

        const unique = new Map(
          [...projectFiles, ...workflowFiles, ...circleCiFiles].map(
            uri => [uri.toString(), uri]
          )
        );

        const entries: WorkspaceEntry[] = [];

        for (const uri of unique.values()) {
          const relativePath = relative(
            root,
            resolve(uri.fsPath)
          ).replace(/\\/g, "/");

          if (
            relativePath === ".." ||
            relativePath.startsWith("../") ||
            isAbsolute(relativePath)
          ) {
            continue;
          }

          const entry: WorkspaceEntry = { relativePath };

          if (
            relativePath.split("/").pop()?.toLowerCase() ===
            "package.json"
          ) {
            entry.content = await readWorkspaceManifest(uri, workspace);
          }

          entries.push(entry);
        }

        const analysis = analyzeWorkspaceEntries(entries);
        const plan = createNativeWorkspacePlan(analysis);

        const storedPassport = context.workspaceState.get<unknown>(PASSPORT_STORAGE_KEY);
        const previousPassport = validateProjectPassport(storedPassport).valid
          ? storedPassport as ProjectPassportSnapshot
          : undefined;
        const canonicalRoot = await realpath(root).catch(() => root);
        const workspaceFingerprint = createHash("sha256").update(canonicalRoot).digest("hex");
        const passport = createProjectPassportSnapshot({
          projectName: workspace.name,
          workspaceFingerprint,
          evidence: analysis,
          plan,
          previous: previousPassport,
          now: new Date().toISOString()
        });
        let passportSaved = false;
        try {
          await context.workspaceState.update(PASSPORT_STORAGE_KEY, passport);
          passportSaved = true;
        } catch {
          output.appendLine("Aviso: não foi possível persistir o Project Passport no armazenamento local do VS Code.");
        }

        // Atualiza o estado do dashboard sem exigir que ele seja reaberto.
        onPlan?.(plan);

        output.appendLine("");
        output.appendLine("Resumo");
        output.appendLine(
          "- Arquivos de evidência: " + analysis.filesInspected
        );
        output.appendLine(
          "- Tecnologias: " +
            (analysis.technologies.map(item => item.label).join(", ") ||
              "nenhuma reconhecida")
        );
        output.appendLine(
          "- CI existente: " +
            (plan.existingCi.join(", ") || "não reconhecida")
        );
        output.appendLine("- Etapas sugeridas: " + plan.steps.length);
        output.appendLine(
          "- Project Passport: " + (passportSaved ? "atualizado localmente (revisão " + passport.revision + ")" : "não salvo")
        );
        output.appendLine("");

        for (const step of plan.steps) {
          output.appendLine(
            "[" + step.category.toUpperCase() + "] " + step.title
          );
          output.appendLine(
            "  Estado: revisão necessária; execução desabilitada"
          );
          output.appendLine("  Motivo: " + step.rationale);

          if (step.evidence.length) {
            output.appendLine(
              "  Evidências: " + step.evidence.join(", ")
            );
          }

          if (step.requiredTools.length) {
            output.appendLine(
              "  Ferramentas necessárias: " +
                step.requiredTools.join(", ")
            );
          }
        }

        output.appendLine("");
        output.appendLine("Avisos e limites");

        for (const warning of plan.warnings) {
          output.appendLine("- " + warning);
        }

        void vscode.window.showInformationMessage(
          "Universal CI/CD: plano preparado; Project Passport " + (passportSaved ? "atualizado localmente." : "não pôde ser salvo.")
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);

        output.appendLine("Falha ao preparar plano: " + message);

        void vscode.window.showErrorMessage(
          "Universal CI/CD: não foi possível preparar o plano nativo."
        );
      }
    }
  );

  context.subscriptions.push(output, disposable);
}
