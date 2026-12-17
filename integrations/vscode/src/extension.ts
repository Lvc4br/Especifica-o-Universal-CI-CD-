import * as vscode from "vscode";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { EngineCommand, runEngineCommand } from "./engineClient";
import { extractLintReportPath, parseLintReport } from "./qualityDiagnostics";
import { readLatestQualityGateSummary } from "./qualityGateSummary";
import { readCapabilityRunHistory } from "./capabilityRunHistory";
import { DashboardProvider } from "./dashboard";
import { DashboardWebviewViewProvider, openDashboardPanel } from "./webviewDashboard";
import { normalizePlanSnapshot } from "./planSnapshot";
import { analyzePipelineIntelligence, convertUpsToWorkflowGraph, convertWorkflowGraphToUps, generateWorkflowGraphPlan, validateWorkflowGraph } from "@universal-cicd/contracts";
import { formatWorkflowGraphAnalysis } from "./workflowGraphInspector";
import { createStaticSiteWorkflow, normalizeStaticSiteDirectory } from "./staticSiteWorkflow";
import { createVercelStaticWorkflow } from "./vercelWorkflow";
import { createNetlifyWorkflow } from "./netlifyWorkflow";
import { openWorkflowGraphPanel } from "./workflowGraph";
import { analyzeWorkspaceEntries, WorkspaceEntry } from "./workspaceAnalysis";
import { registerNativePlanningCommand } from "./nativePlanningCommand";
import type { NativeWorkspacePlan } from "./nativePlan";
import { executeWorkflowInSandbox } from "./sandboxExecutionCommand";
import type { DockerAdapterRuntime } from "./dockerSandboxProvider";

const output = vscode.window.createOutputChannel("Universal CI/CD");
const MAX_DISPLAY_CHARS = 1_000_000;
let dashboard: DashboardProvider | undefined;
let dashboardPanel: vscode.WebviewPanel | undefined;
let dashboardView: DashboardWebviewViewProvider | undefined;
let latestNativePlan: NativeWorkspacePlan | undefined;
const lintDiagnostics = vscode.languages.createDiagnosticCollection("universal-cicd-lint");

