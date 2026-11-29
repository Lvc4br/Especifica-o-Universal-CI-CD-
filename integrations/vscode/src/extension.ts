import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { EngineCommand, runEngineCommand } from "./engineClient";
import { DashboardProvider } from "./dashboard";
import { DashboardWebviewViewProvider, openDashboardPanel } from "./webviewDashboard";
import { normalizePlanSnapshot } from "./planSnapshot";
import { analyzePipelineIntelligence, generateWorkflowGraphPlan, validateWorkflowGraph, validateProjectPassport, validateUpsAdapterPipeline, UPS_ADAPTER_CATALOG } from "@universal-cicd/contracts";
import type { ProjectPassportSnapshot, UpsAdapterPipeline } from "@universal-cicd/contracts";
import { formatWorkflowGraphAnalysis } from "./workflowGraphInspector";
import { formatUpsAdapterPipelineInspection } from "./upsAdapterInspector";
import { createStaticSiteWorkflow, normalizeStaticSiteDirectory } from "./staticSiteWorkflow";
import { createVercelStaticWorkflow } from "./vercelWorkflow";
import { createNetlifyWorkflow } from "./netlifyWorkflow";
import { openWorkflowGraphPanel } from "./workflowGraph";
import { analyzeWorkspaceEntries, WorkspaceEntry } from "./workspaceAnalysis";
import { registerNativePlanningCommand } from "./nativePlanningCommand";
import type { NativeWorkspacePlan } from "./nativePlan";

const output = vscode.window.createOutputChannel("Universal CI/CD");
const MAX_DISPLAY_CHARS = 1_000_000;
let dashboard: DashboardProvider | undefined;
let dashboardPanel: vscode.WebviewPanel | undefined;
let dashboardView: DashboardWebviewViewProvider | undefined;
let latestNativePlan: NativeWorkspacePlan | undefined;

interface EngineLocation {
  scriptPath: string;
}


function showProjectPassport(context: vscode.ExtensionContext): void {
  const stored = context.workspaceState.get<unknown>("universalCicd.projectPassport.v1");
  const validation = validateProjectPassport(stored);
  if (!validation.valid) {
    void vscode.window.showWarningMessage("Universal CI/CD: ainda não existe um Project Passport válido para este workspace.");
    return;
  }

  const passport = stored as ProjectPassportSnapshot;
  output.clear();
  output.appendLine("Universal CI/CD — Project Passport (local)");
  output.appendLine("==========================================");
  output.appendLine("Projeto: " + passport.projectName);
  output.appendLine("ID local: " + passport.passportId);
  output.appendLine("Revisão: " + passport.revision);
  output.appendLine("Criado em: " + passport.createdAt);
  output.appendLine("Atualizado em: " + passport.updatedAt);
  output.appendLine("Tecnologias: " + (passport.technologies.map(item => item.label).join(", ") || "nenhuma reconhecida"));
  output.appendLine("CI existente: " + (passport.ciSystems.join(", ") || "não reconhecida"));
  output.appendLine("Gerenciador de pacotes: " + (passport.packageManager ?? "não identificado"));
  output.appendLine("Scripts declarados: " + (passport.scriptNames.join(", ") || "nenhum"));
  output.appendLine("Etapas no plano atual: " + (passport.currentPlan?.steps.length ?? 0));
  output.appendLine("Eventos mantidos: " + passport.events.length);
  output.appendLine("");
  output.appendLine("Privacidade: armazenado apenas no workspaceState local do VS Code.");
  output.appendLine("O passaporte não contém caminhos absolutos, conteúdo-fonte, comandos de scripts, segredos ou sincronização em nuvem.");
  output.show(true);
}

function readLatestPlan(workspacePath: string | undefined) {
  if (!workspacePath) return undefined;
  try {
    const workspaceRoot = realpathSync(workspacePath);
    const candidate = join(workspaceRoot, ".cicd", "plans", "latest-plan.json");
    const resolved = realpathSync(candidate);
    const relativePath = relative(workspaceRoot, resolved);
    if (relativePath.startsWith("..") || isAbsolute(relativePath)) return undefined;
    const info = lstatSync(candidate);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) return undefined;
    return normalizePlanSnapshot(JSON.parse(readFileSync(resolved, "utf8")) as unknown);
  } catch {
    return undefined;
  }
}

function resolveEngine(): EngineLocation | undefined {
  const configured = vscode.workspace
    .getConfiguration("universalCicd")
    .get<string>("enginePath", "")
    .trim();

  if (configured) {
    const scriptPath = join(resolve(configured), "cicd.ps1");
    return existsSync(scriptPath) ? { scriptPath } : undefined;
  }

  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const scriptPath = join(folder.uri.fsPath, "cicd.ps1");
    if (existsSync(scriptPath)) return { scriptPath };
  }

  return undefined;
}

async function diagnoseEngine(): Promise<void> {
  const config = vscode.workspace.getConfiguration("universalCicd");
  const configuredPath = config.get<string>("enginePath", "").trim();
  const executable = config.get<string>("powershellExecutable", "pwsh").trim() || "pwsh";
  const folders = vscode.workspace.workspaceFolders ?? [];
  const candidates = folders.map(folder => join(folder.uri.fsPath, "cicd.ps1"));
  const configuredScript = configuredPath ? join(resolve(configuredPath), "cicd.ps1") : "";
  const validConfigured = Boolean(configuredScript && existsSync(configuredScript));
  const workspaceScript = candidates.find(path => existsSync(path));
  const engine = resolveEngine();
  const details = [
    "Universal CI/CD — Diagnóstico do motor",
    "=====================================",
    `PowerShell configurado: ${executable}`,
    `Pasta configurada: ${configuredPath || "(não configurada)"}`,
    `Arquivo configurado: ${configuredScript || "(nenhum)"}`,
    `Arquivo configurado encontrado: ${validConfigured ? "SIM" : "NÃO"}`,
    `Workspace aberto: ${folders.length ? "SIM" : "NÃO"}`,
    `Motor encontrado na raiz de workspace: ${workspaceScript || "NÃO"}`,
    `Motor selecionado: ${engine?.scriptPath || "NÃO LOCALIZADO"}`
  ];

  if (!engine) {
    output.clear();
    output.appendLine(details.join("\n"));
    output.show(true);
    const choice = await vscode.window.showWarningMessage(
      configuredPath && !validConfigured
        ? "O caminho configurado não contém cicd.ps1. Configure novamente a localização do motor."
        : "O motor Universal CI/CD não foi localizado. Selecione a pasta que contém cicd.ps1.",
      "Configurar motor", "Abrir configurações"
    );
    if (choice === "Configurar motor") await vscode.commands.executeCommand("universalCicd.configureEngine");
    if (choice === "Abrir configurações") await vscode.commands.executeCommand("workbench.action.openSettings", "universalCicd");
    dashboard?.refresh();
    return;
  }

  const healthy = await execute("version");
  output.appendLine("");
  output.appendLine(details.join("\n"));
  output.appendLine(healthy
    ? "Resultado: o motor foi localizado e o comando de versão concluiu com sucesso."
    : "Resultado: o comando de versão falhou. Verifique PowerShell, permissões e saída acima.");
  if (healthy) void vscode.window.showInformationMessage("Universal CI/CD: motor localizado e comando de versão concluído.");
}

