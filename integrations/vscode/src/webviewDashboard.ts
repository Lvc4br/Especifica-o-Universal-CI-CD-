import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import type { PlanSnapshot } from "./planSnapshot";
import type { NativeWorkspacePlan } from "./nativePlan";
import type { QualityGateSummary } from "./qualityGateSummary";
import type { CapabilityRunHistory } from "./capabilityRunHistory";

export interface DashboardState {
  workspaceName: string;
  workspacePath: string;
  engineFound: boolean;
  enginePath: string;
  plan?: PlanSnapshot;
  nativePlan?: NativeWorkspacePlan;
  qualityGate?: QualityGateSummary;
  capabilityHistory?: CapabilityRunHistory;
  onboardingCompleted?: boolean;
}

const COMMANDS = new Set([
  "universalCicd.detect",
  "universalCicd.validateConfig",
  "universalCicd.plan",
  "universalCicd.showStatus",
  "universalCicd.history",
  "universalCicd.exportReport",
  "universalCicd.refreshDashboard",
  "universalCicd.openOutput",
  "universalCicd.inspectUps",
  "universalCicd.createNativePlan",
  "universalCicd.analyzeWorkspace"
]);

function nonce(): string {
  return randomBytes(16).toString("base64");
}


export class DashboardWebviewViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getState: () => DashboardState
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = getHtml(view.webview, nonce());
    view.webview.onDidReceiveMessage(async message => {
      if (!message || typeof message !== "object" || typeof message.command !== "string") return;
      if (message.command === "ready") {
        await view.webview.postMessage({ type: "state", ...this.getState() });
        return;
      }
      if (message.command === "dismissTutorial") {
        await this.context.globalState.update("universalCicd.onboardingCompleted", true);
        this.refresh();
        return;
      }
      if (message.command === "showTutorial") {
        await this.context.globalState.update("universalCicd.onboardingCompleted", false);
        this.refresh();
        return;
      }
      if (!COMMANDS.has(message.command)) return;
      await vscode.commands.executeCommand(message.command);
      this.refresh();
    }, undefined, this.context.subscriptions);
    const historyWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/reports/*-run.json");
    const refreshHistory = (): void => { if (this.view === view) void view.webview.postMessage({ type: "state", ...this.getState() }); };
    const historyCreate = historyWatcher.onDidCreate(refreshHistory);
    const historyChange = historyWatcher.onDidChange(refreshHistory);
    const historyDelete = historyWatcher.onDidDelete(refreshHistory);
    view.onDidDispose(() => {
      historyCreate.dispose();
      historyChange.dispose();
      historyDelete.dispose();
      historyWatcher.dispose();
      if (this.view === view) this.view = undefined;
    });
  }

  refresh(): void {
    if (this.view) void this.view.webview.postMessage({ type: "state", ...this.getState() });
  }

  postNativePlan(plan: NativeWorkspacePlan): void {
    if (this.view) void this.view.webview.postMessage({ type: "native-plan", nativePlan: plan });
  }

  async showTutorial(): Promise<void> {
    await this.context.globalState.update("universalCicd.onboardingCompleted", false);
    this.refresh();
  }
}

export function openDashboardPanel(
  context: vscode.ExtensionContext,
  getState: () => DashboardState
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(
    "universalCicd.dashboardPanel",
    "Universal CI/CD",
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: []
    }
  );

  const token = nonce();
  panel.webview.html = getHtml(panel.webview, token);
  panel.webview.onDidReceiveMessage(async message => {
    if (!message || typeof message !== "object" || typeof message.command !== "string") return;
    if (message.command === "ready") {
      await panel.webview.postMessage({ type: "state", ...getState() });
      return;
    }
    if (message.command === "dismissTutorial" || message.command === "showTutorial") {
      await context.globalState.update("universalCicd.onboardingCompleted", message.command === "dismissTutorial");
      await panel.webview.postMessage({ type: "state", ...getState(), onboardingCompleted: message.command === "dismissTutorial" });
      return;
    }
    if (!COMMANDS.has(message.command)) return;
    await vscode.commands.executeCommand(message.command);
    await panel.webview.postMessage({ type: "state", ...getState() });
  }, undefined, context.subscriptions);

  const refresh = (): void => {
    void panel.webview.postMessage({ type: "state", ...getState() });
  };
  const workspaceListener = vscode.workspace.onDidChangeWorkspaceFolders(refresh);
  const configListener = vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration("universalCicd.enginePath")) refresh();
  });
  // Keep the inspector synchronized when the PowerShell CLI or another local
  // process updates the plan file outside a dashboard command.
  const planWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/plans/latest-plan.json");
  const planCreateListener = planWatcher.onDidCreate(refresh);
  const planChangeListener = planWatcher.onDidChange(refresh);
  const planDeleteListener = planWatcher.onDidDelete(refresh);
  const qualityGateWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/runs/**/quality/quality-gate-result.json");
  const qualityGateCreateListener = qualityGateWatcher.onDidCreate(refresh);
  const qualityGateChangeListener = qualityGateWatcher.onDidChange(refresh);
  const qualityGateDeleteListener = qualityGateWatcher.onDidDelete(refresh);
  const capabilityHistoryWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/reports/*-run.json");
  const capabilityHistoryCreateListener = capabilityHistoryWatcher.onDidCreate(refresh);
  const capabilityHistoryChangeListener = capabilityHistoryWatcher.onDidChange(refresh);
  const capabilityHistoryDeleteListener = capabilityHistoryWatcher.onDidDelete(refresh);
  const diagnosticsWatcher = vscode.workspace.createFileSystemWatcher("**/.cicd/runs/**/quality/diagnostics.json");
  const diagnosticsCreateListener = diagnosticsWatcher.onDidCreate(refresh);
  const diagnosticsChangeListener = diagnosticsWatcher.onDidChange(refresh);
  const diagnosticsDeleteListener = diagnosticsWatcher.onDidDelete(refresh);
  panel.onDidDispose(() => {
    workspaceListener.dispose();
    configListener.dispose();
    planCreateListener.dispose();
    planChangeListener.dispose();
    planDeleteListener.dispose();
    planWatcher.dispose();
    qualityGateCreateListener.dispose();
    qualityGateChangeListener.dispose();
    qualityGateDeleteListener.dispose();
    qualityGateWatcher.dispose();
    diagnosticsCreateListener.dispose();
    diagnosticsChangeListener.dispose();
    diagnosticsDeleteListener.dispose();
    capabilityHistoryCreateListener.dispose();
    capabilityHistoryChangeListener.dispose();
    capabilityHistoryDeleteListener.dispose();
    capabilityHistoryWatcher.dispose();
    diagnosticsWatcher.dispose();
  });

  return panel;
}