interface EngineLocation {
  scriptPath: string;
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


async function convertPipelineFormat(context: vscode.ExtensionContext): Promise<void> {
  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Converter formato de pipeline (sem execução)",
    filters: { "Documentos de pipeline JSON": ["json"] }
  });
  if (!selected?.[0]) return;

  let input: unknown;
  try {
    const stat = await vscode.workspace.fs.stat(selected[0]);
    if (stat.size > 1_000_000) throw new Error("O arquivo excede 1 MB.");
    input = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(selected[0])).toString("utf8")) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível ler o JSON.";
    void vscode.window.showErrorMessage("Conversor de pipeline: " + message);
    return;
  }

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    void vscode.window.showErrorMessage("Conversor de pipeline: a raiz do JSON deve ser um objeto.");
    return;
  }
  const source = "version" in input ? "Universal Workflow Graph 1"
    : "schemaVersion" in input ? "UPS Adapter Pipeline 1.0" : undefined;
  if (!source) {
    void vscode.window.showErrorMessage("Formato não reconhecido. Selecione Workflow Graph 1 ou UPS Adapter Pipeline 1.0.");
    return;
  }

  const catalogPaths = [
    join(context.extensionPath, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json"),
    resolve(context.extensionPath, "..", "..", "Schemas", "adapter-catalog.json")
  ];
  const catalogPath = catalogPaths.find(path => existsSync(path));
  if (!catalogPath) {
    void vscode.window.showErrorMessage("Catálogo de adaptadores não encontrado na instalação da extensão.");
    return;
  }

  let catalog: unknown;
  try {
    const stat = lstatSync(catalogPath);
    if (!stat.isFile() || stat.size > 1_000_000) throw new Error("Catálogo ausente, inválido ou maior que 1 MB.");
    catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha ao carregar o catálogo.";
    void vscode.window.showErrorMessage("Conversor de pipeline: " + message);
    return;
  }

  const target = source === "Universal Workflow Graph 1"
    ? "UPS Adapter Pipeline 1.0"
    : "Universal Workflow Graph 1";
  const workspace = vscode.workspace.workspaceFolders?.[0];
  let projectFiles: string[] = [];
  let nestedProjectMarkers: string[] = [];
  if (workspace) {
    try {
      const markers = await vscode.workspace.findFiles(
        "**/{pom.xml,build.gradle,build.gradle.kts}",
        "**/{node_modules,.git,.venv,build,dist}/**",
        2000
      );
      const relativeMarkers = markers
        .map(uri => relative(workspace.uri.fsPath, uri.fsPath).replace(/\\/g, "/"))
        .filter(path => !path.startsWith("..") && !isAbsolute(path));
      projectFiles = relativeMarkers.filter(path => !path.includes("/"));
      nestedProjectMarkers = relativeMarkers.filter(path => path.includes("/"));
    } catch {
      projectFiles = [];
    }
  }

  const result = source === "Universal Workflow Graph 1"
    ? convertWorkflowGraphToUps(input, catalog, projectFiles)
    : convertUpsToWorkflowGraph(input, catalog, projectFiles);

  output.clear();
  output.appendLine("Universal CI/CD — Conversor de formatos");
  output.appendLine("Origem: " + source);
  output.appendLine("Destino: " + target);
  output.appendLine("Modo: transformação de dados em memória; nenhum comando será executado.");
  output.appendLine("Marcadores na raiz do workspace: " + projectFiles.length);
  if (nestedProjectMarkers.length) {
    output.appendLine("Aviso: há manifestos Java em subpastas. Esta conversão usa apenas marcadores da raiz; converta cada subprojeto separadamente para evitar escolher a variante errada.");
  }
  for (const issue of result.issues) {
    output.appendLine("[" + issue.severity.toUpperCase() + "][" + issue.code + "] " + issue.path + ": " + issue.message);
  }
  if (result.success && result.document) {
    const preview = JSON.stringify(result.document, null, 2);
    output.appendLine("Resultado: conversão aprovada; prévia do documento convertido:");
    output.appendLine(preview.slice(0, 50_000));
    if (preview.length > 50_000) output.appendLine("Prévia truncada em 50.000 caracteres.");
  }
  output.show(true);

  if (!result.success || !result.document) {
    void vscode.window.showWarningMessage("Conversão não realizada: há incompatibilidades. Consulte o canal Output.");
    return;
  }

  const confirmation = await vscode.window.showInformationMessage(
    "Conversão validada. Nenhum arquivo foi alterado. Deseja salvar uma cópia do documento convertido?",
    "Salvar cópia", "Cancelar"
  );
  if (confirmation !== "Salvar cópia") return;

  const suffix = target === "UPS Adapter Pipeline 1.0" ? "ups" : "workflow-graph";
  const defaultName = basename(selected[0].fsPath, extname(selected[0].fsPath)) + "." + suffix + ".json";
  const destination = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(join(dirname(selected[0].fsPath), defaultName)),
    saveLabel: "Salvar documento convertido",
    filters: { "JSON": ["json"] }
  });
  if (!destination) return;
  if (existsSync(destination.fsPath)) {
    void vscode.window.showWarningMessage("O destino já existe. Nenhum arquivo foi sobrescrito.");
    return;
  }

  try {
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(dirname(destination.fsPath)));
    const serialized = JSON.stringify(result.document, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > 1_000_000) throw new Error("O documento convertido excede 1 MB.");
    writeFileSync(destination.fsPath, serialized, { encoding: "utf8", flag: "wx" });
    output.appendLine("Documento convertido salvo: " + destination.fsPath);
    output.appendLine("A conversão não executa o documento. UPS 1.0 continua sendo inspecionado em modo somente leitura.");
    void vscode.window.showInformationMessage("Documento convertido salvo. Nenhum comando foi executado.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha ao salvar o documento.";
    output.appendLine("ERRO AO SALVAR: " + message);
    void vscode.window.showErrorMessage("Conversor de pipeline: " + message);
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

function publishLintDiagnostics(workspaceRoot: string, stdout: string): number {
  lintDiagnostics.clear();
  const reportPath = extractLintReportPath(stdout);
  if (!reportPath) {
    output.appendLine("Diagnósticos do Lint: relatório estruturado não encontrado; consulte a saída do motor.");
    return 0;
  }
  try {
    const root = realpathSync(workspaceRoot);
    const candidate = resolve(root, reportPath);
    const relativePath = relative(root, candidate);
    if (relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
      throw new Error("O relatório está fora do workspace.");
    }
    const reportRealPath = realpathSync(candidate);
    const realRelativePath = relative(root, reportRealPath);
    if (realRelativePath === ".." || realRelativePath.startsWith(".." + sep) || isAbsolute(realRelativePath)) {
      throw new Error("O caminho real do relatório está fora do workspace.");
    }
    const info = lstatSync(candidate);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 5 * 1024 * 1024) {
      throw new Error("O relatório não é um arquivo regular de até 5 MiB.");
    }
    const parsed = parseLintReport(readFileSync(reportRealPath, "utf8"), root);
    const grouped = new Map<string, vscode.Diagnostic[]>();
    for (const item of parsed) {
      const uri = vscode.Uri.file(join(root, ...item.file.split("/")));
      const diagnostics = grouped.get(uri.toString()) ?? [];
      const severity = item.severity === "error" ? vscode.DiagnosticSeverity.Error
        : item.severity === "warning" ? vscode.DiagnosticSeverity.Warning
        : item.severity === "info" ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Hint;
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(item.line - 1, item.column - 1, item.line - 1, item.column),
        item.message,
        severity
      );
      diagnostic.source = item.tool ? `Universal CI/CD · ${item.tool}` : "Universal CI/CD";
      diagnostic.code = item.ruleId;
      diagnostics.push(diagnostic);
      grouped.set(uri.toString(), diagnostics);
    }
    for (const [uri, diagnostics] of grouped) lintDiagnostics.set(vscode.Uri.parse(uri), diagnostics);
    output.appendLine(`Diagnósticos publicados no painel Problems: ${parsed.length}.`);
    return parsed.length;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Não foi possível carregar os diagnósticos estruturados: ${message}`);
    return 0;
  }
}

async function execute(command: EngineCommand, approved = false): Promise<boolean> {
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

  if (command === "lint") lintDiagnostics.clear();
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
        if (command === "lint" && approved) publishLintDiagnostics(workspace.uri.fsPath, result.stdout);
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

async function executeLintWithApproval(): Promise<void> {
  const planSucceeded = await execute("lint");
  if (!planSucceeded) return;
  const choice = await vscode.window.showWarningMessage(
    "O plano de Lint foi exibido na saída. Ao aprovar, somente as verificações estáticas allowlisted serão executadas; testes, builds, segurança e deploy permanecem desativados.",
    { modal: true },
    "Aprovar Lint"
  );
  if (choice !== "Aprovar Lint") return;
  await execute("lint", true);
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

async function executeSandboxWorkflowCommand(context: vscode.ExtensionContext): Promise<void> {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  if (!workspace) {
    void vscode.window.showWarningMessage("Abra uma pasta de projeto antes de executar um Workflow Graph no sandbox.");
    return;
  }
  const config = vscode.workspace.getConfiguration("universalCicd.execution");
  await executeWorkflowInSandbox({
    workspace: {
      scheme: workspace.uri.scheme,
      uri: workspace.uri.toString(),
      fsPath: workspace.uri.fsPath,
      name: workspace.name
    },
    settings: {
      enabled: config.get<boolean>("enabled", false),
      runtimeImage: config.get<string>("runtimeImage", ""),
      adapters: config.get<Record<string, DockerAdapterRuntime>>("adapters", {}),
      dockerExecutable: config.get<string>("dockerExecutable", "docker"),
      maxTimeoutSeconds: config.get<number>("maxTimeoutSeconds", 300),
      memoryMb: config.get<number>("memoryMb", 512),
      cpuCount: config.get<number>("cpuCount", 1),
      tmpfsMb: config.get<number>("tmpfsMb", 64),
      maxProcesses: config.get<number>("maxProcesses", 4)
    },
    output,
    selectWorkflowGraph: async defaultDirectory => {
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        defaultUri: vscode.Uri.file(defaultDirectory),
        filters: { JSON: ["json"] },
        openLabel: "Selecionar Workflow Graph"
      });
      return selected?.[0]?.fsPath;
    },
    findProjectFiles: async (exclude, limit) => {
      const files = await vscode.workspace.findFiles("**/*", exclude, limit);
      return files.map(file => file.fsPath);
    },
    showApprovalModal: (message, options, ...items) =>
      vscode.window.showWarningMessage(message, options, ...items),
    showWarningMessage: (message, ...items) =>
      vscode.window.showWarningMessage(message, ...items),
    showInformationMessage: message => vscode.window.showInformationMessage(message),
    showErrorMessage: message => vscode.window.showErrorMessage(message),
    openSettings: async section => {
      await vscode.commands.executeCommand("workbench.action.openSettings", section);
    }
  }, {
    extensionPath: context.extensionPath,
    appVersion: String(context.extension.packageJSON.version ?? "0.0.0")
  });
}

export function activate(context: vscode.ExtensionContext): void {
  output.appendLine("Universal CI/CD extension activated.");
  context.subscriptions.push(output, lintDiagnostics);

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
      qualityGate: workspace ? readLatestQualityGateSummary(workspace.uri.fsPath) : undefined,
      capabilityHistory: workspace ? readCapabilityRunHistory(workspace.uri.fsPath) : undefined,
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
  const qualityGateWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/runs/**/quality/quality-gate-result.json");
  context.subscriptions.push(
    planWatcher,
    planWatcher.onDidCreate(() => dashboardView?.refresh()),
    planWatcher.onDidChange(() => dashboardView?.refresh()),
    planWatcher.onDidDelete(() => dashboardView?.refresh()),
    qualityGateWatcher,
    qualityGateWatcher.onDidCreate(() => dashboardView?.refresh()),
    qualityGateWatcher.onDidChange(() => dashboardView?.refresh()),
    qualityGateWatcher.onDidDelete(() => dashboardView?.refresh())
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
    ["universalCicd.lint", () => executeLintWithApproval()],
    ["universalCicd.inspectStructure", () => execute("inspect-structure")],
    ["universalCicd.inspectUps", () => inspectWorkflowGraphFile(context)],
    ["universalCicd.convertPipelineFormat", () => convertPipelineFormat(context)],
    ["universalCicd.inspectUpsWithEngine", () => inspectAdapterUpsWithEngine()],
    ["universalCicd.executeWorkflowInSandbox", () => executeSandboxWorkflowCommand(context)],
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
          qualityGate: workspace ? readLatestQualityGateSummary(workspace.uri.fsPath) : undefined,
      capabilityHistory: workspace ? readCapabilityRunHistory(workspace.uri.fsPath) : undefined,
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
    ["universalCicd.showTutorial", () => dashboardView?.showTutorial()]
  ];

  for (const [id, callback] of commands) {
    context.subscriptions.push(vscode.commands.registerCommand(id, callback));
  }
}

export function deactivate(): void {
  dashboard?.dispose();
  lintDiagnostics.dispose();
  output.dispose();
}