async function analyzeWorkspace(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto para analisar as tecnologias.");
    return;
  }

  const root = workspace.uri.fsPath;
  const include = "**/{package.json,pyproject.toml,requirements.txt,Pipfile,setup.py,go.mod,Cargo.toml,pom.xml,build.gradle,build.gradle.kts,*.sln,*.csproj,*.fsproj,*.vbproj,global.json,composer.json,Dockerfile,compose.yaml,compose.yml,.gitlab-ci.yml,azure-pipelines.yml,Jenkinsfile,pnpm-lock.yaml,yarn.lock,package-lock.json,bun.lock,bun.lockb}";
  const excludes = "**/{node_modules,.git,.hg,.svn,dist,build,out,.next,.venv,venv,vendor,coverage}/**";

  output.clear();
  output.appendLine("Universal CI/CD — Análise nativa do workspace");
  output.appendLine(`Workspace: ${workspace.name}`);
  output.appendLine("Modo: somente leitura; nenhum comando, script ou instalação será executado.");
  output.appendLine("Limites: até 2.000 arquivos de evidência; diretórios de dependências, VCS e build são ignorados.");
  output.show(true);

  try {
    const [projectFiles, workflowFiles, circleCiFiles] = await Promise.all([
      vscode.workspace.findFiles(include, excludes, 2000),
      vscode.workspace.findFiles("**/.github/workflows/*.{yml,yaml}", excludes, 200),
      vscode.workspace.findFiles("**/.circleci/config.{yml,yaml}", excludes, 50)
    ]);
    const uris = [...new Map([...projectFiles, ...workflowFiles, ...circleCiFiles].map(uri => [uri.toString(), uri])).values()];
    const entries: WorkspaceEntry[] = [];
    const workspaceRoot = resolve(root);
    for (const uri of uris) {
      const relativePath = relative(workspaceRoot, resolve(uri.fsPath)).replace(/\\/g, "/");
      if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) continue;
      const entry: WorkspaceEntry = { relativePath };
      if (relativePath.split("/").pop()?.toLowerCase() === "package.json") {
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.size <= 256_000) {
            entry.content = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
          }
        } catch {
          // A file can disappear or become unreadable during a read-only scan.
        }
      }
      entries.push(entry);
    }

    const analysis = analyzeWorkspaceEntries(entries);
    output.appendLine("");
    output.appendLine(`Arquivos de evidência encontrados: ${analysis.filesInspected}`);
    output.appendLine("");
    if (analysis.technologies.length === 0) {
      output.appendLine("Nenhuma tecnologia reconhecida foi detectada.");
    } else {
      output.appendLine("Tecnologias detectadas:");
      for (const technology of analysis.technologies) {
        output.appendLine(`• ${technology.label} — confiança ${technology.confidence}`);
        for (const evidence of technology.evidence) output.appendLine(`  Evidência: ${evidence}`);
        output.appendLine("  Capacidades disponíveis: inspeção e planejamento declarativo.");
        output.appendLine("  Execução: ainda não habilitada por esta análise.");
        for (const note of technology.notes) output.appendLine(`  Observação: ${note}`);
      }
    }

    output.appendLine("");
    output.appendLine("Sistemas de CI existentes:");
    output.appendLine(analysis.ciSystems.length ? analysis.ciSystems.map(item => `• ${item}`).join("\n") : "Nenhum sistema reconhecido.");
    if (analysis.packageManager) output.appendLine(`Gerenciador de pacotes: ${analysis.packageManager}`);
    if (analysis.scripts.length) {
      output.appendLine("");
      output.appendLine("Scripts declarados (não executados):");
      for (const script of analysis.scripts) output.appendLine(`• ${script.name}: ${script.command}`);
    }
    if (analysis.warnings.length) {
      output.appendLine("");
      output.appendLine("Avisos:");
      for (const warning of analysis.warnings) output.appendLine(`• ${warning}`);
    }
    output.appendLine("");
    output.appendLine("Nenhum arquivo foi criado ou alterado. A execução de build, testes ou deploy continua exigindo uma etapa separada e aprovação explícita.");
    void vscode.window.showInformationMessage("Universal CI/CD: análise nativa e somente leitura concluída.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Falha na análise: ${message}`);
    void vscode.window.showErrorMessage("Universal CI/CD: não foi possível concluir a análise do workspace.");
  }
}

