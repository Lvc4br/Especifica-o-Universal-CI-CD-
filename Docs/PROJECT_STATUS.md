# Estado consolidado do projeto

Atualizado em 29 de novembro de 2026. As linhas anteriores registram marcos históricos; a atualização de arquitetura e nomenclatura está na PR #45.

## Cadeia de Pull Requests

Todas as PRs abaixo permanecem draft/abertas e não foram mescladas; preservar a ordem de dependência:

| PR | Escopo | Base / dependência | Situação conhecida |
|---|---|---|---|
| #1 | Fundação monorepo VS Code/GitHub App | `main` | Draft; revisar sobreposição com #2 |
| #2 | Arquitetura e modelo de produto | `main` | Draft |
| #3 | Adaptador VS Code | #2 | Draft |
| #4 | GitHub App / Check Run foundation | #3 | Draft |
| #5 | Estado de orquestração, dedupe e SHA | #4 | Draft; CI passou |
| #6 | Fundação PostgreSQL | #5 | Draft |
| #7 | Guia técnico/produto | cadeia anterior | Draft |
| #8 | Universal Pipeline Specification v1 | cadeia anterior | Draft |
| #9 | Validação runtime UPS | #8 | Draft |
| #10 | Execution Plan Generator | #9 | Draft |
| #11 | Estratégia comercial | cadeia anterior | Draft |
| #12 | Capability Resolution Engine | #10 | Draft |
| #13 | Roadmap, arquitetura, riscos e governança | cadeia anterior | Draft |
| #14 | Hardening do Capability Resolver | #13 / #12 | Draft; CI passou |
| #15 | Pipeline Intelligence Engine | #14 | Draft; CI passou |
| #16 | Policy & Trust Engine | #15 | Draft; CI passou |
| #17 | Protocolo de autorização/aprovação (design-only) | #16 | Draft |
| #18 | Dashboard visual VS Code 0.4.0 | #17 | Draft; Extension CI passou e VSIX publicado como artefato |
| #19 | Inspector do plano local no dashboard 0.5.0 | #18 | Draft; Extension CI e Monorepo CI passaram |
| #20 | Preview temporária GitHub Pages | #19 | Draft; preview separada, não é dependência da cadeia #21/#22 |
| #21 | Atualização automática do inspector quando o plano local muda; dashboard 0.6.0 | #19 | Draft; Monorepo CI e VS Code CI passaram |
| #22 | VS Code UPS Inspector com DAG visual interativo; extensão 0.8.0 | #21 | Draft; CI verde no SHA `15730be6`; VSIX publicado como artefato |
| #23 | Busca, rótulos de ondas e zoom do DAG; extensão 0.9.0 | #22 | Draft; Monorepo CI e VS Code Extension CI passaram |
| #24 | Verificação de integridade VSIX e checklist de smoke manual | #23 | Draft; CI verificada no último SHA da cadeia |
| #25 | Extension Development Host (F5) | #24 | Draft; Monorepo CI e VS Code Extension CI passaram no SHA `5f6afdbe` |
| #44 | Estratégia comercial, licenciamento e fronteiras comerciais | `main` | Draft; documentação estratégica, sem alteração de licença |
| #45 | Contratos compartilhados e separação UPS/Workflow Graph | #43 | Draft; renomeação de formatos, exemplos e contratos; Monorepo CI e VS Code Extension CI passaram no SHA `6bcdacb` |
| #46 | Catálogo versionado de adaptadores e geração de projeções | #45 | Draft; 45 IDs, gerador do schema/allowlist e teste de paridade; Monorepo CI e VS Code Extension CI passaram no SHA `f1f4c54` |
| #47 | Project Passport 1.0 — persistência local e privacidade | #46 | Draft; contrato, validador, histórico local e comando VS Code; Monorepo CI e VS Code Extension CI passaram no SHA `bf3d3d3` |
| #48 | Inspector nativo UPS Adapter Pipeline 1.0 | #47 | Draft; validador TypeScript, IDs gerados do catálogo e inspector VS Code; Monorepo CI e VS Code Extension CI passaram no SHA `83cac6f` |

## Marco em desenvolvimento — VS Code 0.9.0 (PR #23)

- DAG visual identifica cada onda explicitamente.
- Busca por nome ou ID destaca jobs correspondentes.
- Zoom ajustável entre 50% e 200%, com redefinição para 100%.
- Mantém seleção de jobs, diagnósticos, caminho crítico e limites de segurança da versão 0.8.0.
- Não altera o plano, não executa jobs e não contata runners.

