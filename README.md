# Universal CI/CD

Orquestrador modular de CI/CD para projetos de diferentes linguagens. Núcleo PowerShell 7.2+, multiplataforma, com detecção, planejamento, execução aprovada, timeout, captura de saída e relatórios JSON.

**Estado atual (13/12/2026):** desenvolvimento ativo; motor PowerShell `0.5.0-dev`, extensão VS Code `0.9.2` e GitHub App/worker em integração. O fluxo de runner JSON e Quality Gate host-side tem 417 testes GitHub App aprovados e smoke PowerShell/build verdes no HEAD `8d13e32`; o script de build também executa um smoke offline do entrypoint quando rodado em um host com Docker. Ainda não é uma release V1.0.0 nem um executor remoto pronto para beta externo/produção: não houve Docker build real nesta sessão, imagem runner publicada, sandbox Vercel real, PostgreSQL hospedado ou E2E com PR externa. Consulte o [relatório técnico de estado](Docs/PROJECT_STATUS_2026-12-12.md), a [matriz de lacunas operacionais](Docs/V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md), o [roadmap](Docs/ROADMAP.md) e a matriz em `Docs/ADAPTERS.md`. A maturidade varia por ecossistema; adaptador implementado não significa suporte validado.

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

Se `-ProjectPath` for omitido, o diretório de trabalho atual será usado. Sem `-Approve`, a execução é apenas simulada. Relatórios ficam no projeto-alvo em `.cicd/reports/`.

## Adaptadores iniciais
| Ecossistema | Check | Teste | Build |
|---|---|---|---|
| Python | Ruff | pytest | `python -m build` (quando `pyproject.toml` declara `[build-system]`) |
| JavaScript/TypeScript | `npm run lint` (se declarado) | `npm test` (se declarado) | `npm run build` (se declarado) |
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
| Dart | dart analyze | dart test | dart compile (quando há bin/main.dart) |
| HTML | HTMLHint | — | — |
| CSS | Stylelint | — | — |
| SQL | SQLFluff | — | — |

Scripts npm ausentes são marcados como `NOT_APPLICABLE`; eles nunca são tratados como comandos executados com sucesso. O build Python só é planejado para pacotes com seção `[build-system]` no `pyproject.toml`. Ferramentas devem estar instaladas no PATH. Java exige `pom.xml` ou `build.gradle(.kts)`. A descoberta e execução de projetos em workspaces/monorepos está disponível por `discover-projects` e `run-workspaces`. Wrappers `mvnw`/`gradlew` e seleção de soluções .NET específicas ainda precisam de suporte dedicado.

## Segurança e limites
- Detecção e planejamento não executam código.
- Aprovar npm, Maven, Gradle, Cargo, Go ou dotnet pode executar scripts/plugins do projeto. Revise manifests e dependências.
- O executor não é sandbox. Para código não confiável, use VM/contêiner descartável sem credenciais. O ZIP local exclui diretórios comuns de dependências, caches e nomes de arquivos de credenciais/segredos; revise o conteúdo antes de distribuir.
- A captura de `stdout` e `stderr` no executor local é incremental e limitada a 1.000.000 de caracteres combinados por processo; ao exceder o limite, o processo é encerrado e a etapa falha. Esse limite controla a memória da saída capturada, mas não é uma quota geral de CPU, memória ou disco.
- Mascaramento de segredos é heurístico.
- Scanners Gitleaks, Trivy, Semgrep e OSV-Scanner estão disponíveis via `pipeline.security`. `pipeline.delivery` cria um pacote ZIP local do código-fonte; publicação remota e deploy ainda não estão implementados. Cobertura consolidada, cache, paralelismo e isolamento de recursos do executor local continuam pendentes. A integração GitHub App contém migrations e stores PostgreSQL, mas ainda não há banco provisionado e operado em produção.


## Integrações de CI externas

Modelos iniciais:
- GitHub Actions: `.github/workflows/ci.yml`
- GitLab CI: `.gitlab-ci.yml`
- Azure Pipelines: `azure-pipelines.yml`
- Jenkins: `Jenkinsfile`