async function createStaticSiteWorkflowFile(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto para configurar CI/CD de site estático.");
    return;
  }

  const branch = await vscode.window.showInputBox({
    title: "Branch de publicação do GitHub Pages",
    prompt: "A validação roda em pull requests e pushes; o deploy ocorre somente nesta branch.",
    value: "main",
    validateInput: value => /^[A-Za-z0-9._/-]{1,100}$/.test(value) && !value.includes("..") ? undefined : "Informe um nome de branch válido."
  });
  if (!branch) return;

  const publishDirectory = await vscode.window.showInputBox({
    title: "Pasta que contém o site pronto",
    prompt: "Informe um caminho relativo ao projeto. Exemplos: . (raiz), site, public, dist ou build.",
    value: ".",
    validateInput: value => {
      const normalized = normalizeStaticSiteDirectory(value);
      return normalized ? undefined : "Use apenas pastas relativas, sem .., barras invertidas ou caracteres especiais.";
    }
  });
  if (publishDirectory === undefined) return;
  const safeDirectory = normalizeStaticSiteDirectory(publishDirectory);
  if (!safeDirectory) return;

  const siteDirectory = safeDirectory === "." ? workspace.uri : vscode.Uri.joinPath(workspace.uri, ...safeDirectory.split("/"));
  const indexPath = vscode.Uri.joinPath(siteDirectory, "index.html");
  try {
    const rootRealPath = realpathSync(workspace.uri.fsPath);
    const directoryRealPath = realpathSync(siteDirectory.fsPath);
    const indexRealPath = realpathSync(indexPath.fsPath);
    const relativeDirectory = relative(rootRealPath, directoryRealPath);
    const relativeIndex = relative(rootRealPath, indexRealPath);
    if (relativeDirectory.startsWith("..") || isAbsolute(relativeDirectory) || relativeIndex.startsWith("..") || isAbsolute(relativeIndex)) {
      void vscode.window.showErrorMessage("A pasta e o index.html precisam permanecer dentro do workspace.");
      return;
    }
    const directoryStat = await vscode.workspace.fs.stat(siteDirectory);
    const indexStat = await vscode.workspace.fs.stat(indexPath);
    if (directoryStat.type !== vscode.FileType.Directory || indexStat.type !== vscode.FileType.File || indexStat.size > 1_000_000) {
      void vscode.window.showWarningMessage("A pasta escolhida precisa conter um index.html regular de até 1 MB.");
      return;
    }
  } catch {
    void vscode.window.showWarningMessage("Não encontrei index.html na pasta escolhida. Confira o caminho relativo e tente novamente.");
    return;
  }

  const workflowUri = vscode.Uri.joinPath(workspace.uri, ".github", "workflows", "universal-cicd-static-site.yml");
  try {
    await vscode.workspace.fs.stat(workflowUri);
    void vscode.window.showWarningMessage("O workflow de destino já existe. Nenhum arquivo foi sobrescrito.");
    return;
  } catch {
    // A missing destination is the expected safe path.
  }

  const approved = await vscode.window.showWarningMessage(
    "Criar workflow GitHub Actions? Ele instalará html-validate e Prettier durante a CI e publicará a pasta '" + safeDirectory + "' no GitHub Pages após validação. A geração não executa nem publica nada.",
    { modal: true },
    "Criar workflow"
  );
  if (approved !== "Criar workflow") return;

  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(workspace.uri, ".github", "workflows"));
  try {
    writeFileSync(workflowUri.fsPath, createStaticSiteWorkflow(branch, safeDirectory), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível criar o workflow.";
    void vscode.window.showErrorMessage("CI/CD de site estático: " + message);
    return;
  }

  const document = await vscode.workspace.openTextDocument(workflowUri);
  await vscode.window.showTextDocument(document);
  output.clear();
  output.appendLine("Workflow CI/CD para HTML/CSS criado.");
  output.appendLine("Arquivo: " + workflowUri.fsPath);
  output.appendLine("CI: valida HTML com html-validate e verifica HTML/CSS com Prettier.");
  output.appendLine("CD: publica a pasta '" + safeDirectory + "' no GitHub Pages após validação na branch " + branch + ".");
  output.appendLine("Nenhuma execução, instalação local, alteração de Pages ou publicação ocorreu durante a geração.");
  output.appendLine("Antes do primeiro deploy, habilite GitHub Pages com origem GitHub Actions nas configurações do repositório.");
  output.show(true);
  void vscode.window.showInformationMessage("Workflow criado. Revise o YAML e configure GitHub Pages como origem GitHub Actions.");
}

async function createVercelStaticWorkflowFile(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto para configurar deploy na Vercel.");
    return;
  }

  const branch = await vscode.window.showInputBox({
    title: "Branch de produção da Vercel",
    prompt: "O workflow valida pull requests e deploya somente pushes nesta branch.",
    value: "main",
    validateInput: value => /^[A-Za-z0-9._/-]{1,100}$/.test(value) && !value.includes("..") ? undefined : "Informe um nome de branch válido."
  });
  if (!branch) return;

  const publishDirectory = await vscode.window.showInputBox({
    title: "Diretório do projeto Vercel",
    prompt: "Caminho relativo ao workspace. Exemplos: . (raiz), site, public ou dist.",
    value: ".",
    validateInput: value => normalizeStaticSiteDirectory(value) ? undefined : "Use um caminho relativo seguro, sem .. ou barras invertidas."
  });
  if (publishDirectory === undefined) return;
  const safeDirectory = normalizeStaticSiteDirectory(publishDirectory);
  if (!safeDirectory) return;

  const projectDirectory = safeDirectory === "." ? workspace.uri : vscode.Uri.joinPath(workspace.uri, ...safeDirectory.split("/"));
  try {
    const rootRealPath = realpathSync(workspace.uri.fsPath);
    const projectRealPath = realpathSync(projectDirectory.fsPath);
    const relativeProject = relative(rootRealPath, projectRealPath);
    if (relativeProject.startsWith("..") || isAbsolute(relativeProject)) {
      void vscode.window.showErrorMessage("O diretório Vercel precisa permanecer dentro do workspace.");
      return;
    }
    const stat = await vscode.workspace.fs.stat(projectDirectory);
    if (stat.type !== vscode.FileType.Directory) throw new Error("O caminho selecionado não é uma pasta.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Diretório não encontrado.";
    void vscode.window.showWarningMessage("Deploy Vercel: " + message);
    return;
  }

  const workflowUri = vscode.Uri.joinPath(workspace.uri, ".github", "workflows", "universal-cicd-vercel.yml");
  try {
    await vscode.workspace.fs.stat(workflowUri);
    void vscode.window.showWarningMessage("O workflow Vercel já existe. Nenhum arquivo foi sobrescrito.");
    return;
  } catch {
    // Expected when creating a new workflow.
  }

  const approved = await vscode.window.showWarningMessage(
    "Criar workflow Vercel? Após configurar VERCEL_TOKEN, VERCEL_ORG_ID e VERCEL_PROJECT_ID nos GitHub Secrets, pushes em '" + branch + "' poderão publicar o projeto. A geração não publica nada.",
    { modal: true },
    "Criar workflow"
  );
  if (approved !== "Criar workflow") return;

  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(workspace.uri, ".github", "workflows"));
  try {
    writeFileSync(workflowUri.fsPath, createVercelStaticWorkflow(branch, safeDirectory), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível criar o workflow.";
    void vscode.window.showErrorMessage("Deploy Vercel: " + message);
    return;
  }

  const document = await vscode.workspace.openTextDocument(workflowUri);
  await vscode.window.showTextDocument(document);
  output.clear();
  output.appendLine("Workflow de deploy Vercel criado.");
  output.appendLine("Diretório do projeto: " + safeDirectory);
  output.appendLine("Branch de produção: " + branch);
  output.appendLine("Secrets obrigatórios: VERCEL_TOKEN, VERCEL_ORG_ID e VERCEL_PROJECT_ID.");
  output.appendLine("Configure os três secrets em Settings > Secrets and variables > Actions no GitHub.");
  output.appendLine("A extensão não lê, solicita ou grava credenciais. Nenhum deploy ocorreu durante a geração.");
  output.show(true);
  void vscode.window.showInformationMessage("Workflow Vercel criado. Configure os três GitHub Secrets antes de habilitar o deploy.");
}