## Marco validado — VS Code 0.8.0 (PR #22)

- Comando UPS Inspector seleciona explicitamente um JSON UPS v1.
- Reutiliza validação, geração plan-only e análise DAG dos contratos compartilhados.
- Abre relatório textual e DAG visual lado a lado.
- Dashboard principal inclui atalho direto para abrir o inspector UPS.
- DAG mostra jobs, dependências, ondas, paralelismo estrutural, caminho crítico e diagnósticos.
- Seleção de job mostra dependências, capabilities e steps; navegação por teclado.
- Webview com CSP restritiva, sem assets remotos, sem bridge de comandos e sem `innerHTML`.
- Limites: arquivo de 1 MB, 500 jobs, 100 steps por job e relatório de 100.000 caracteres.
- Schema e validator UPS alinham nomes/executáveis não vazios, IDs, unicidade de dependências/capabilities e limites de coleção.
- Fixture Python testada ponta a ponta: validação, geração plan-only e análise DAG; executáveis declarados não são iniciados.
- Não executa steps, não contata runners e não autoriza execução.

## Marco anterior — VS Code 0.7.0 (PR #22)

- Comando seleciona explicitamente um arquivo JSON UPS v1.
- Validação, geração de plano plan-only e análise DAG reutilizam `@universal-cicd/contracts`.
- Exibe ondas, dependências, ordem topológica, caminho crítico estrutural e diagnósticos no Output.
- Limites: arquivo de 1 MB, 500 jobs e relatório de 100.000 caracteres.
- Não executa steps, não contata runners e não autoriza execução.

## Marco validado — VS Code 0.6.0 (PR #21)

- O dashboard observa criação, alteração e remoção de `.cicd/plans/latest-plan.json`.
- Planos gerados externamente pela CLI atualizam o painel aberto sem refresh manual.
- Watcher e listeners são descartados quando o painel é fechado.
- A atualização continua somente leitura; não executa nem altera o plano.

## Marco anterior — VS Code 0.5.0

- O dashboard lê o plano real salvo em `.cicd/plans/latest-plan.json`.
- Exibe etapas, tecnologias, status e motivos, sem inventar dependências.
- O snapshot é limitado, validado e renderizado via `textContent`.
- O VSIX 0.5.0 foi empacotado e enviado como artefato do workflow.
- O motor PowerShell continua separado do VSIX e permanece como fonte da verdade.

## Validação CI confirmada

- PR #18: VS Code Extension CI concluído com sucesso; VSIX 0.4.0 disponível no run `45435093899`.
- PR #19: VS Code Extension CI concluído com sucesso no run `45436884442`; VSIX 0.5.0 disponível como artefato ID `14940124804`.
- PR #19: Monorepo CI concluído com sucesso no run `45436884497`, incluindo typecheck de todos os workspaces, testes de contratos, adaptador VS Code, GitHub App e build.

## Segurança e limites atuais

- Nenhum runner remoto executando código de PR está ativo.
- Check Run builder ainda não cria Check Runs reais.
- PostgreSQL é fundação no PR, não infraestrutura provisionada/conectada.
- O executor local não é sandbox.
- O protocolo de aprovação da PR #17 é design-only; não implementa identidade, tokens ou autorização.
- O dashboard 0.8.0 continua local e não simula GitHub, runners remotos, telemetria ou execuções em tempo real.
- PR #21: Monorepo CI e VS Code Extension CI passaram após correção da expectativa de versão no teste do manifesto.
- PR #22 / versão 0.7.0: Monorepo CI passou no run `45467318370`; VS Code Extension CI passou no run `45467317904`.
- PR #22 / versão 0.8.0: Monorepo CI passou no run [45482619607](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/45482619607); VS Code Extension CI passou no run [45482619269](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/45482619269), ambos no SHA `15730be697c84ac23d22a9e1537c9fc5301a9700`.
- VSIX `universal-cicd-vscode-0.8.0` foi empacotado com o runtime de `@universal-cicd/contracts` verificado no file list; artefato ID `14963600158`, expira em 8 de dezembro de 2026.
- Ajustes finais incluem descarte de listener ao fechar painel, atalho UPS no dashboard, paridade UPS schema/validator e verificação do runtime interno dentro do VSIX.
- PR #22: VSIX `universal-cicd-vscode-0.7.0` empacotado e publicado como artefato ID `14956240032` (expira em 8 de dezembro de 2026).
- PR #23 / versão 0.9.0: Monorepo CI run `45483236417` e VS Code Extension CI run `45483236308` passaram; VSIX artefato ID `14962716420`.
- Nenhuma PR desta cadeia foi mesclada em `main`.

