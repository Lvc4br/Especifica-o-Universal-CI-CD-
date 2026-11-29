export interface WorkspaceEntry {
  relativePath: string;
  content?: string;
}

export interface DetectedTechnology {
  id: string;
  label: string;
  evidence: string[];
  confidence: "high" | "medium";
  capabilities: { inspect: true; plan: true; execute: false };
  notes: string[];
}

export interface WorkspaceAnalysis {
  technologies: DetectedTechnology[];
  ciSystems: string[];
  packageManager?: string;
  scripts: Array<{ name: string; command: string }>;
  filesInspected: number;
  warnings: string[];
}

const definitions: Array<{ id: string; label: string; match: (path: string, basename: string) => boolean; notes: string[] }> = [
  { id: "node", label: "Node.js / JavaScript / TypeScript", match: (_p, n) => n === "package.json", notes: ["Manifesto detectado; build e testes ainda não foram executados."] },
  { id: "python", label: "Python", match: (_p, n) => ["pyproject.toml", "requirements.txt", "Pipfile", "setup.py"].includes(n), notes: ["Ambiente e dependências não foram instalados nem executados."] },
  { id: "go", label: "Go", match: (_p, n) => n === "go.mod", notes: ["Go toolchain necessária para build e testes."] },
  { id: "rust", label: "Rust", match: (_p, n) => n === "Cargo.toml", notes: ["Cargo/Rust toolchain necessária para build e testes."] },
  { id: "java-maven", label: "Java / Maven", match: (_p, n) => n === "pom.xml", notes: ["Maven/JDK necessários para build e testes."] },
  { id: "gradle", label: "Java / Kotlin / Gradle", match: (_p, n) => n === "build.gradle" || n === "build.gradle.kts", notes: ["Gradle/JDK necessários para build e testes."] },
  { id: "dotnet", label: ".NET", match: (_p, n) => /\.(sln|csproj|fsproj|vbproj)$/i.test(n) || n === "global.json", notes: [".NET SDK necessário para build e testes."] },
  { id: "php", label: "PHP / Composer", match: (_p, n) => n === "composer.json", notes: ["PHP/Composer necessários para tarefas do projeto."] },
  { id: "docker", label: "Docker", match: (_p, n) => n === "Dockerfile" || n === "compose.yaml" || n === "compose.yml", notes: ["Build de imagens e execução de containers exigem aprovação explícita."] }
];

export function analyzeWorkspaceEntries(entries: WorkspaceEntry[]): WorkspaceAnalysis {
  const normalized = entries.map(entry => {
    const path = entry.relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
    return { path, basename: path.split("/").pop()?.toLowerCase() ?? "", content: entry.content };
  });
  const technologies: DetectedTechnology[] = [];

  for (const definition of definitions) {
    const evidence = normalized.filter(entry => definition.match(entry.path, entry.basename)).map(entry => entry.path);
    if (evidence.length) technologies.push({
      id: definition.id, label: definition.label, evidence: evidence.slice(0, 20),
      confidence: "high", capabilities: { inspect: true, plan: true, execute: false }, notes: [...definition.notes]
    });
  }

  const ciSystems: string[] = [];
  if (normalized.some(entry => entry.path.startsWith(".github/workflows/") && /\.ya?ml$/i.test(entry.basename))) ciSystems.push("GitHub Actions");
  if (normalized.some(entry => entry.path === ".gitlab-ci.yml" || entry.path === ".gitlab-ci.yaml")) ciSystems.push("GitLab CI");
  if (normalized.some(entry => entry.path === "azure-pipelines.yml" || entry.path === "azure-pipelines.yaml")) ciSystems.push("Azure Pipelines");
  if (normalized.some(entry => entry.path === ".circleci/config.yml" || entry.path === ".circleci/config.yaml")) ciSystems.push("CircleCI");
  if (normalized.some(entry => entry.basename === "jenkinsfile")) ciSystems.push("Jenkins");

  const packageEntry = normalized.find(entry => entry.basename === "package.json" && typeof entry.content === "string");
  const warnings: string[] = [];
  let packageManager: string | undefined;
  const scripts: Array<{ name: string; command: string }> = [];
  if (packageEntry?.content !== undefined) {
    if (Buffer.byteLength(packageEntry.content, "utf8") > 256_000) {
      warnings.push("package.json excede 256 KB; conteúdo ignorado.");
    } else {
      try {
        const manifest = JSON.parse(packageEntry.content) as { packageManager?: unknown; scripts?: Record<string, unknown> };
        if (typeof manifest.packageManager === "string") packageManager = manifest.packageManager.slice(0, 100);
        if (manifest.scripts && typeof manifest.scripts === "object" && !Array.isArray(manifest.scripts)) {
          for (const [name, command] of Object.entries(manifest.scripts).slice(0, 30)) {
            if (typeof command === "string") scripts.push({ name: name.slice(0, 80), command: command.slice(0, 180) });
          }
        }
      } catch {
        warnings.push("package.json foi encontrado, mas contém JSON inválido.");
      }
    }
  }

  const lockfiles: Array<[string, string]> = [
    ["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["package-lock.json", "npm"], ["bun.lock", "bun"], ["bun.lockb", "bun"]
  ];
  if (!packageManager) packageManager = lockfiles.find(([name]) => normalized.some(entry => entry.basename === name))?.[1];
  if (technologies.length === 0) warnings.push("Nenhum manifesto reconhecido foi encontrado dentro dos limites da análise.");
  return { technologies, ciSystems, packageManager, scripts, filesInspected: normalized.length, warnings };
}