async function createNetlifyWorkflowFile(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto para configurar deploy na Netlify.");
    return;
  }

  const branch = await vscode.window.showInputBox({
    title: "Branch de produção da Netlify",
    prompt: "Pull requests validam a configuração; somente pushes nesta branch fazem deploy.",
    value: "main",
    validateInput: value => /^[A-Za-z0-9._/-]{1,100}$/.test(value) && !value.includes("..") ? undefined : "Informe um nome de branch válido."
  });
  if (!branch) return;

  const publishDirectory = await vscode.window.showInputBox({
    title: "Diretório publicado pela Netlify",
    prompt: "Caminho relativo ao workspace. Exemplos: ., dist, build ou public.",
    value: "dist",
    validateInput: value => normalizeStaticSiteDirectory(value) ? undefined : "Use um caminho relativo seguro, sem .. ou barras invertidas."
  });
  if (publishDirectory === undefined) return;
  const safeDirectory = normalizeStaticSiteDirectory(publishDirectory);
  if (!safeDirectory) return;

  const projectDirectory = safeDirectory === "." ? workspace.uri : vscode.Uri.joinPath(workspace.uri, ...safeDirectory.split("/"));
  try {
    const rootRealPath = realpathSync(workspace.uri.fsPath);
    const projectRealPath = realpathSync(projectDirectory.fsPath);
    const relativeProject = relative(rootRealPath, projectRealPath);
    if (relativeProject.startsWith("..") || isAbsolute(relativeProject)) {
      void vscode.window.showErrorMessage("O diretório publicado precisa permanecer dentro do workspace.");
      return;
    }
    const stat = await vscode.workspace.fs.stat(projectDirectory);
    if (stat.type !== vscode.FileType.Directory) throw new Error("O caminho selecionado não é uma pasta.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Diretório não encontrado.";
    void vscode.window.showWarningMessage("Deploy Netlify: " + message);
    return;
  }

  const workflowUri = vscode.Uri.joinPath(workspace.uri, ".github", "workflows", "universal-cicd-netlify.yml");
  try {
    await vscode.workspace.fs.stat(workflowUri);
    void vscode.window.showWarningMessage("O workflow Netlify já existe. Nenhum arquivo foi sobrescrito.");
    return;
  } catch {
    // Expected when creating a new workflow.
  }

  const approved = await vscode.window.showWarningMessage(
    "Criar workflow Netlify? Após configurar NETLIFY_AUTH_TOKEN e NETLIFY_SITE_ID nos GitHub Secrets, pushes em '" + branch + "' poderão publicar o site. A geração não publica nada.",
    { modal: true },
    "Criar workflow"
  );
  if (approved !== "Criar workflow") return;

  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(workspace.uri, ".github", "workflows"));
  try {
    writeFileSync(workflowUri.fsPath, createNetlifyWorkflow(branch, safeDirectory), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível criar o workflow.";
    void vscode.window.showErrorMessage("Deploy Netlify: " + message);
    return;
  }

  const document = await vscode.workspace.openTextDocument(workflowUri);
  await vscode.window.showTextDocument(document);
  output.clear();
  output.appendLine("Workflow de deploy Netlify criado.");
  output.appendLine("Diretório publicado: " + safeDirectory);
  output.appendLine("Branch de produção: " + branch);
  output.appendLine("Secrets obrigatórios: NETLIFY_AUTH_TOKEN e NETLIFY_SITE_ID.");
  output.appendLine("Configure os secrets em Settings > Secrets and variables > Actions no GitHub.");
  output.appendLine("A extensão não lê, solicita ou grava credenciais. Nenhum deploy ocorreu durante a geração.");
  output.show(true);
  void vscode.window.showInformationMessage("Workflow Netlify criado. Configure os dois GitHub Secrets antes de habilitar o deploy.");
}

