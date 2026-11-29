const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src", "webviewDashboard.ts"), "utf8");
const extension = fs.readFileSync(path.join(root, "src", "extension.ts"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("guided overview persists tutorial completion locally and supports replay", () => {
  assert.match(source, /universalCicd\.onboardingCompleted/);
  assert.match(source, /message\.command === "dismissTutorial"/);
  assert.match(source, /message\.command === "showTutorial"/);
  assert.match(source, /tutorial\.hidden=Boolean\(state\.onboardingCompleted\)/);
  assert.match(source, /const tutorialSteps = \[/);
  assert.match(source, /tutorialStep===tutorialSteps\.length-1/);
  assert.match(source, /aria-valuenow/);
  assert.match(source, /Passo \+\(tutorialStep\+1\)\+" de "\+tutorialSteps\.length/);
  assert.ok(manifest.contributes.commands.some(item => item.command === "universalCicd.showTutorial"));
});

test("guided overview uses the native read-only planning action as its primary action", () => {
  assert.match(source, /Analisar meu projeto/);
  assert.match(source, /data-command="universalCicd\.createNativePlan"/);
  assert.match(source, /Sem motor ou instalação obrigatória/);
  assert.match(source, /Plano legado do motor \(opcional\)/);
  assert.match(source, /Ferramentas avançadas e integrações/);
});

test("overview webview is local-only, nonce-protected and renders untrusted values as text", () => {
  assert.match(source, /default-src 'none'; style-src 'nonce-\$\{token\}'; script-src 'nonce-\$\{token\}'/);
  assert.match(source, /localResourceRoots: \[\]/);
  assert.match(source, /createElement\("article"\)/);
  assert.match(source, /\.textContent=/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.doesNotMatch(source, /https?:\/\//);
});

test("overview state refreshes on workspace and local plan changes", () => {
  assert.match(extension, /registerWebviewViewProvider\("universalCicd\.overview"/);
  assert.match(extension, /createFileSystemWatcher\("\*\*\/\.cicd\/plans\/latest-plan\.json"\)/);
  assert.match(extension, /dashboardView\?\.refresh\(\)/);
});

test("overview adapts to narrow sidebars and supports keyboard focus", () => {
  assert.match(source, /@media\(max-width:460px\)/);
  assert.match(source, /\.grid,\.metrics\{grid-template-columns:1fr\}/);
  assert.match(source, /button:focus-visible/);
  assert.match(source, /var\(--vscode-focusBorder/);
  assert.match(source, /prefers-reduced-motion:reduce/);
  assert.match(source, /var\(--vscode-sideBar-background/);
});

test("native planning keeps the dashboard in focus and leaves detailed output optional", () => {
  const planning = fs.readFileSync(path.join(root, "src", "nativePlanningCommand.ts"), "utf8");
  assert.match(planning, /onPlan\?\.\(plan\)/);
  assert.doesNotMatch(planning, /output\.show\(true\)/);
  assert.match(planning, /Abrir saída/);
});

test("switching workspaces clears the previous in-memory native plan", () => {
  assert.match(extension, /onDidChangeWorkspaceFolders\(\(\) => \{ latestNativePlan = undefined;/);
});