## Equipe

- Luca: owner, arquitetura e implementação-base.
- Higor: gerenciamento, planejamento e validação.
- Arthur: design e experiência visual nas próximas etapas.

## Conclusão histórica da linha 0.9.x

O projeto avançou até um dashboard VS Code capaz de inspecionar planos locais e abrir um DAG visual UPS v1. A extensão 0.8.0 e a navegação 0.9.0 passaram pelos workflows de CI e geraram VSIX instaláveis como artefatos; ainda não são publicações no Marketplace nem produto pronto para produção. Continua sendo uma prévia em desenvolvimento por PRs empilhadas; não é produto pronto para produção. Revisão, integração ordenada, testes de segurança e validação com usuários continuam necessários.


## Qualidade de distribuição — verificação VSIX
- Verificador pós-empacotamento criado: ZIP íntegro, manifest identity/version, entrypoint e runtime de contratos.
- O workflow VS Code Extension CI executa a verificação antes de enviar artefato.
- Evidência final pendente de CI na PR #24.


## Instalação de release — checklist
- Criado `Docs/VSIX_RELEASE_SMOKE_CHECKLIST.md` para validação manual do candidato de release: instalação pelo VS Code, reload, Explorer, dashboard, inspector, logs e fixture inválida.
- Checklist diferencia verificação automatizada do pacote e smoke test GUI real; não declara instalação manual concluída.


## Marco de desenvolvimento local — PR #25

- `.vscode/launch.json` inicia um Extension Development Host com `--extensionDevelopmentPath`.
- Tarefas encadeadas compilam contracts e VS Code, fazem staging dos contracts runtime e preparam o launch.
- Documentação em `Docs/VSCODE_DEVELOPMENT_HOST.md` e README da extensão.
- CI do monorepo e VS Code Extension passou no SHA `5f6afdbe44ed49cf95001039bc3f6632d3e0489d`.
- Ainda não é confirmação de teste F5 em desktop real. PR draft, empilhada sobre #24.


## Atualização arquitetural — PR #45 (29/11/2026)

A PR #45 corrige a ambiguidade histórica de nomenclatura:
- **UPS Adapter Pipeline 1.0** permanece como formato de adaptadores do motor PowerShell, definido em `Schemas/ups.schema.json`.
- **Universal Workflow Graph 1** passa a nomear o contrato TypeScript de jobs/dependências/comandos declarados.
- O VS Code Graph Inspector lê Workflow Graph 1; o inspetor PowerShell continua lendo UPS Adapter Pipeline 1.0.
- Os exemplos e schemas agora são separados. Não existe conversão implícita nem execução de `run.executable`.
- CI da PR #45 passou no commit `6bcdacb1a85ba843c2fe94b56e9c8ba99a248cc0`: Monorepo CI run `46279112511` e VS Code Extension CI run `46279112496`. VSIX `universal-cicd-vscode-0.9.2`, artifact `15317103873`, SHA-256 `66faebf904a82d8a3693e3428c536955bf411f915a7de08966d11c4fad501ae1`. Testes manuais, Windows/macOS e auditoria de segurança continuam pendentes.
- A PR #45 permanece draft e não foi mesclada. Nenhuma publicação no Marketplace ocorreu.


## Catálogo de adaptadores — PR #46

A PR #46 adiciona o catálogo versionado dos 45 IDs de adaptadores do UPS Adapter Pipeline 1.0. O catálogo é a fonte de verdade para IDs e metadados; um gerador atualiza o enum do JSON Schema e a allowlist PowerShell. O registry continua definindo os executáveis e argumentos reais.

- Comandos de desenvolvimento: `npm run adapters:generate` e `npm run adapters:check`.
- Teste de contratos executa o modo `--check`, comparando catálogo, schema, allowlist e registry.
- A maturidade é explicitamente `not-universally-validated`; nenhum adaptador recebe garantia universal.
- Execução local permanece dependente de aprovação e desabilitada por padrão.
- CI PR #46: Monorepo run `46279698178` e VS Code Extension run `46279698207` passaram no SHA `f1f4c542e8ea57396647d126b14d7397316ef209`. VSIX artifact `15317242304`, SHA-256 `8761b07fc909c2b6edc04acec708e56aca85559fafed7a66fdc047cedcc0abeb`.\n- PR #46 está draft e empilhada sobre #45; não mesclada.