async function createPipelineFromWorkspace(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra um projeto Node.js para criar um pipeline.");
    return;
  }

  const manifestPath = join(workspace.uri.fsPath, "package.json");
  if (!existsSync(manifestPath)) {
    void vscode.window.showWarningMessage("Não encontrei package.json na raiz. Nesta versão, o assistente gera pipelines apenas para scripts Node.js.");
    return;
  }

  let manifest: { name?: string; scripts?: Record<string, unknown> };
  try {
    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(manifestPath));
    if (stat.size > 256_000) throw new Error("package.json excede 256 KB.");
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Raiz JSON inválida.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível ler package.json.";
    void vscode.window.showErrorMessage("Assistente de pipeline: " + message);
    return;
  }

  const scripts = manifest.scripts && typeof manifest.scripts === "object"
    ? Object.entries(manifest.scripts).filter(([name, value]) => /^[A-Za-z0-9:_-]{1,80}$/.test(name) && typeof value === "string").slice(0, 100)
    : [];
  if (!scripts.length) {
    void vscode.window.showWarningMessage("package.json não declara scripts utilizáveis.");
    return;
  }

  const selected = await vscode.window.showQuickPick(
    scripts.map(([name, command]) => ({
      label: name,
      description: String(command).slice(0, 100),
      picked: /^(test|lint|build|typecheck|check)$/i.test(name),
      name
    })),
    { canPickMany: true, title: "Selecione scripts para incluir no pipeline", placeHolder: "Os scripts serão declarados no Workflow Graph; nenhum será executado agora." }
  );
  if (!selected?.length) return;

  const jobs = {
    ci: {
      name: "Verificações do projeto",
      steps: selected.map((item, index) => ({
        id: "script_" + (index + 1),
        name: "npm run " + item.name,
        run: { executable: "npm", args: ["run", item.name] }
      }))
    }
  };
  const pipeline = {
    version: "1",
    name: typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : workspace.name,
    description: "Pipeline inicial gerado a partir dos scripts declarados em package.json. Revise antes de executar.",
    trigger: ["manual"],
    jobs
  };
  const validation = validateWorkflowGraph(pipeline);
  if (!validation.valid) {
    output.clear();
    output.appendLine("O pipeline gerado não passou na validação Workflow Graph:");
    for (const issue of validation.issues) output.appendLine(`[${issue.code}] ${issue.path}: ${issue.message}`);
    output.show(true);
    void vscode.window.showErrorMessage("O Workflow Graph gerado não passou na validação. Consulte Output.");
    return;
  }

  const destination = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.joinPath(workspace.uri, ".cicd", "workflow.graph.json"),
    saveLabel: "Salvar Workflow Graph",
    filters: { "Workflow Graph JSON": ["json"] }
  });
  if (!destination) return;

  if (existsSync(destination.fsPath)) {
    void vscode.window.showWarningMessage(
      "O arquivo já existe. Nenhum conteúdo foi sobrescrito; execute novamente e escolha outro nome ou local."
    );
    return;
  }

  await vscode.workspace.fs.createDirectory(vscode.Uri.file(resolve(destination.fsPath, "..")));
  await vscode.workspace.fs.writeFile(destination, Buffer.from(JSON.stringify(pipeline, null, 2) + "\n", "utf8"));
  output.clear();
  output.appendLine("Pipeline Workflow Graph criado e validado.");
  output.appendLine("Arquivo: " + destination.fsPath);
  output.appendLine("Scripts selecionados:");
  for (const item of selected) output.appendLine("• npm run " + item.name + " — não executado");
  output.appendLine("Revise o conteúdo e use o Workflow Graph Inspector para gerar um plano somente leitura.");
  output.show(true);
  const document = await vscode.workspace.openTextDocument(destination);
  await vscode.window.showTextDocument(document);
  void vscode.window.showInformationMessage("Pipeline Workflow Graph criado. Nenhum script foi executado.");
}


async function inspectUpsAdapterPipelineFile(): Promise<void> {
  const selection = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Inspecionar UPS Adapter Pipeline 1.0 (somente leitura)",
    filters: { "UPS Adapter Pipeline 1.0": ["json"] }
  });
  if (!selection?.length) return;

  const uri = selection[0];
  output.clear();
  output.appendLine("Universal CI/CD — UPS Adapter Pipeline 1.0 Inspector");
  output.appendLine("Inspeção nativa, local e somente leitura.");
  try {
    if (uri.scheme !== "file") throw new Error("Somente arquivos locais podem ser inspecionados.");
    const info = lstatSync(uri.fsPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) {
      throw new Error("Selecione um arquivo regular de até 1 MB; links simbólicos não são aceitos.");
    }
    const document = JSON.parse(readFileSync(uri.fsPath, "utf8")) as unknown;
    const validation = validateUpsAdapterPipeline(document);
    if (!validation.valid) {
      output.appendLine("");
      output.appendLine("VALIDAÇÃO: REPROVADA");
      for (const issue of validation.issues.slice(0, 100)) {
        output.appendLine("- [" + issue.code + "] " + issue.path + ": " + issue.message);
      }
      void vscode.window.showWarningMessage("UPS Adapter Pipeline 1.0 inválido. Consulte Output.");
      output.show(true);
      return;
    }

    output.appendLine("");
    output.appendLine(formatUpsAdapterPipelineInspection(document as Parameters<typeof formatUpsAdapterPipelineInspection>[0]));
    void vscode.window.showInformationMessage("UPS Adapter Pipeline 1.0 validado em modo somente leitura.");
    output.show(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine("Falha na inspeção: " + message);
    void vscode.window.showErrorMessage("Não foi possível inspecionar o UPS Adapter Pipeline 1.0.");
    output.show(true);
  }
}