function getHtml(webview: vscode.Webview, token: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}';">
<title>Universal CI/CD</title>
<style nonce="${token}">
:root{color-scheme:light dark;--bg:var(--vscode-sideBar-background,var(--vscode-editor-background,#0b1020));--panel:var(--vscode-sideBar-background,#111a2e);--panel2:var(--vscode-editorWidget-background,#151f36);--line:var(--vscode-panel-border,#26334e);--muted:var(--vscode-descriptionForeground,#91a0ba);--text:var(--vscode-foreground,var(--vscode-editor-foreground,#edf3ff));--cyan:var(--vscode-textLink-foreground,#58d7e8);--violet:#9b8cff;--green:var(--vscode-testing-iconPassed,#62d6a5);--amber:var(--vscode-editorWarning-foreground,#f1bd67)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:13px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
button{font:inherit;cursor:pointer}.shell{max-width:1180px;margin:0 auto;padding:30px 34px 48px}.top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:30px}.brand{display:flex;align-items:center;gap:13px}.mark{width:42px;height:42px;border-radius:13px;display:grid;place-items:center;background:linear-gradient(135deg,#56d8e7,#7c79f6);color:#091222;font-size:21px;font-weight:900;box-shadow:0 8px 28px #4ec9e844}.brandname{font-size:16px;font-weight:750;letter-spacing:.2px}.subbrand{font-size:11px;color:var(--muted)}.version{border:1px solid var(--line);border-radius:999px;padding:6px 11px;color:var(--muted);font-size:11px}
.hero{display:grid;grid-template-columns:1.5fr .8fr;gap:20px;margin-bottom:18px}.hero-main,.hero-side,.card{border:1px solid var(--line);border-radius:17px;background:var(--panel);box-shadow:none}.hero-main{padding:27px 29px;position:relative;overflow:hidden}.eyebrow{color:var(--cyan);font-size:10px;letter-spacing:1.7px;text-transform:uppercase;font-weight:800}.hero h1{font-size:clamp(25px,4vw,38px);line-height:1.13;letter-spacing:-1.1px;margin:10px 0 12px;max-width:560px}.hero p{color:var(--muted);max-width:570px;margin:0 0 20px}.actions{display:flex;flex-wrap:wrap;gap:9px}.btn{border:1px solid var(--line);background:var(--vscode-button-secondaryBackground,#1c2942);color:var(--vscode-button-secondaryForeground,var(--text));padding:9px 13px;border-radius:9px;font-weight:650}.btn.primary{background:var(--vscode-button-background,#55d6e5);border:1px solid var(--vscode-button-border,transparent);color:var(--vscode-button-foreground,#091222)}.btn:hover{filter:brightness(1.12)}.hero-side{padding:22px;display:flex;flex-direction:column;justify-content:space-between;min-height:210px}.statusline{display:flex;align-items:center;gap:9px;font-weight:700}.dot{width:8px;height:8px;border-radius:50%;background:var(--amber);box-shadow:0 0 12px currentColor}.dot.ok{background:var(--green)}.path{margin-top:7px;color:var(--muted);font-size:11px;overflow-wrap:anywhere}.workspace{margin-top:18px;padding-top:17px;border-top:1px solid var(--line)}.workspace small{display:block;color:var(--muted);margin-bottom:3px}.workspace strong{font-size:14px;overflow-wrap:anywhere}
.section-head{display:flex;justify-content:space-between;align-items:end;margin:28px 0 12px}.section-head.compact{margin:0 0 15px}.statusline{margin-top:13px}.notice-copy{color:var(--muted);font-size:10px;margin:12px 0 0}.section-head h2{font-size:15px;margin:0}.section-head span{color:var(--muted);font-size:11px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.metric{padding:16px 17px}.metric-label{color:var(--muted);font-size:11px}.metric-value{font-size:22px;font-weight:750;margin-top:7px;letter-spacing:-.5px}.metric-note{font-size:10px;color:var(--muted);margin-top:2px}
.plan-panel{padding:18px;margin-top:0}.plan-meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}.plan-chip{border:1px solid var(--line);background:var(--panel2);border-radius:8px;padding:6px 9px;color:var(--muted);font-size:10px}.plan-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.capability-list{display:grid;gap:9px}.diagnostic-list{display:grid;gap:9px}.capability-history{display:grid;gap:10px}.capability-history-items{display:grid;gap:6px;margin-top:10px}.capability-history-row{display:grid;grid-template-columns:1fr auto auto;gap:12px;padding:7px 9px;border:1px solid var(--line);border-radius:8px}.capability-history-row span{color:var(--muted)}
.diagnostic-item{border:1px solid var(--line);border-radius:10px;padding:12px;background:var(--panel2);min-width:0}.diagnostic-head{display:flex;flex-wrap:wrap;align-items:center;gap:7px;margin-bottom:6px}.diagnostic-severity{font-size:9px;text-transform:uppercase;letter-spacing:.5px;border:1px solid var(--line);border-radius:99px;padding:2px 7px}.diagnostic-severity.error{color:var(--amber)}.diagnostic-rule{font-size:10px;font-weight:750}.diagnostic-capability,.diagnostic-state{font-size:9px;color:var(--muted)}.diagnostic-message{font-size:11px;overflow-wrap:anywhere}.diagnostic-location{font-size:10px;color:var(--muted);margin-top:5px;overflow-wrap:anywhere}.diagnostic-flags{margin-left:auto;display:flex;gap:5px}.diagnostic-flag{font-size:9px;color:var(--amber);border:1px solid #735b35;border-radius:99px;padding:2px 6px}.diagnostic-flag.suppressed{color:var(--green);border-color:#326c5a}.capability-row{display:grid;grid-template-columns:minmax(110px,.8fr) repeat(4,minmax(42px,1fr)) minmax(82px,.8fr);gap:10px;align-items:center;border:1px solid var(--line);border-radius:10px;padding:11px;background:var(--panel2)}.capability-name{font-size:11px;font-weight:700;overflow-wrap:anywhere}.capability-count{text-align:center}.capability-count strong{display:block;font-size:14px}.capability-count span{display:block;font-size:9px;color:var(--muted)}.capability-state{font-size:10px;text-align:right;color:var(--muted)}.capability-state.blocked{color:var(--amber)}@media(max-width:600px){.capability-row{grid-template-columns:1fr 1fr 1fr}.capability-name{grid-column:1/-1}.capability-state{text-align:left}}.plan-step{border:1px solid var(--line);border-radius:10px;padding:11px;background:var(--panel2);min-width:0}.plan-step-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.plan-step strong{font-size:11px;overflow-wrap:anywhere}.plan-step p{color:var(--muted);font-size:10px;margin:6px 0 0;overflow-wrap:anywhere}.plan-status{font-size:9px;letter-spacing:.5px;border-radius:99px;padding:3px 7px;border:1px solid var(--line);white-space:nowrap}.plan-status.PLANNED{color:var(--green);border-color:#326c5a}.plan-status.BLOCKED{color:var(--amber);border-color:#735b35}.plan-status.DISABLED,.plan-status.NOT_APPLICABLE,.plan-status.UNKNOWN{color:var(--muted)}.plan-empty{color:var(--muted);font-size:11px;padding:14px 2px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.card{padding:18px}.card-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:13px}.glyph{width:34px;height:34px;border-radius:10px;background:var(--panel2);color:var(--cyan);display:grid;place-items:center;font-size:16px}.tag{font-size:9px;text-transform:uppercase;letter-spacing:.7px;color:var(--amber);border:1px solid #735b35;border-radius:99px;padding:3px 7px}.tag.ready{color:var(--green);border-color:#326c5a}.card h3{margin:0 0 5px;font-size:13px}.card p{margin:0;color:var(--muted);font-size:11px;min-height:35px}.card button{margin-top:14px;background:transparent;color:var(--cyan);border:0;padding:0;font-size:11px;font-weight:700}
.bottom{display:grid;grid-template-columns:1.15fr .85fr;gap:12px;margin-top:12px}.list{display:grid;gap:11px}.listrow{display:flex;gap:11px;align-items:flex-start}.listrow .glyph{flex:none}.listrow strong{display:block;font-size:11px}.listrow span{display:block;color:var(--muted);font-size:10px}.notice{border:1px solid var(--vscode-inputValidation-warningBorder,var(--line));background:var(--vscode-inputValidation-warningBackground,var(--panel2));border-radius:12px;padding:13px;color:var(--vscode-inputValidation-warningForeground,var(--text));font-size:11px}.tutorial{margin:0 0 18px;padding:20px}.tutorial p{color:var(--muted);max-width:70ch}.tutorial h3{font-size:14px;margin:18px 0 5px}.tutorial-progress{height:4px;border-radius:99px;background:var(--panel2);overflow:hidden;margin:10px 0 14px}.tutorial-progress>div{height:100%;width:25%;background:var(--vscode-progressBar-background,var(--cyan));transition:width .18s ease}.tutorial-actions{align-items:center;margin-top:16px}.tutorial-actions .link-button{margin-left:auto}.advanced{margin:20px 0;border:1px solid var(--line);border-radius:12px;padding:12px 15px;background:var(--panel)}.advanced summary{cursor:pointer;font-weight:650;color:var(--muted)}.link-button{background:transparent;border:0;color:var(--cyan);cursor:pointer;font:inherit}.footer{margin-top:25px;color:#71809b;font-size:10px;display:flex;justify-content:space-between;gap:12px;border-top:1px solid var(--line);padding-top:14px}
@media(max-width:760px){.shell{padding:20px 16px 32px}.hero{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:repeat(2,1fr)}.plan-list{grid-template-columns:1fr}.bottom{grid-template-columns:1fr}}@media(max-width:460px){.shell{padding:16px 12px 24px}.grid,.metrics{grid-template-columns:1fr}.top{align-items:flex-start;flex-wrap:wrap}.hero-main,.hero-side{padding:18px}.section-head{align-items:flex-start;flex-direction:column;gap:5px}.plan-step-head{align-items:flex-start;flex-direction:column}.footer{flex-direction:column}}button:focus-visible,summary:focus-visible,.link-button:focus-visible{outline:2px solid var(--vscode-focusBorder,#58a6ff);outline-offset:3px}button:disabled{opacity:.55;cursor:not-allowed}@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
</style>
</head>
<body>
<div class="shell">
<header class="top"><div class="brand"><div class="mark">U</div><div><div class="brandname">UNIVERSAL CI/CD</div><div class="subbrand">Developer workflow intelligence</div></div></div><div class="version">PREVIEW · 0.5.0</div></header>
<section class="hero">
<div class="hero-main"><div class="eyebrow">Primeiros passos</div><h1>Entenda seu projeto.<br>Planeje com segurança.</h1><p>A análise inicial é local e somente de leitura. Você não precisa configurar um motor, instalar ferramentas ou conectar uma conta para começar.</p><div class="actions"><button class="btn primary" data-command="universalCicd.createNativePlan">Analisar meu projeto</button><button class="btn" data-command="universalCicd.analyzeWorkspace">Ver análise detalhada</button></div></div>
<aside class="hero-side"><div><div class="eyebrow">Workspace ativo</div><div class="statusline"><span id="workspace-dot" class="dot"></span><span id="workspace-status">Aguardando workspace</span></div><div class="path" id="workspace-hint">Abra uma pasta para começar. A análise básica não exige configuração.</div></div><div class="workspace"><small>PROJETO ATUAL</small><strong id="workspace-name">Nenhuma pasta aberta</strong><div id="workspace-path" class="path"></div></div></aside>
</section>
<section class="card tutorial" id="first-run-tutorial" hidden aria-labelledby="tutorial-title">
<div class="section-head compact"><h2>Conheça o Universal CI/CD</h2><span id="tutorial-counter">Passo 1 de 4</span></div>
<div class="tutorial-progress" role="progressbar" aria-label="Progresso do tutorial" aria-valuemin="1" aria-valuemax="4" aria-valuenow="1"><div id="tutorial-progress-fill"></div></div>
<h3 id="tutorial-title" aria-live="polite">Comece pelo seu projeto</h3>
<p id="tutorial-body">A experiência básica funciona localmente, sem configurar motor, instalar ferramentas ou conectar uma conta.</p>
<div class="actions tutorial-actions"><button class="btn" id="tutorial-back" data-tutorial-action="back" disabled>Voltar</button><button class="btn primary" id="tutorial-next" data-tutorial-action="next">Próximo</button><button class="link-button" data-message="dismissTutorial">Pular tutorial</button></div>
</section>
<div class="section-head"><h2>Visão geral</h2><span>Estado da integração local</span></div>
<section class="metrics">
<div class="card metric"><div class="metric-label">Análise nativa</div><div class="metric-value" id="metric-engine">Pronta</div><div class="metric-note">Sem motor ou instalação obrigatória</div></div>
<div class="card metric"><div class="metric-label">Modo de operação</div><div class="metric-value">Local</div><div class="metric-note">Sem runner remoto ativo</div></div>
<div class="card metric"><div class="metric-label">Aprovação</div><div class="metric-value">Humana</div><div class="metric-note">Confirmação explícita</div></div>
<div class="card metric"><div class="metric-label">IA</div><div class="metric-value">Opcional</div><div class="metric-note">Não necessária para o Core</div></div>
</section>
<div class="section-head"><h2>Quality Gate</h2><span>Última avaliação registrada no workspace</span></div>
<section class="card plan-panel" aria-live="polite">
  <div class="plan-meta"><span class="plan-chip" id="quality-gate-status">Ainda não executado</span><span class="plan-chip" id="quality-gate-date">Sem avaliação registrada</span></div>
  <div class="metrics">
    <div><div class="metric-label">Erros</div><div class="metric-value" id="quality-errors">—</div></div>
    <div><div class="metric-label">Avisos</div><div class="metric-value" id="quality-warnings">—</div></div>
    <div><div class="metric-label">Informações</div><div class="metric-value" id="quality-infos">—</div></div>
    <div><div class="metric-label">Bloqueios</div><div class="metric-value" id="quality-blocking">—</div></div>
  </div>
  <p class="notice-copy" id="quality-gate-note">Execute um fluxo com Quality Gate para registrar o primeiro resultado.</p>
</section>
<div class="section-head"><h2>Diagnósticos por capacidade</h2><span>Somente capacidades com achados no último relatório</span></div>
<section class="card plan-panel" aria-live="polite"><div class="capability-list" id="quality-capabilities"><div class="plan-empty">Aguardando diagnósticos por capacidade.</div></div><p class="notice-copy">A ausência de achados não comprova que uma capacidade foi executada; este quadro apresenta apenas capacidades presentes nos diagnósticos do relatório.</p></section>
<section class="card plan-panel" aria-live="polite"><div class="section-head compact"><h2>Histórico por capacidade</h2><span>Últimas execuções</span></div><div class="capability-history" id="capability-history"><div class="plan-empty">Nenhuma execução registrada.</div></div></section>
<div class="section-head"><h2>Detalhes dos diagnósticos</h2><span>Até 100 achados da última execução</span></div>
<section class="card plan-panel" aria-live="polite"><div class="diagnostic-list" id="quality-diagnostics"><div class="plan-empty">Aguardando relatório de diagnósticos.</div></div></section>
<details class="advanced"><summary>Plano legado do motor (opcional)</summary><div class="section-head"><h2>Plano local mais recente</h2><span id="plan-generated">Aguardando plano</span></div><section class="card plan-panel"><div class="plan-meta" id="plan-meta"></div><div class="plan-list" id="plan-steps"><div class="plan-empty">Nenhum plano do motor foi carregado. Este recurso é opcional.</div></div></section></details>
<div class="section-head"><h2>Plano nativo do workspace</h2><span id="native-plan-summary">Análise local, sem PowerShell</span></div>
<section class="card plan-panel"><div class="plan-meta" id="native-plan-meta"></div><div class="plan-list" id="native-plan-steps"><div class="plan-empty">Prepare um plano nativo para ver recomendações baseadas nas tecnologias detectadas.</div></div><div class="notice-copy" id="native-plan-warnings">Nenhum comando, script, build, teste, instalação ou deploy será executado nesta etapa.</div></section>
<details class="advanced"><summary>Ferramentas avançadas e integrações</summary><div class="section-head"><h2>Central de ferramentas</h2><span>Recursos adicionais</span></div>
<section class="grid">
<article class="card"><div class="card-top"><div class="glyph">⌕</div><span class="tag ready">Disponível</span></div><h3>Descoberta & análise</h3><p>Identifique tecnologias e componentes do projeto aberto.</p><button data-command="universalCicd.detect">INICIAR DETECÇÃO ↗</button></article>
<article class="card"><div class="card-top"><div class="glyph">✓</div><span class="tag ready">Disponível</span></div><h3>Validação de configuração</h3><p>Verifique a configuração antes de preparar qualquer execução.</p><button data-command="universalCicd.validateConfig">VALIDAR CONFIGURAÇÃO ↗</button></article>
<article class="card"><div class="card-top"><div class="glyph">⌘</div><span class="tag ready">Disponível</span></div><h3>Planejador de pipeline</h3><p>Gere um plano revisável sem iniciar execução remota.</p><button data-command="universalCicd.plan">GERAR PLANO ↗</button></article>
<article class="card"><div class="card-top"><div class="glyph">◇</div><span class="tag">Em evolução</span></div><h3>Inteligência de pipeline</h3><p>Contratos para DAG, paralelismo, dependências e caminho crítico estrutural.</p><button data-command="universalCicd.inspectUps">INSPECIONAR UPS ↗</button></article>
<article class="card"><div class="card-top"><div class="glyph">⬡</div><span class="tag">Assessment</span></div><h3>Políticas & confiança</h3><p>Avaliação declarativa de regras; ainda não concede autorização.</p><button data-command="universalCicd.openOutput">VER SAÍDA ↗</button></article>
<article class="card"><div class="card-top"><div class="glyph">▤</div><span class="tag">Em evolução</span></div><h3>Relatórios & histórico</h3><p>Consulte o histórico e exporte relatórios produzidos pelo motor.</p><button data-command="universalCicd.history">ABRIR HISTÓRICO ↗</button></article>
</section></details>
<section class="bottom">
<div class="card"><div class="section-head compact"><h2>Próximos passos</h2><span>Fluxo recomendado</span></div><div class="list">
<div class="listrow"><div class="glyph">01</div><div><strong>Analise o workspace</strong><span>Identifique tecnologias e sistemas de CI sem executar código.</span></div></div>
<div class="listrow"><div class="glyph">02</div><div><strong>Revise o plano</strong><span>Entenda as evidências, justificativas e ferramentas necessárias.</span></div></div>
<div class="listrow"><div class="glyph">03</div><div><strong>Autorize quando estiver pronto</strong><span>Execução, instalação e alterações exigirão aprovações separadas.</span></div></div>
</div></div>
<div class="card"><div class="section-head compact"><h2>Limites desta preview</h2></div><div class="notice">Esta interface é uma primeira camada visual conectada aos comandos locais. Dados de GitHub, runners, execuções distribuídas e métricas em tempo real ainda não são apresentados como se estivessem conectados.</div><p class="notice-copy">Nenhum pipeline é executado ao abrir este painel. Toda ação operacional continua dependendo dos comandos existentes e das respectivas proteções.</p></div>
</section>
<footer class="footer"><span>UNIVERSAL CI/CD · Preview de desenvolvimento</span><button class="link-button" data-message="showTutorial">Reabrir tutorial</button><span>Local-first · Human-in-the-loop · Extensível</span></footer>
</div>
<script nonce="${token}">
const vscode = acquireVsCodeApi();
document.querySelectorAll("[data-command]").forEach(button => button.addEventListener("click", () => vscode.postMessage({command:button.dataset.command})));
document.querySelectorAll("[data-message]").forEach(button => button.addEventListener("click", () => vscode.postMessage({command:button.dataset.message})));
const tutorialSteps = [
 {title:"Comece pelo seu projeto",body:"A experiência básica funciona localmente, sem configurar motor, instalar ferramentas ou conectar uma conta."},
 {title:"Entenda o que será analisado",body:"Vamos identificar tecnologias, arquivos de projeto e sistemas de CI. A análise usa evidências locais e respeita os limites do workspace."},
 {title:"Recomendação não é execução",body:"O plano explica o que pode ser feito e por quê. Nenhum script, build, teste, instalação, alteração ou deploy é iniciado nesta etapa."},
 {title:"Você mantém o controle",body:"Revise o plano antes de qualquer ação. Use a Command Palette para encontrar comandos; o terminal é opcional e os detalhes ficam disponíveis em Abrir saída."}
];
let tutorialStep = 0;
let currentWorkspaceName = "";
let tutorialWasVisible = false;
function renderTutorialStep() {
 const step=tutorialSteps[tutorialStep];
 document.getElementById("tutorial-title").textContent=step.title;
 document.getElementById("tutorial-body").textContent=tutorialStep===1
  ? "Workspace atual: "+(currentWorkspaceName||"nenhuma pasta aberta")+". "+step.body
  : step.body;
 document.getElementById("tutorial-counter").textContent="Passo "+(tutorialStep+1)+" de "+tutorialSteps.length;
 document.querySelector(".tutorial-progress").setAttribute("aria-valuenow",String(tutorialStep+1));
 document.getElementById("tutorial-progress-fill").style.width=((tutorialStep+1)/tutorialSteps.length*100)+"%";
 document.getElementById("tutorial-back").disabled=tutorialStep===0;
 const next=document.getElementById("tutorial-next");
 next.textContent=tutorialStep===tutorialSteps.length-1?"Concluir":"Próximo";
 next.dataset.tutorialAction=tutorialStep===tutorialSteps.length-1?"finish":"next";
}
document.querySelectorAll("[data-tutorial-action]").forEach(button => button.addEventListener("click", () => {
 const action=button.dataset.tutorialAction;
 if(action==="back")tutorialStep=Math.max(0,tutorialStep-1);
 else if(action==="next")tutorialStep=Math.min(tutorialSteps.length-1,tutorialStep+1);
 else if(action==="finish"){vscode.postMessage({command:"dismissTutorial"});return;}
 renderTutorialStep();
}));
function renderNativePlan(plan) {
 const meta=document.getElementById("native-plan-meta");
 const list=document.getElementById("native-plan-steps");
 const summary=document.getElementById("native-plan-summary");
 const warnings=document.getElementById("native-plan-warnings");
 meta.replaceChildren();list.replaceChildren();
 if(!plan||plan.schemaVersion!==1||!Array.isArray(plan.steps)){
  summary.textContent="Nenhum plano preparado";
  const empty=document.createElement("div");empty.className="plan-empty";
  empty.textContent="Prepare um plano nativo para visualizar recomendações locais.";
  list.appendChild(empty);
  warnings.textContent="A análise é somente leitura. Nenhuma ferramenta ou comando será executado.";
  return;
 }
 summary.textContent=plan.technologyCount+" tecnologia(s) · "+plan.steps.length+" etapa(s) · execução desabilitada";
 const chips=["Tecnologias: "+plan.technologyCount,"CI existente: "+(plan.existingCi.length?plan.existingCi.join(", "):"não identificada"),"Etapas: "+plan.steps.length];
 for(const value of chips){const chip=document.createElement("span");chip.className="plan-chip";chip.textContent=value;meta.appendChild(chip);}
 for(const step of plan.steps){
  const article=document.createElement("article");article.className="plan-step";
  const head=document.createElement("div");head.className="plan-step-head";
  const name=document.createElement("strong");name.textContent=step.title;
  const status=document.createElement("span");status.className="plan-status DISABLED";status.textContent="REVISÃO NECESSÁRIA";
  const reason=document.createElement("p");reason.textContent=step.rationale;
  const evidence=document.createElement("p");evidence.textContent=step.evidence.length?"Evidências: "+step.evidence.join(", "):"Sem evidência adicional";
  const tools=document.createElement("p");tools.textContent=step.requiredTools.length?"Ferramentas: "+step.requiredTools.join(", "):"Sem ferramenta adicional indicada";
  head.append(name,status);article.append(head,reason,evidence,tools);list.appendChild(article);
 }
 warnings.textContent=plan.warnings.join(" ");
}
function renderPlan(plan) {
 const meta=document.getElementById("plan-meta");
 const list=document.getElementById("plan-steps");
 const generated=document.getElementById("plan-generated");
 meta.replaceChildren();list.replaceChildren();
 if(!plan||!Array.isArray(plan.steps)){
  generated.textContent="Aguardando plano";
  const empty=document.createElement("div");empty.className="plan-empty";
  empty.textContent="Nenhum plano local válido encontrado. Use “Gerar plano” para criar .cicd/plans/latest-plan.json.";
  list.appendChild(empty);return;
 }
 generated.textContent=plan.generatedAt||"Data não informada";
 const chips=[
  "Projeto: "+plan.project,
  "Etapas: "+plan.steps.length,
  "Planejadas: "+plan.counts.PLANNED,
  "Bloqueadas: "+plan.counts.BLOCKED,
  "Desabilitadas: "+plan.counts.DISABLED,
  "Não aplicáveis: "+plan.counts.NOT_APPLICABLE
 ];
 if(plan.technologies.length)chips.push("Tecnologias: "+plan.technologies.join(", "));
 for(const value of chips){const chip=document.createElement("span");chip.className="plan-chip";chip.textContent=value;meta.appendChild(chip);}
 for(const step of plan.steps){
  const article=document.createElement("article");article.className="plan-step";
  const head=document.createElement("div");head.className="plan-step-head";
  const name=document.createElement("strong");name.textContent=step.name;
  const status=document.createElement("span");status.className="plan-status "+step.status;status.textContent=step.status.replaceAll("_"," ");
  const reason=document.createElement("p");reason.textContent=step.reason||step.category;
  head.append(name,status);article.append(head,reason);list.appendChild(article);
 }
}
function renderCapabilityHistory(history) {
  const list=document.getElementById("capability-history");
  list.replaceChildren();
  const runs=history&&Array.isArray(history.runs)?history.runs:[];
  if(runs.length===0){const empty=document.createElement("div");empty.className="plan-empty";empty.textContent="Nenhum relatório de execução válido encontrado em .cicd/reports.";list.appendChild(empty);return;}
  const labels={passed:"Aprovado",failed:"Falhou",blocked:"Bloqueado",skipped:"Ignorado","not-implemented":"Não implementado",unknown:"Desconhecido"};
  for(const run of runs){
   const article=document.createElement("article");article.className="diagnostic-item";
   const head=document.createElement("div");head.className="diagnostic-head";
   const title=document.createElement("strong");title.textContent=run.runId;
   const date=document.createElement("span");date.className="diagnostic-capability";date.textContent=new Date(run.generatedAt).toLocaleString();
   const gate=document.createElement("span");gate.className="diagnostic-severity "+(run.gateStatus==="PASSED"?"info":run.gateStatus==="BLOCKED"?"error":"hint");
   const gateLabels={PASSED:"Aprovado",BLOCKED:"Bloqueado",SKIPPED:"Não aplicado",UNKNOWN:"Indisponível"};
   gate.textContent="Quality Gate: "+(gateLabels[run.gateStatus]||"Indisponível");
   const exit=document.createElement("span");exit.className="diagnostic-capability";exit.textContent="Exit code: "+run.exitCode;
   head.append(title,date,gate,exit);article.appendChild(head);
   const capabilities=document.createElement("div");capabilities.className="capability-history-items";
   for(const item of run.capabilities){
    const row=document.createElement("div");row.className="capability-history-row";
    const name=document.createElement("strong");name.textContent=item.capability;
    const state=document.createElement("span");state.textContent=labels[item.status]||"Desconhecido";
    const count=document.createElement("span");count.textContent=item.steps+" etapa(s)";
    row.append(name,state,count);capabilities.appendChild(row);
   }
   if(run.capabilities.length===0){const empty=document.createElement("span");empty.className="notice-copy";empty.textContent="O relatório não contém etapas com capacidade identificada.";capabilities.appendChild(empty);}
   article.appendChild(capabilities);list.appendChild(article);
  }
  if(history.truncated){const note=document.createElement("p");note.className="notice-copy";note.textContent="Exibindo "+runs.length+" de "+history.total+" execuções válidas.";list.appendChild(note);}
}
function renderQualityGate(summary) {
 const status=document.getElementById("quality-gate-status");
 const date=document.getElementById("quality-gate-date");
 const note=document.getElementById("quality-gate-note");
 if(!summary){
  status.textContent="Ainda não executado";
  status.className="plan-chip";
  date.textContent="Sem avaliação registrada";
  note.textContent="Execute um fluxo com Quality Gate para registrar o primeiro resultado.";
  for(const id of ["quality-errors","quality-warnings","quality-infos","quality-blocking"])document.getElementById(id).textContent="—";
  const capabilityList=document.getElementById("quality-capabilities");
  capabilityList.replaceChildren();
  const capabilityEmpty=document.createElement("div");capabilityEmpty.className="plan-empty";capabilityEmpty.textContent="Aguardando diagnósticos por capacidade.";capabilityList.appendChild(capabilityEmpty);
  const diagnosticList=document.getElementById("quality-diagnostics");
  diagnosticList.replaceChildren();
  const diagnosticEmpty=document.createElement("div");diagnosticEmpty.className="plan-empty";diagnosticEmpty.textContent="Aguardando relatório de diagnósticos.";diagnosticList.appendChild(diagnosticEmpty);
  return;
 }
 const passed=summary.status==="passed";
 status.textContent=passed?"Aprovado":"Bloqueado";
 status.className="plan-chip "+(passed?"plan-status PLANNED":"plan-status BLOCKED");
 date.textContent=new Date(summary.evaluatedAt).toLocaleString();
 document.getElementById("quality-errors").textContent=String(summary.counts.error);
 document.getElementById("quality-warnings").textContent=String(summary.counts.warning);
 document.getElementById("quality-infos").textContent=String(summary.counts.info+summary.counts.hint);
 document.getElementById("quality-blocking").textContent=String(summary.blockingCount);
 note.textContent=summary.diagnosticsCount+" diagnóstico(s) analisado(s); "+summary.suppressedCount+" supressão(ões) vigente(s).";
 const list=document.getElementById("quality-capabilities");
 list.replaceChildren();
 const capabilities=Array.isArray(summary.capabilities)?summary.capabilities:[];
 if(capabilities.length===0){const empty=document.createElement("div");empty.className="plan-empty";empty.textContent="O relatório não contém diagnósticos por capacidade.";list.appendChild(empty);return;}
 for(const item of capabilities){
  const row=document.createElement("div");row.className="capability-row";
  const name=document.createElement("div");name.className="capability-name";name.textContent=item.capability;row.appendChild(name);
  for(const [key,label] of [["error","Erros"],["warning","Avisos"],["info","Info"],["hint","Hints"]]){const metric=document.createElement("div");metric.className="capability-count";const value=document.createElement("strong");value.textContent=String(item.counts[key]);const caption=document.createElement("span");caption.textContent=label;metric.append(value,caption);row.appendChild(metric);}
  const state=document.createElement("div");state.className="capability-state"+(item.blockingCount>0?" blocked":"");state.textContent=item.blockingCount>0?item.blockingCount+" bloqueio(s)":item.suppressedCount>0?item.suppressedCount+" suprimido(s)":"Sem bloqueio";row.appendChild(state);
  list.appendChild(row);
 }
 const detailList=document.getElementById("quality-diagnostics");
 detailList.replaceChildren();
 const details=summary.diagnosticDetails&&Array.isArray(summary.diagnosticDetails.items)?summary.diagnosticDetails:{items:[],total:0,truncated:false};
 if(details.items.length===0){const empty=document.createElement("div");empty.className="plan-empty";empty.textContent="Nenhum detalhe de diagnóstico disponível neste relatório.";detailList.appendChild(empty);return;}
 for(const item of details.items){
  const article=document.createElement("article");article.className="diagnostic-item";
  const head=document.createElement("div");head.className="diagnostic-head";
  const severity=document.createElement("span");severity.className="diagnostic-severity "+item.severity;severity.textContent=item.severity;
  const rule=document.createElement("strong");rule.className="diagnostic-rule";rule.textContent=item.ruleId;
  const capability=document.createElement("span");capability.className="diagnostic-capability";capability.textContent=item.capability;
  head.append(severity,rule,capability);
  const flags=document.createElement("span");flags.className="diagnostic-flags";
  if(item.blocking){const flag=document.createElement("span");flag.className="diagnostic-flag";flag.textContent="Bloqueia gate";flags.appendChild(flag);}
  if(item.suppressed){const flag=document.createElement("span");flag.className="diagnostic-flag suppressed";flag.textContent="Suprimido";flags.appendChild(flag);}
  head.appendChild(flags);
  const message=document.createElement("div");message.className="diagnostic-message";message.textContent=item.message;
  article.append(head,message);
  const location=document.createElement("div");location.className="diagnostic-location";
  const source=[item.file,item.line?":"+item.line:"",item.column?":"+item.column:""].join("");
  location.textContent=[source,item.tool||""].filter(Boolean).join(" · ")||"Localização não informada";
  article.appendChild(location);detailList.appendChild(article);
 }
 if(details.truncated){const more=document.createElement("p");more.className="notice-copy";more.textContent="Exibindo "+details.items.length+" de "+details.total+" diagnósticos. Consulte o relatório completo no diretório .cicd/runs da execução.";detailList.appendChild(more);}
}
window.addEventListener("message", event => {
 const state=event.data;
 if(state?.type==="native-plan"){renderNativePlan(state.nativePlan);return;}
 if(!state||state.type!=="state")return;
 renderPlan(state.plan);
 renderNativePlan(state.nativePlan);
 renderQualityGate(state.qualityGate);
 renderCapabilityHistory(state.capabilityHistory);
 const tutorial=document.getElementById("first-run-tutorial");
 const tutorialVisible=!Boolean(state.onboardingCompleted);
 if(tutorialVisible&&!tutorialWasVisible){tutorialStep=0;}
 tutorialWasVisible=tutorialVisible;
 tutorial.hidden=!tutorialVisible;
 currentWorkspaceName=state.workspaceName||"";
 renderTutorialStep();
 const hasWorkspace=Boolean(state.workspacePath);
 document.getElementById("workspace-dot").classList.toggle("ok",hasWorkspace);
 document.getElementById("workspace-status").textContent=hasWorkspace?"Workspace pronto para análise":"Nenhum workspace aberto";
 document.getElementById("workspace-hint").textContent=hasWorkspace?"A análise nativa funciona sem configurar o motor PowerShell.":"Abra uma pasta para começar. A análise básica não exige configuração.";
 document.getElementById("workspace-name").textContent=state.workspaceName||"Nenhuma pasta aberta";
 document.getElementById("workspace-path").textContent=state.workspacePath||"Abra uma pasta para começar";
 document.getElementById("metric-engine").textContent="Pronta";
});
vscode.postMessage({command:"ready"});
</script>
</body></html>`;
}
