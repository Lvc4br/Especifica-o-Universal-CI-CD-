# Matriz de rastreabilidade de requisitos e evidências

**Atualizado em:** 22/12/2026  
**Baseline de código:** `caf6453e55d89f96448fe41562e8003f9bfc7c40`  
**PR:** [#127 — Draft](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/pull/127)  
**Finalidade:** relacionar intenção de produto, implementação, evidência de teste e lacunas. Esta matriz não é certificação nem aprovação de release.

## Estados

- **IMPLEMENTADO / CI VERDE:** existe implementação e os checks referenciados passaram no commit indicado.
- **IMPLEMENTADO / VALIDAÇÃO PARCIAL:** há código, mas cobertura real/plataformas/casos de uso ainda são incompletos.
- **DOCUMENTADO / NÃO IMPLEMENTADO:** arquitetura ou regra escrita sem integração funcional.
- **PENDENTE / BLOQUEADOR:** necessário antes do marco de release indicado.
- **CONDICIONAL:** só é obrigatório se a oferta incluir o componente remoto/hosted.

## Matriz

| ID | Requisito / resultado esperado | Implementação ou localização | Evidência disponível | Estado e lacuna |
|---|---|---|---|---|
| RQ-001 | Extensão VS Code instalável e empacotada | `integrations/vscode/`, manifesto 0.9.2, scripts de empacotamento | VS Code Extension CI `51077482729`: pacote VSIX e verificador de integridade | **IMPLEMENTADO / CI VERDE**; instalação GUI limpa, upgrade e uninstall manuais pendentes |
| RQ-002 | Painel, dashboard e inspeção local de planos/DAG | `integrations/vscode/`, shared contracts, inspector | Testes da extensão Ubuntu/Windows no run `51077482729` | **IMPLEMENTADO / CI VERDE**; UX, acessibilidade e teste manual ainda pendentes |
| RQ-003 | CLI/engine local com execução aprovada | `cicd.ps1`, `Core/`, `Modules/` | Monorepo CI `51077483052`; smoke PowerShell Ubuntu/Windows | **IMPLEMENTADO / CI VERDE**; aprovação explícita não é sandbox |
| RQ-004 | Detecção, planejamento e execução de adaptadores | catálogo e módulos de adaptadores | Fixtures reais de Python, JavaScript, Go, Rust, .NET e Maven em CI | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; outros ecossistemas e fixtures Windows/Gradle precisam de validação |
| RQ-005 | Universal Quality Engine e comando `lint` | catálogo de capabilities, comando lint, produtores Ruff/RuboCop/Stylelint | Testes do monorepo e contratos | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; parsers/diagnósticos nativos dos demais adaptadores ainda pendentes |
| RQ-006 | Diagnósticos normalizados e Quality Gate fail-closed | contratos/schema, avaliador, supressões, isolamento por RunId | Testes de contrato e integração no monorepo | **IMPLEMENTADO / CI VERDE**; ampliar produtores e evidências por capability |
| RQ-007 | Bloquear entrega quando Quality Gate falhar | integração do gate ao executor local e geração de artefatos | Fixtures de integração e testes no monorepo | **IMPLEMENTADO / CI VERDE**; publicação remota não é parte da entrega local |
| RQ-008 | Histórico e relatórios de execução | histórico JSON, exportação HTML/Markdown e dashboard | Testes da extensão e monorepo | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; tendências/cobertura consolidada pendentes |
| RQ-009 | Controles de processo e saída limitada | limites de stdout/stderr, timeout, cancelamento e encerramento best-effort | Smoke PowerShell Windows/Ubuntu no run `51077483052` | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; não há quotas completas CPU/memória/disco nem contenção de processos escapados |
| RQ-010 | Auditoria de estrutura segura e somente leitura | auditor estrutural, regras declarativas e limites | Testes de contrato/integridade no monorepo | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; não é análise semântica geral de arquitetura |
| RQ-011 | Segurança da extensão e do pipeline | aprovação, allowlists, CSP, validação de caminhos, redaction heurística, scanners | CI, testes e `Docs/SECURITY_RISK_REGISTER.md` | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; threat model, testes adversariais e revisão independente pendentes |
| RQ-012 | Padrão de engenharia, versionamento e qualidade | `AGENTS.md`, `CONTRIBUTING.md`, `Docs/ENGINEERING_STANDARDS.md`, `Docs/QUALITY_GATE_POLICY.md` | CI dos workflows no HEAD indicado | **DOCUMENTADO / PARCIALMENTE AUTOMATIZADO**; documentação não comprova certificação ISO/NIST/OWASP |
| RQ-013 | Privacidade e LGPD by design | `Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md`, políticas e risk register | revisão documental e checks de CI | **DOCUMENTADO / VALIDAÇÃO PENDENTE**; inventário real de dados/telemetria e revisão jurídica ainda necessários |
| RQ-014 | Distribuição rastreável e SBOM do VSIX | workflow VS Code, verificador de VSIX, gerador CycloneDX | Run `51077482729` gera VSIX, SBOM e npm audit | **IMPLEMENTADO / CI VERDE**; npm audit do artefato registra 0 advisories conhecidos; SBOM CycloneDX 1.6 tem 110 arquivos SHA-256 + biblioteca bundled. `shared/contracts/package.json` não declara licença e o SBOM não inferiu a MIT do LICENSE raiz para o componente bundled; confirmar escopo da licença e titularidade das contribuições, revisão de notices permanece bloqueadora |
| RQ-015 | Integração opcional com Diagnostics | `Docs/DIAGNOSTICS_INTEGRATION.md` | Auditoria documental do upstream em 22/12 | **DOCUMENTADO / NÃO IMPLEMENTADO**; ABI experimental, IPC v3 não implementado, sem LICENSE no upstream observado; exigir autorização/licença e testes antes de código |
| RQ-016 | GitHub App e worker com autenticação, leases e grants | `integrations/github-app/`, migrations e módulos worker | Testes GitHub App no Monorepo CI com PostgreSQL 16 | **IMPLEMENTADO / VALIDAÇÃO PARCIAL**; composição/registro de runtime e operação hosted ainda pendentes |
| RQ-017 | Runner remoto efêmero isolado e checkout exact-SHA | provider/SDK Vercel Sandbox, resolver e runner em código | testes unitários/integração locais no workspace | **CONDICIONAL / NÃO OPERACIONAL EM PRODUÇÃO**; deploy real, imagem publicada, E2E externa, isolamento adversarial e limpeza pendentes |
| RQ-018 | GitHub Checks para Quality Gate | publisher/outbox e composição Probot em código | testes automatizados no workspace | **CONDICIONAL / VALIDAÇÃO PENDENTE**; wiring operacional, permissão `Checks: write` e teste real exigem revisão/autorização |
| RQ-019 | Aprovação comercial e lançamento | `Docs/COMMERCIAL_RELEASE_GATE.md`, `Docs/SOFTWARE_LICENSE_AND_IP_AUDIT.md` | artefatos CI existem, checklist ainda aberto | **PENDENTE / BLOQUEADOR**; titularidade, licenças, privacidade, instalação limpa, compatibilidade, suporte e decisão humana |
| RQ-020 | Merge e release versionada | PR #127 e cadeia de branches empilhadas | PR aberta Draft; HEAD e CI documentados | **PENDENTE / NÃO AUTORIZADO**; revisar ordem/dependências da cadeia; não mesclar nem publicar sem autorização expressa |

## Evidências CI do baseline

- [Monorepo CI — run 51077483052](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51077483052): typecheck/build/testes de contratos, adaptador VS Code, GitHub App com PostgreSQL 16 e smoke PowerShell Ubuntu/Windows.
- [VS Code Extension CI — run 51077482729](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51077482729): testes Ubuntu/Windows, audit npm de produção, staging dos contratos, empacotamento VSIX, integridade e SBOM CycloneDX.
- Artefatos do run VS Code: `universal-cicd-vscode-0.9.2`, `universal-cicd-vscode-vsix-sbom` e `universal-cicd-vscode-npm-audit`.

## Critérios para fechar esta matriz

1. Cada requisito deve apontar para um teste reproduzível ou justificativa explícita de não aplicabilidade.
2. A evidência deve registrar commit SHA, versão do pacote, ambiente e resultado.
3. Testes automatizados, revisão manual e evidência de operação real são categorias distintas; não substituir uma pela outra.
4. Requisitos condicionais só podem ser marcados N/A com escopo comercial documentado.
5. Alterar estado para concluído exige atualizar implementação, teste, documentação e risco correspondente.
6. A matriz deve ser revisada antes de beta, Marketplace, venda ou ativação de serviços hosted.