async function inspectWorkflowGraphFile(context: vscode.ExtensionContext): Promise<void> {
  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Inspecionar Workflow Graph (somente leitura)",
    filters: { "Universal Workflow Graph": ["json"] }
  });
  if (!selected?.[0]) return;

  output.clear();
  output.appendLine("Universal CI/CD — Workflow Graph Inspector");
  output.appendLine(`Arquivo selecionado: ${selected[0].fsPath}`);
  output.appendLine("Leitura limitada a 1 MB; nenhum comando será executado.");
  output.show(true);

  try {
    const bytes = await vscode.workspace.fs.readFile(selected[0]);
    if (bytes.byteLength > 1_000_000) {
      output.appendLine("ERRO: arquivo excede o limite de 1 MB.");
      void vscode.window.showErrorMessage("Workflow Graph Inspector: o arquivo excede 1 MB.");
      return;
    }

    const document = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
    const jobs = (document as { jobs?: unknown } | null)?.jobs;
    if (!jobs || typeof jobs !== "object" || Array.isArray(jobs) || Object.keys(jobs).length > 500) {
      output.appendLine("ERRO: o documento deve conter um mapa jobs com no máximo 500 jobs.");
      void vscode.window.showErrorMessage("Workflow Graph Inspector: limite de 500 jobs ou estrutura inválida.");
      return;
    }
    const validation = validateWorkflowGraph(document);
    if (!validation.valid) {
      output.appendLine("VALIDAÇÃO Workflow Graph: REPROVADA");
      for (const issue of validation.issues.slice(0, 100)) {
        output.appendLine(`[${issue.code}] ${issue.path}: ${issue.message}`);
      }
      if (validation.issues.length > 100) output.appendLine("Demais problemas omitidos pelo limite de saída.");
      void vscode.window.showWarningMessage("Workflow Graph Inspector: documento inválido. Consulte o canal Output.");
      return;
    }

    const planned = generateWorkflowGraphPlan(document);
    if (!planned.valid || !planned.plan) {
      output.appendLine("Não foi possível gerar o plano declarativo.");
      for (const issue of planned.issues.slice(0, 100)) {
        output.appendLine(`[${issue.code}] ${issue.path}: ${issue.message}`);
      }
      return;
    }

    const intelligence = analyzePipelineIntelligence(planned.plan);
    if (!intelligence.valid || !intelligence.analysis) {
      output.appendLine("Análise de dependências indisponível.");
      for (const issue of intelligence.issues) output.appendLine(issue);
      return;
    }

    const report = formatWorkflowGraphAnalysis(planned.plan, intelligence.analysis);
    openWorkflowGraphPanel(context, {
      pipelineName: planned.plan.pipelineName,
      jobs: planned.plan.jobs.map(job => ({
        id: job.id,
        name: job.name?.trim() || job.id,
        dependencies: [...job.dependencies],
        requiredCapabilities: [...job.requiredCapabilities],
        stepCount: job.steps.length
      })),
      analysis: intelligence.analysis
    });
    output.appendLine("");

    output.append(report.slice(0, 100_000));
    if (report.length > 100_000) output.appendLine("\nRelatório truncado no limite de 100.000 caracteres.");
    void vscode.window.showInformationMessage("Workflow Graph Inspector: análise somente leitura concluída.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível ler o documento.";
    output.appendLine(`ERRO: ${message}`);
    void vscode.window.showErrorMessage(`UPS Adapter Pipeline Inspector: ${message}`);
  }
}