| #49 | Execução UPS com aprovação explícita | #48 | Draft; simulação padrão, executor allowlisted, ordem de dependências e relatórios; ambos CIs passaram no SHA `0637765` |\n| #50 | Aprovação contextual VS Code para execução UPS | #49 | Draft; modal, prévia de adaptadores e hash SHA-256 vinculado à aprovação; ambos CIs passaram no SHA `c3245a0` |\n\n## Project Passport local — PR #47

A PR #47 inicia o Project Passport 1.0 com armazenamento local no `workspaceState` do VS Code:
- Registra tecnologias, evidências relativas, CI, gerenciador de pacotes, nomes de scripts, plano atual e revisões.
- Usa fingerprint SHA-256 do workspace; não grava o caminho absoluto.
- Não persiste conteúdo-fonte, comandos declarados, variáveis de ambiente ou segredos.
- Não cria arquivos no projeto e não usa banco, login, backend, nuvem ou sincronização.
- A visualização está disponível pelo comando `Universal CI/CD: Ver Project Passport (local)`.
- CI verde no SHA `bf3d3d3616b04c3ef05f595d6181a9dbdf66ab7c`: Monorepo run `46280358995` e VS Code Extension run `46280358880`. VSIX artifact `15317319106`, SHA-256 `48c84622e8e10b3310b0a20cb959dbd7b686a5ff996213f30bc784ba3d83f0e2`.\n- A PR permanece draft, empilhada sobre #46; validação manual do Extension Development Host continua pendente.


## Inspector nativo UPS Adapter Pipeline 1.0 — PR #48

A PR #48 adiciona validação local do formato UPS Adapter Pipeline 1.0 sem exigir PowerShell para inspecionar:
- Validador TypeScript consome os IDs gerados do catálogo.
- Verifica estrutura, adaptadores permitidos, dependências, ciclos, diretórios relativos e timeouts.
- Comando VS Code abre um arquivo local limitado a 1 MB, rejeita symlinks e mostra o relatório.
- Nenhum processo, adaptador, script ou ferramenta é iniciado pela inspeção.\n- CI verde no SHA `83cac6f9d2199a369440f278bf2b74c049cd507a`: Monorepo run `46280957904`, VS Code Extension run `46280957924`. VSIX artifact `15317782273`, SHA-256 `acc6c06b8441292246c43a47bb722047eb19f4155486869fe5d13d4b2b8b5048`.
- O motor PowerShell permanece responsável pela execução aprovada.


## Execução UPS com aprovação explícita — PR #49

A PR #49 conecta UPS Adapter Pipeline 1.0 ao executor PowerShell:
- `run-ups` simula por padrão; sem `-Approve`, não inicia ferramentas nem cria relatório de execução.
- Com aprovação explícita, executa somente adaptadores allowlisted, em ordem de dependências.
- Falhas, timeouts e ferramentas indisponíveis bloqueiam dependentes; etapas independentes podem continuar.
- Diretórios de trabalho são resolvidos fisicamente e permanecem dentro da raiz do projeto.
- Relatórios são salvos em `.cicd/reports`.
- Monorepo CI e VS Code Extension CI passaram no SHA `06377655fa72baa14112598b73249777e37f3b8e`.
- A confirmação contextual na UI VS Code ainda será implementada; a aprovação nesta PR é via CLI `-Approve`.


## Aprovação contextual de execução — PR #50

A PR #50 conecta a execução UPS à interface do VS Code:
- O usuário seleciona o arquivo e vê as etapas, IDs dos adaptadores e ferramentas registradas.
- A extensão exige arquivo local regular, até 1 MB, sem symlink e dentro da raiz física do workspace.
- A confirmação é modal e descreve os riscos de executar código local sem sandbox.
- A aprovação é vinculada ao SHA-256 exato do arquivo; a extensão e o motor PowerShell verificam que o conteúdo não mudou após a revisão.
- Cancelar ou fechar a confirmação não inicia execução.


### Validação da PR #50

No commit `c3245a007d313afea251c31af9b21be3826bedaa`:
- VS Code Extension CI run `46283284090`: sucesso.
- Monorepo CI run `46283284091`: sucesso, incluindo PowerShell smoke test e build.
- VSIX `universal-cicd-vscode-0.9.2`, artifact `15319046054`, SHA-256 `71885877e63738c68d1eb63f77a92d143d3d019a8e57dcd79ce20a48b45325b0`.
- O smoke test confirma simulação sem aprovação, execução com adaptadores de teste, ordem de dependências, bloqueio após falha, hash do relatório e rejeição de arquivo alterado após aprovação.

A validação é automatizada. O teste manual do modal e da execução pelo Extension Development Host continua pendente.
