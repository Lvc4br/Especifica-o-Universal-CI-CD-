import type { WorkspaceAnalysis } from "./workspaceAnalysis";

export type NativePlanCategory = "quality" | "build" | "security" | "ci";
export type NativePlanStatus = "review-required" | "blocked" | "informational";

export interface NativePlanStep {
  id: string;
  title: string;
  category: NativePlanCategory;
  status: NativePlanStatus;
  rationale: string;
  evidence: string[];
  requiredTools: string[];
  executionEnabled: false;
  approvalRequired: true;
}

export interface NativeWorkspacePlan {
  schemaVersion: 1;
  generatedBy: "universal-cicd-native-planner";
  mode: "declarative-only";
  technologyCount: number;
  existingCi: string[];
  steps: NativePlanStep[];
  warnings: string[];
}

type Recommendation = {
  title: string;
  category: NativePlanCategory;
  rationale: string;
  requiredTools: string[];
};

const recommendations: Record<string, Recommendation[]> = {
  node: [
    { title: "Revisar scripts de qualidade declarados", category: "quality", rationale: "Os scripts do package.json são metadados não confiáveis e precisam ser revisados antes de qualquer execução.", requiredTools: ["Node.js", "gerenciador de pacotes identificado"] },
    { title: "Definir validações de build e testes", category: "build", rationale: "O manifesto indica um projeto Node.js; os comandos reais devem ser confirmados pelo mantenedor.", requiredTools: ["Node.js", "gerenciador de pacotes identificado"] }
  ],
  python: [
    { title: "Definir validação e testes Python", category: "quality", rationale: "Foi encontrado um manifesto Python; ferramentas e comandos devem ser confirmados sem instalar dependências automaticamente.", requiredTools: ["Python", "gerenciador de ambiente/dependências do projeto"] }
  ],
  go: [
    { title: "Planejar testes e análise Go", category: "quality", rationale: "O módulo Go foi identificado. A execução futura deve respeitar a versão declarada e os limites do projeto.", requiredTools: ["Go toolchain"] },
    { title: "Planejar compilação Go", category: "build", rationale: "Uma etapa de build pode ser adicionada após confirmar o alvo e as restrições do projeto.", requiredTools: ["Go toolchain"] }
  ],
  rust: [
    { title: "Planejar verificações Rust", category: "quality", rationale: "O manifesto Cargo foi identificado; recursos e dependências ainda não foram resolvidos.", requiredTools: ["Rust toolchain", "Cargo"] },
    { title: "Planejar compilação Rust", category: "build", rationale: "A compilação deve ser configurada após revisar features e targets do workspace Cargo.", requiredTools: ["Rust toolchain", "Cargo"] }
  ],
  "java-maven": [
    { title: "Planejar validação e testes Maven", category: "quality", rationale: "Foi encontrado um pom.xml. Verifique wrapper, versão do JDK e módulos antes de executar.", requiredTools: ["JDK", "Maven ou Maven Wrapper"] }
  ],
  gradle: [
    { title: "Planejar verificações Gradle", category: "quality", rationale: "Foi encontrado um build Gradle. Verifique wrapper, versão do JDK e tarefas disponíveis antes de executar.", requiredTools: ["JDK", "Gradle ou Gradle Wrapper"] }
  ],
  dotnet: [
    { title: "Planejar testes e compilação .NET", category: "build", rationale: "Um projeto ou solução .NET foi identificado; SDK e target frameworks precisam ser confirmados.", requiredTools: [".NET SDK"] }
  ],
  php: [
    { title: "Planejar validação PHP", category: "quality", rationale: "Foi encontrado um manifesto Composer. Scripts e dependências precisam ser revisados antes de executar.", requiredTools: ["PHP", "Composer"] }
  ],
  docker: [
    { title: "Revisar configuração de containers", category: "security", rationale: "Arquivos Docker foram identificados. Construção e inicialização de containers nunca são iniciadas nesta etapa.", requiredTools: ["Docker, somente se a execução for aprovada"] }
  ]
};

function makeStep(id: string, recommendation: Recommendation, evidence: string[]): NativePlanStep {
  return {
    id,
    title: recommendation.title,
    category: recommendation.category,
    status: "review-required",
    rationale: recommendation.rationale,
    evidence: evidence.slice(0, 20),
    requiredTools: [...recommendation.requiredTools],
    executionEnabled: false,
    approvalRequired: true
  };
}

/** Creates a deterministic plan from bounded, read-only workspace evidence. It never executes tools. */
export function createNativeWorkspacePlan(analysis: WorkspaceAnalysis): NativeWorkspacePlan {
  const steps: NativePlanStep[] = [];
  for (const technology of analysis.technologies) {
    const items = recommendations[technology.id];
    if (!items) continue;
    for (const recommendation of items) {
      steps.push(makeStep(
        technology.id + "-" + (steps.length + 1),
        recommendation,
        technology.evidence
      ));
    }
  }

  if (analysis.ciSystems.length) {
    steps.push(makeStep("existing-ci-review", {
      title: "Revisar a CI existente antes de propor alterações",
      category: "ci",
      rationale: "Já existe uma configuração de CI reconhecida. O plano preserva o fluxo atual e recomenda avaliar lacunas antes de criar outro workflow.",
      requiredTools: []
    }, analysis.ciSystems));
  } else if (analysis.technologies.length) {
    steps.push(makeStep("ci-design-review", {
      title: "Definir uma estratégia de integração contínua",
      category: "ci",
      rationale: "Nenhuma configuração de CI reconhecida foi encontrada nos arquivos analisados. Isso não prova que o projeto não tenha CI externa.",
      requiredTools: ["Acesso ao provedor de CI escolhido"]
    }, analysis.technologies.flatMap(item => item.evidence).slice(0, 20)));
  }

  const warnings = [...analysis.warnings];
  warnings.push("Plano declarativo: nenhuma ferramenta, dependência, script, build, teste, container ou deploy foi executado.");
  warnings.push("Todas as etapas exigem revisão; execução permanece desabilitada nesta versão.");
  return {
    schemaVersion: 1,
    generatedBy: "universal-cicd-native-planner",
    mode: "declarative-only",
    technologyCount: analysis.technologies.length,
    existingCi: [...analysis.ciSystems],
    steps,
    warnings
  };
}