async function inspectAdapterUpsWithEngine(): Promise<void> {
  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Inspecionar UPS Adapter Pipeline 1.0 pelo motor (somente leitura)",
    filters: { "UPS Adapter Pipeline 1.0": ["json"] }
  });
  if (!selected?.[0]) return;

  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra a pasta do projeto que contém o arquivo UPS.");
    return;
  }

  const engine = resolveEngine();
  if (!engine) {
    void vscode.window.showErrorMessage(
      "Não encontrei cicd.ps1. Configure universalCicd.enginePath com a pasta do motor PowerShell."
    );
    return;
  }

  const config = vscode.workspace.getConfiguration("universalCicd");
  const executable = config.get<string>("powershellExecutable", "pwsh").trim() || "pwsh";
  const timeoutSeconds = config.get<number>("timeoutSeconds", 600);
  output.clear();
  output.appendLine("Universal CI/CD — inspeção UPS Adapter Pipeline 1.0 pelo motor PowerShell");
  output.appendLine(`Arquivo: ${selected[0].fsPath}`);
  output.appendLine("Modo: somente leitura. Nenhuma etapa será executada.");
  output.show(true);

  try {
    const result = await runEngineCommand({
      executable,
      scriptPath: engine.scriptPath,
      command: "inspect-ups",
      projectPath: workspace.uri.fsPath,
      upsPath: selected[0].fsPath,
      timeoutMs: Math.max(1, timeoutSeconds) * 1000,
      timeoutSeconds,
      onOutput: (stream, chunk) => {
        output.append(stream === "stderr" ? `[stderr] ${chunk}` : chunk);
      }
    });
    if (result.timedOut) {
      output.appendLine("\nTempo limite atingido; processo encerrado.");
      void vscode.window.showWarningMessage("UPS Adapter Pipeline Inspector: o motor excedeu o tempo limite.");
    } else if (result.exitCode === 0) {
      void vscode.window.showInformationMessage("UPS Adapter Pipeline Inspector: validação do motor concluída em modo somente leitura.");
    } else {
      output.appendLine(`\nInspeção finalizada com código ${result.exitCode ?? "desconhecido"}.`);
      void vscode.window.showErrorMessage("UPS Adapter Pipeline Inspector: o motor rejeitou o documento. Consulte o canal Output.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha ao iniciar o motor PowerShell.";
    output.appendLine(`ERRO: ${message}`);
    void vscode.window.showErrorMessage(`UPS Adapter Pipeline Inspector: ${message}`);
  }
}

async function execute(
  command: EngineCommand,
  approved = false,
  upsPath?: string,
  expectedUpsSha256?: string
): Promise<boolean> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto para usar o Universal CI/CD.");
    return false;
  }

  const engine = resolveEngine();
  if (!engine) {
    void vscode.window.showErrorMessage(
      "Não encontrei cicd.ps1. Configure universalCicd.enginePath com a pasta do motor PowerShell."
    );
    dashboard?.refresh();
    return false;
  }

  const config = vscode.workspace.getConfiguration("universalCicd");
  const executable = config.get<string>("powershellExecutable", "pwsh").trim() || "pwsh";
  const configuredTimeout = config.get<number>("timeoutSeconds", 600);
  const timeoutSeconds = Number.isFinite(configuredTimeout)
    ? Math.min(86400, Math.max(1, Math.floor(configuredTimeout)))
    : 600;

  output.clear();
  let displayedChars = 0;
  const appendOutput = (value: string): void => {
    const remaining = MAX_DISPLAY_CHARS - displayedChars;
    if (remaining <= 0) return;
    const visible = value.slice(0, remaining);
    displayedChars += visible.length;
    output.append(visible);
  };

  output.appendLine("Universal CI/CD");
  output.appendLine(`Comando: ${command}`);
  output.appendLine(`Projeto: ${workspace.uri.fsPath}`);
  output.appendLine(`Motor: ${engine.scriptPath}`);
  output.appendLine(`Aprovação explícita: ${approved ? "sim" : "não"}`);
  output.show(true);

  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Universal CI/CD: ${command}`,
      cancellable: true
    },
    async (_progress, token) => {
      try {
        const result = await runEngineCommand({
          executable,
          scriptPath: engine.scriptPath,
          command,
          projectPath: workspace.uri.fsPath,
          timeoutMs: timeoutSeconds * 1000,
          timeoutSeconds,
          upsPath,
          expectedUpsSha256,
          approve: approved,
          shouldCancel: () => token.isCancellationRequested,
          onOutput: (stream, chunk) => {
            appendOutput(stream === "stderr" ? `[stderr] ${chunk}` : chunk);
          }
        });

        if (result.timedOut) {
          output.appendLine("\nTempo limite atingido; processo encerrado.");
          void vscode.window.showWarningMessage("Universal CI/CD: o comando excedeu o tempo limite.");
          return false;
        }

        if (result.cancelled) {
          output.appendLine("\nExecução cancelada pelo usuário.");
          return false;
        }

        output.appendLine(`\nProcesso encerrado com código: ${result.exitCode ?? "desconhecido"}`);
        if (result.exitCode !== 0) {
          void vscode.window.showErrorMessage(
            `Universal CI/CD: comando finalizado com código ${result.exitCode ?? "desconhecido"}. Consulte a saída.`
          );
          return false;
        }

        void vscode.window.showInformationMessage("Universal CI/CD: comando concluído.");
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(`\nErro: ${message}`);
        void vscode.window.showErrorMessage(message);
        return false;
      } finally {
        dashboard?.refresh();
        dashboardView?.refresh();
      }
    }
  );
}


async function runUpsWithApproval(): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace || workspace.uri.scheme !== "file") {
    void vscode.window.showWarningMessage("Abra um workspace local para executar um UPS Adapter Pipeline.");
    return;
  }

  const engine = resolveEngine();
  if (!engine) {
    void vscode.window.showErrorMessage("Não encontrei cicd.ps1. Configure universalCicd.enginePath com a pasta do motor PowerShell.");
    return;
  }

  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Revisar UPS Adapter Pipeline 1.0 antes de executar",
    filters: { "UPS Adapter Pipeline 1.0": ["json"] }
  });
  if (!selected?.[0] || selected[0].scheme !== "file") return;

  let approvedFilePath: string;
  let approvedDigest: string;
  let pipeline: UpsAdapterPipeline;
  try {
    const workspaceRoot = realpathSync(workspace.uri.fsPath);
    const fileInfo = lstatSync(selected[0].fsPath);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.size > 1_000_000) {
      throw new Error("Selecione um arquivo regular de até 1 MB; links simbólicos não são aceitos.");
    }
    approvedFilePath = realpathSync(selected[0].fsPath);
    const relativePath = relative(workspaceRoot, approvedFilePath);
    if (relativePath === ".." || /^\.\.(?:[\\/]|$)/.test(relativePath) || isAbsolute(relativePath)) {
      throw new Error("O pipeline precisa estar dentro da raiz física do workspace.");
    }

    const bytes = readFileSync(approvedFilePath);
    const document = JSON.parse(bytes.toString("utf8")) as unknown;
    const validation = validateUpsAdapterPipeline(document);
    if (!validation.valid) {
      output.clear();
      output.appendLine("UPS Adapter Pipeline 1.0 — VALIDAÇÃO REPROVADA");
      for (const issue of validation.issues.slice(0, 100)) {
        output.appendLine("- [" + issue.code + "] " + issue.path + ": " + issue.message);
      }
      output.show(true);
      void vscode.window.showWarningMessage("UPS inválido. Nenhuma etapa foi executada; consulte Output.");
      return;
    }
    pipeline = document as UpsAdapterPipeline;
    approvedDigest = createHash("sha256").update(bytes).digest("hex");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage("Não foi possível preparar a revisão do UPS: " + message);
    return;
  }

  output.clear();
  output.appendLine(formatUpsAdapterPipelineInspection(pipeline));
  output.appendLine("");
  output.appendLine("Revisão de execução — ainda não aprovada.");
  output.show(true);

  const enabledSteps = pipeline.steps.filter(step => step.enabled !== false);
  const executionSummary = enabledSteps.map(step => {
    const metadata = UPS_ADAPTER_CATALOG.find(adapter => adapter.id === step.adapter);
    return "- " + step.id + ": " + step.name + " → " + step.adapter + " (" + (metadata?.tool ?? "ferramenta indisponível") + ")";
  }).join("\n");
  const choice = await vscode.window.showWarningMessage(
    "Você está prestes a executar " + enabledSteps.length + " etapa(s) locais do projeto " + pipeline.project.name + ".\n\n" +
    executionSummary + "\n\n" +
    "Os adaptadores executarão ferramentas locais com as permissões do seu usuário. O motor não é sandbox; scripts, builds e plugins podem executar código do projeto. Aprove apenas se confiar no repositório e nas dependências.",
    { modal: true },
    "Aprovar e executar",
    "Cancelar"
  );
  if (choice !== "Aprovar e executar") return;

  try {
    const currentInfo = lstatSync(approvedFilePath);
    if (!currentInfo.isFile() || currentInfo.isSymbolicLink() || currentInfo.size > 1_000_000) {
      throw new Error("O arquivo UPS mudou de tipo ou excedeu o limite após a revisão.");
    }
    const currentBytes = readFileSync(approvedFilePath);
    const currentDigest = createHash("sha256").update(currentBytes).digest("hex");
    if (currentDigest !== approvedDigest) {
      throw new Error("O arquivo UPS foi alterado após a revisão. Revise novamente antes de executar.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showWarningMessage(message);
    return;
  }

  output.appendLine("");
  output.appendLine("Aprovação explícita registrada para o hash SHA-256: " + approvedDigest);
  await execute("run-ups", true, approvedFilePath, approvedDigest);
}

async function executeWithApproval(command: "run" | "run-workspaces"): Promise<void> {
  const planSucceeded = await execute("plan");
  if (!planSucceeded) return;

  const choice = await vscode.window.showWarningMessage(
    command === "run"
      ? "O plano foi gerado no canal de saída. Ao aprovar, o motor executará as etapas permitidas na configuração do projeto."
      : "O plano foi gerado no canal de saída. Ao aprovar, o motor executará as etapas permitidas nos projetos descobertos do workspace.",
    { modal: true },
    "Aprovar execução"
  );

  if (choice !== "Aprovar execução") return;
  await execute(command, true);
}

export function activate(context: vscode.ExtensionContext): void {
  output.appendLine("Universal CI/CD extension activated.");
  context.subscriptions.push(output);

  registerNativePlanningCommand(context, plan => {
    latestNativePlan = plan;
    dashboardView?.postNativePlan(plan);
    void dashboardPanel?.webview.postMessage({ type: "native-plan", nativePlan: plan });
  });

  dashboard = new DashboardProvider();
  context.subscriptions.push(dashboard);
  dashboardView = new DashboardWebviewViewProvider(context, () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    const engine = resolveEngine();
    const configuredPath = vscode.workspace.getConfiguration("universalCicd").get<string>("enginePath", "").trim();
    return {
      workspaceName: workspace?.name ?? "",
      workspacePath: workspace?.uri.fsPath ?? "",
      engineFound: Boolean(engine),
      enginePath: engine?.scriptPath ?? configuredPath,
      plan: readLatestPlan(workspace?.uri.fsPath),
      nativePlan: latestNativePlan,
      onboardingCompleted: context.globalState.get<boolean>("universalCicd.onboardingCompleted", false)
    };
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("universalCicd.overview", dashboardView, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  // Keep the detailed command tree in Explorer; the Activity Bar is reserved for the guided overview.
  context.subscriptions.push(
    vscode.window.createTreeView("universalCicd.dashboard", {
      treeDataProvider: dashboard,
      showCollapseAll: true
    })
  );

  const planWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/plans/latest-plan.json");
  context.subscriptions.push(
    planWatcher,
    planWatcher.onDidCreate(() => dashboardView?.refresh()),
    planWatcher.onDidChange(() => dashboardView?.refresh()),
    planWatcher.onDidDelete(() => dashboardView?.refresh())
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => { latestNativePlan = undefined; dashboard?.refresh(); dashboardView?.refresh(); }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("universalCicd.enginePath")) { dashboard?.refresh(); dashboardView?.refresh(); }
    })
  );

  const commands: Array<[string, () => unknown]> = [
    ["universalCicd.configureEngine", async () => {
      const selected = await vscode.window.showOpenDialog({
        canSelectMany: false, canSelectFolders: true, canSelectFiles: false,
        openLabel: "Selecionar pasta do motor Universal CI/CD"
      });
      if (!selected?.[0]) return;
      const scriptPath = join(selected[0].fsPath, "cicd.ps1");
      if (!existsSync(scriptPath)) {
        void vscode.window.showErrorMessage("A pasta selecionada não contém cicd.ps1.");
        return;
      }
      const scope = vscode.workspace.workspaceFolders?.length
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
      await vscode.workspace.getConfiguration("universalCicd").update("enginePath", selected[0].fsPath, scope);
      output.appendLine("Motor configurado: " + scriptPath);
      output.appendLine("Verificando versão do motor...");
      dashboard?.refresh();
      dashboardView?.refresh();
      await execute("version");
    }],
    ["universalCicd.diagnoseEngine", () => diagnoseEngine()],
    ["universalCicd.analyzeWorkspace", () => analyzeWorkspace()],
    ["universalCicd.createPipeline", () => createPipelineFromWorkspace()],
    ["universalCicd.createStaticSiteWorkflow", () => createStaticSiteWorkflowFile()],
    ["universalCicd.createVercelStaticWorkflow", () => createVercelStaticWorkflowFile()],
    ["universalCicd.createNetlifyWorkflow", () => createNetlifyWorkflowFile()],
    ["universalCicd.inspectUps", () => inspectWorkflowGraphFile(context)],
    ["universalCicd.inspectAdapterUps", () => inspectUpsAdapterPipelineFile()],
    ["universalCicd.runUpsWithApproval", () => runUpsWithApproval()],
    ["universalCicd.inspectUpsWithEngine", () => inspectAdapterUpsWithEngine()],
    ["universalCicd.openDashboard", () => {
      dashboardPanel = openDashboardPanel(context, () => {
        const workspace = vscode.workspace.workspaceFolders?.[0];
        const engine = resolveEngine();
        const configuredPath = vscode.workspace.getConfiguration("universalCicd").get<string>("enginePath", "").trim();
        return {
          workspaceName: workspace?.name ?? "",
          workspacePath: workspace?.uri.fsPath ?? "",
          engineFound: Boolean(engine),
          enginePath: engine?.scriptPath ?? configuredPath,
          plan: readLatestPlan(workspace?.uri.fsPath),
          nativePlan: latestNativePlan,
          onboardingCompleted: context.globalState.get<boolean>("universalCicd.onboardingCompleted", false)
        };
      });
      context.subscriptions.push(dashboardPanel);
    }],
    ["universalCicd.version", () => execute("version")],
    ["universalCicd.initializeProject", () => execute("init")],
    ["universalCicd.showStatus", () => execute("status")],
    ["universalCicd.detect", () => execute("detect")],
    ["universalCicd.plan", () => execute("plan")],
    ["universalCicd.validateConfig", () => execute("validate-config")],
    ["universalCicd.discoverProjects", () => execute("discover-projects")],
    ["universalCicd.history", () => execute("history")],
    ["universalCicd.exportReport", () => execute("export-report")],
    ["universalCicd.run", () => executeWithApproval("run")],
    ["universalCicd.runWorkspaces", () => executeWithApproval("run-workspaces")],
    ["universalCicd.refreshDashboard", () => { dashboard?.refresh(); dashboardView?.refresh(); }],
    ["universalCicd.openOutput", () => output.show(true)],
    ["universalCicd.showProjectPassport", () => showProjectPassport(context)],
    ["universalCicd.showTutorial", () => dashboardView?.showTutorial()]
  ];

  for (const [id, callback] of commands) {
    context.subscriptions.push(vscode.commands.registerCommand(id, callback));
  }
}

export function deactivate(): void {
  dashboard?.dispose();
  output.dispose();
}