Os modelos pressupõem PowerShell 7 e executam o pipeline com aprovação no próprio runner. Ajuste permissões, segredos, ambientes e regras de aprovação conforme a política da organização antes de usar em produção. Consulte [Docs/INTEGRATIONS.md](Docs/INTEGRATIONS.md).


## Distribuição e beta

**Gate comercial da extensão VS Code:** antes de vender ou publicar comercialmente, consulte [Docs/COMMERCIAL_RELEASE_GATE.md](Docs/COMMERCIAL_RELEASE_GATE.md) e [auditoria de licença e titularidade](Docs/SOFTWARE_LICENSE_AND_IP_AUDIT.md). O status é bloqueado até que as evidências aplicáveis sejam revisadas; critérios de SaaS/runner remoto são condicionais e não definem a extensão local.

O projeto está em desenvolvimento e ainda não deve ser usado em produção. A PR #127 permanece Draft; a CI da extensão deve terminar e o fluxo remoto ainda não foi implantado. Consulte o relatório de estado antes de interpretar artefatos de avaliação. Consulte [DISTRIBUTION.md](DISTRIBUTION.md) para requisitos, instalação de avaliação, segurança, feedback e critérios para uma futura beta. Releases empacotadas são artefatos de avaliação, não uma declaração de estabilidade.


## Pipeline formats

- **UPS Adapter Pipeline 1.0** — formato canônico do motor PowerShell, com adaptadores permitidos: [contrato](Docs/UNIVERSAL_PIPELINE_SPEC_V1.md), [JSON Schema](Schemas/ups.schema.json), [exemplo](Docs/examples/ups-python.json).
- **Universal Workflow Graph 1** — grafo declarativo TypeScript para análise e planejamento, sem autorização de execução: [contrato](Docs/WORKFLOW_GRAPH_V1.md), [JSON Schema](shared/contracts/workflow-graph.schema.json), [exemplo](Docs/examples/workflow-graph-python.json), [inspector VS Code](Docs/WORKFLOW_GRAPH_INSPECTOR.md).

Os formatos são intencionalmente distintos e não são intercambiáveis. Não existe conversão implícita entre comandos declarados e IDs de adaptadores. O Workflow Graph permanece analysis-only; o motor PowerShell continua recebendo apenas UPS Adapter Pipeline 1.0.

- [Matriz de fixtures e validação](Docs/VALIDATION_FIXTURE_MATRIX.md)

## Licença

Este projeto é distribuído sob a licença [MIT](LICENSE). Consulte o arquivo `LICENSE` para os termos completos.


## Desenvolvimento e organização

- [Mapa de branches e Pull Requests](Docs/DEVELOPMENT_BRANCH_MAP.md)
- [Regras para agentes e colaboradores](AGENTS.md)

## Documentação do produto e arquitetura

- [Visão geral do produto](Docs/PRODUCT_OVERVIEW.md)
- [Stack técnica](Docs/TECH_STACK.md)
- [Matriz de linguagens e ecossistemas](Docs/LANGUAGE_SUPPORT.md)
- [Diagramas de arquitetura](Docs/ARCHITECTURE_DIAGRAMS.md)
- [Análise competitiva e mercado](Docs/COMPETITIVE_ANALYSIS.md)
- [Relatório técnico atual (11/12/2026)](Docs/PROJECT_STATUS_2026-12-11.md)
- [Histórico de estado do projeto](Docs/PROJECT_STATUS.md)
- [Roadmap](Docs/ROADMAP.md)
- [Arquitetura do motor](Docs/ARCHITECTURE.md)

> A matriz de linguagens representa adaptadores em diferentes níveis de maturidade. Adaptador implementado não equivale a suporte validado em todos os projetos.


## Base de engenharia de privacidade (regra do projeto)

A criação e evolução do Universal CI/CD seguem um baseline obrigatório de privacy-by-design inspirado no [goul4rt/lgpd-skills](https://github.com/goul4rt/lgpd-skills). A regra se aplica a agentes e colaboradores; os critérios, gatilhos de revisão, evidências e limites de conformidade estão em [AGENTS.md](AGENTS.md) e [Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md](Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md). Isso não constitui certificação nem parecer jurídico.
