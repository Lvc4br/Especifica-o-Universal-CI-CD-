# Universal CI/CD

Orquestrador modular de CI/CD para projetos de diferentes linguagens. Núcleo PowerShell 7.2+, multiplataforma, com detecção, planejamento, execução aprovada, timeout, captura de saída e relatórios JSON.

**Estado atual (22/12/2026):** desenvolvimento ativo; motor PowerShell 0.5.0-dev, extensão VS Code 0.9.2 e componentes GitHub App/worker em integração, sem serviço remoto de produção. No último commit validado por CI `5147b25a76fc5c5c5d95105b7f278c39cbfc89d6`, Monorepo CI (`51120535212`) e VS Code Extension CI (`51120535094`) passaram; os 6 jobs concluíram com sucesso, incluindo typecheck/build/testes com PostgreSQL, smoke PowerShell em Windows/Ubuntu, testes da extensão em Windows/Ubuntu, audit npm de produção, empacotamento/integridade do VSIX e geração CycloneDX SBOM a partir do VSIX. Artefatos desse HEAD: VSIX ID `17571424752`, SBOM ID `17571349869` e relatório npm audit ID `17573766073`. Após esse baseline, commits documentais e uma alteração no gerador SBOM foram adicionados; o estado posterior ainda aguarda nova execução de CI. Os artefatos são temporários de CI, não publicação Marketplace. PR #127 continua Draft e não mesclada. Não é release V1.0.0 nem produto aprovado para venda/produção. Consulte Docs/PROJECT_STATUS.md, Docs/ROADMAP.md, Docs/REQUIREMENTS_TRACEABILITY.md, Docs/COMMERCIAL_RELEASE_GATE.md e Docs/ADAPTERS.md. A maturidade varia por ecossistema; adaptador implementado não significa suporte validado.

## Uso em qualquer diretório

O script pode ficar em uma pasta central e operar em outro projeto:

```powershell
pwsh ./cicd.ps1 init -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 validate-config -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 detect -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 plan -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 run -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 run -ProjectPath "D:\Projetos\MeuApp" -Approve
```

Se ProjectPath for omitido, o diretório atual será usado. Sem -Approve, execução apenas simulada. Relatórios ficam em .cicd/reports/.

## Adaptadores iniciais

| Ecossistema | Check | Teste | Build |
|---|---|---|---|
| Python | Ruff | pytest | python -m build quando pyproject.toml declara build-system |
| JavaScript/TypeScript | npm run lint se declarado | npm test se declarado | npm run build se declarado |
| Go | go vet | go test ./... | go build ./... |
| Rust | cargo fmt --check | cargo test --workspace | cargo build --workspace |
| C#/.NET | dotnet format --verify-no-changes | dotnet test | dotnet build |
| Java/Maven | mvn validate | mvn test | mvn package |
| Java/Gradle | gradle check | gradle test | gradle build |
| PHP | Composer scripts (lint) | Composer scripts (test) | composer validate |
| Ruby | RuboCop | RSpec | bundle check |
| Lua | Luacheck | Busted | Não aplicável |
| C/C++ | CMake configure | CTest | CMake build |
| Kotlin | Gradle check | Gradle test | Gradle build |
| Swift | swift package diagnose | swift test | swift build |
| Dart | dart analyze | dart test | dart compile quando há bin/main.dart |
| HTML | HTMLHint | — | — |
| CSS | Stylelint | — | — |
| SQL | SQLFluff | — | — |

Scripts npm ausentes são NOT_APPLICABLE, nunca comandos executados com sucesso. Ferramentas precisam estar no PATH. Descoberta e execução em workspaces/monorepos existem via discover-projects e run-workspaces; wrappers Maven/Gradle e seleção de soluções .NET específicas ainda precisam de suporte dedicado.

## Segurança e limites

- Detecção e planejamento não executam código.
- Aprovar npm, Maven, Gradle, Cargo, Go ou dotnet pode executar scripts/plugins do projeto. Revise manifests e dependências.
- O executor local não é sandbox. Para código não confiável, use VM/contêiner descartável sem credenciais.
- stdout/stderr é incremental e limitado a 1.000.000 de caracteres combinados por processo; exceder o limite encerra o processo e falha a etapa. Isso não é quota geral de CPU, memória ou disco.
- Mascaramento de segredos é heurístico.
- Scanners Gitleaks, Trivy, Semgrep e OSV-Scanner estão disponíveis via pipeline.security. pipeline.delivery cria ZIP local; publicação remota e deploy não estão implementados. Cobertura consolidada, cache, paralelismo e isolamento de recursos do executor local continuam pendentes.
- GitHub App contém migrations/stores PostgreSQL, mas não há banco provisionado e operado em produção.

## Integrações de CI externas

Modelos iniciais: GitHub Actions (.github/workflows/ci.yml), GitLab CI (.gitlab-ci.yml), Azure Pipelines (azure-pipelines.yml), Jenkins (Jenkinsfile). Ajuste permissões, segredos e aprovações antes de produção. Consulte Docs/INTEGRATIONS.md.

## Distribuição e beta

O gate comercial da extensão VS Code está em Docs/COMMERCIAL_RELEASE_GATE.md e Docs/SOFTWARE_LICENSE_AND_IP_AUDIT.md. Status bloqueado até revisão das evidências. Componentes hosted são condicionais. O projeto ainda está em desenvolvimento e não deve ser usado em produção. Consulte DISTRIBUTION.md.

## Pipeline formats

- UPS Adapter Pipeline 1.0: Docs/UNIVERSAL_PIPELINE_SPEC_V1.md, Schemas/ups.schema.json, Docs/examples/ups-python.json.
- Universal Workflow Graph 1: Docs/WORKFLOW_GRAPH_V1.md, shared/contracts/workflow-graph.schema.json, Docs/examples/workflow-graph-python.json e Docs/WORKFLOW_GRAPH_INSPECTOR.md.

Os formatos são distintos e não intercambiáveis. Workflow Graph permanece analysis-only; PowerShell recebe UPS Adapter Pipeline 1.0.

## Desenvolvimento e organização

- Docs/DEVELOPMENT_BRANCH_MAP.md
- AGENTS.md
- CONTRIBUTING.md
- Docs/ENGINEERING_STANDARDS.md — ciclo de vida, controle de versões, testes, segurança e evidências.
- Docs/QUALITY_GATE_POLICY.md — estados e perfis de Quality Gate.
- Docs/DIAGNOSTICS_INTEGRATION.md — integração opcional e limites do Diagnostics.

## Documentação do produto e arquitetura

- Docs/PRODUCT_OVERVIEW.md
- Docs/TECH_STACK.md
- Docs/LANGUAGE_SUPPORT.md
- Docs/ARCHITECTURE_DIAGRAMS.md
- Docs/COMPETITIVE_ANALYSIS.md
- Docs/PROJECT_STATUS.md
- Docs/REQUIREMENTS_TRACEABILITY.md — requisitos, implementação, testes, riscos e evidências.
- Docs/ROADMAP.md
- Docs/ARCHITECTURE.md
- Docs/SECURITY_RISK_REGISTER.md

## Base de engenharia de privacidade

A criação e evolução seguem o baseline inspirado em https://github.com/goul4rt/lgpd-skills. Consulte AGENTS.md e Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md. Isso não constitui certificação nem parecer jurídico.

## Licença

MIT. Consulte LICENSE para os termos completos.
