export interface WorkspaceEntry {
  relativePath: string;
  content?: string;
}

export interface DetectedTechnology {
  id: string;
  label: string;
  evidence: string[];
  confidence: "high" | "medium";
  capabilities: {
    inspect: true;
    plan: true;
    execute: false;
  };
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

const definitions: Array<{ id: string; label: string; markers: (path: string) => boolean; notes: string[] }> = [
  { id: "node", label: "Node.js / JavaScript / TypeScript", markers: p => /(^|\\/)package\\.json$/i.test(p), notes: ["Manifesto detectado; build e testes ainda não foram executados."] },
  { id: "python", label: "Python", markers: p => /(^|\\/)(pyproject\\.toml|requirements\\.txt|Pipfile|setup\\.py)$/i.test(p), notes: ["Ambiente e dependências não foram instalados nem executados."] },
  { id: "go", label: "Go", markers: p => /(^|\\/)go\\.mod$/i.test(p), notes: ["Go toolchain necessária para build e testes."] },
  { id: "rust", label: "Rust", markers: p => /(^|\\/)Cargo\\.toml$/i.test(p), notes: ["Cargo/Rust toolchain necessária para build e testes."] },
  { id: "java-maven", label: "Java / Maven", markers: p => /(^|\\/)pom\\.xml$/i.test(p), notes: ["Maven/JDK necessários para build e testes."] },
  { id: "gradle", label: "Java / Kotlin / Gradle", markers: p => /(^|\\/)build\\.gradle(\\.kts)?$/i.test(p), notes: ["Gradle/JDK necessários para build e testes."] },
  { id: "dotnet", label: ".NET", markers: p => /\\.(sln|csproj|fsproj|vbproj)$/i.test(p) || /(^|\\/)global\\.json$/i.test(p), notes: [".NET SDK necessário para build e testes."] },
  { id: "php", label: "PHP / Composer", markers: p => /(^|\\/)composer\\.json$/i.test(p), notes: ["PHP/Composer necessários para tarefas do projeto."] },
  { id: "docker", label: "Docker", markers: p => /(^|\\/)Dockerfile$/i.test(p) || /(^|\\/)compose\\.(ya?ml)$/i.test(p), notes: ["Build de imagens e execução de containers exigem aprovação explícita."] }
];

export function analyzeWorkspaceEntries(entries: WorkspaceEntry[]): WorkspaceAnalysis {
  const normalized = entries.map(entry => ({
    path: entry.relativePath.replace(/\\\\/g, "/").replace(/^\\.\\//, ""),
    content: entry.content
  }));
  const technologies: DetectedTechnology[] = [];

  for (const definition of definitions) {
    const evidence = normalized.filter(entry => definition.markers(entry.path)).map(entry => entry.path);
    if (evidence.length) technologies.push({
      id: definition.id,
      label: definition.label,
      evidence: evidence.slice(0, 20),
      confidence: "high",
      capabilities: { inspect: true, plan: true, execute: false },
      notes: [...definition.notes]
    });
  }

  const ciSystems: string[] = [];
  if (normalized.some(entry => /^\\.github\\/workflows\\/.+\\.ya?ml$/i.test(entry.path))) ciSystems.push("GitHub Actions");
  if (normalized.some(entry => /^\\.gitlab-ci\\.ya?ml$/i.test(entry.path))) ciSystems.push("GitLab CI");
  if (normalized.some(entry => /^\\.azure-pipelines\\.ya?ml$/i.test(entry.path))) ciSystems.push("Azure Pipelines");
  if (normalized.some(entry => /^\\.circleci\\/config\\.ya?ml$/i.test(entry.path))) ciSystems.push("CircleCI");
  if (normalized.some(entry => /^Jenkinsfile$/i.test(entry.path))) ciSystems.push("Jenkins");

  const packageEntry = normalized.find(entry => /(^|\\/)package\\.json$/i.test(entry.path) && typeof entry.content === "string");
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

  const lockfiles: Array<[RegExp, string]> = [
    [/(^|\\/)pnpm-lock\\.yaml$/i, "pnpm"],
    [/(^|\\/)yarn\\.lock$/i, "yarn"],
    [/(^|\\/)package-lock\\.json$/i, "npm"],
    [/(^|\\/)bun\\.lockb?$/i, "bun"]
  ];
  if (!packageManager) packageManager = lockfiles.find(([pattern]) => normalized.some(entry => pattern.test(entry.path)))?.[1];

  if (technologies.length === 0) warnings.push("Nenhum manifesto reconhecido foi encontrado dentro dos limites da análise.");
  return { technologies, ciSystems, packageManager, scripts, filesInspected: normalized.length, warnings };
}
