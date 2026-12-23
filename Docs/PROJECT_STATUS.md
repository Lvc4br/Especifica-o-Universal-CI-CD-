# Estado consolidado do projeto

> **Snapshot atualizado em 23 de dezembro de 2026.** Produto principal: extensão VS Code com motor local PowerShell; GitHub App/worker/runner são componentes auxiliares condicionais, não pré-requisitos para distribuir a extensão local.
>
> **Estado da branch:** PR #127 permanece aberta e em Draft, com base empilhada `feat/docker-node-sandbox-image-build-v1`. HEAD validado: `e55bb422c4ffb3989ca1f91b5c89fbea6b867b38`. Não foi mesclada; `main` permanece em `ff1fcd89595014090e98b55d3b1d8e347daeb764`; nenhuma publicação no Marketplace foi feita.
>
> **Última validação de CI:** VS Code Extension CI [#1764](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51384658008) e Monorepo CI [#1923](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51384657838) concluíram com sucesso no HEAD acima. A extensão passou typecheck, build/testes em Ubuntu e Windows, empacotamento e verificação de integridade VSIX, auditoria npm de dependências de produção e smoke de instalação/desinstalação/reinstalação em perfil isolado. O smoke confirmou a desinstalação consultando `--list-extensions --show-versions`, sem depender da remoção física imediata da pasta. Monorepo: typecheck de todos os workspaces, testes de contratos, adapter VS Code, GitHub App, smoke PowerShell em Ubuntu/Windows e build geral passaram. O teste do gerador SBOM foi executado e passou no job Ubuntu; foi intencionalmente ignorado no job Windows pela condição do workflow. Isso comprova os checks automatizados indicados, não testes manuais de GUI/Extension Host, upgrade entre versões, publicação, execução remota ou aprovação comercial.
>
> **Artefatos do VS Code Extension CI #1764:** VSIX `universal-cicd-vscode-0.9.2`, artifact ID `17684423590` (retenção de 14 dias); SBOM CycloneDX, ID `17684189116`; inventário THIRD_PARTY_NOTICES, ID `17685825132`; npm production audit, ID `17685495385`. Artefatos temporários do workflow, não uma release publicada.
>
> **Prontidão comercial:** BLOQUEADA. E0 continua bloqueado por titularidade/IP, direitos de contribuições e licença declarada/confirmada para `@universal-cicd/contracts@0.1.0`; SBOM e inventário automatizados não substituem revisão de direitos ou jurídica. Permanecem pendentes privacidade/telemetria, threat model e testes adversariais, atualização entre versões, UX/acessibilidade, matriz de compatibilidade, suporte, disclosure e decisão formal de release.
>
> **Licenças — achado pendente:** `shared/contracts/package.json` ainda não declara `license`. Não inferir MIT da licença da raiz ou do manifesto da extensão sem confirmar a titularidade e o escopo das contribuições do pacote compartilhado. A geração de SBOM/notices identifica a ausência; ela não resolve a autorização de distribuição.
>
> **Diagnostics:** o upstream `Lvc4br/Diagnostics` ainda não está integrado. A integração permanece proposta, opt-in e bloqueada por auditoria de ABI, licença, compatibilidade e testes de falha.
>
> **Limite do executor local:** aprovação explícita não é sandbox. Código de projeto, scripts, plugins e dependências executados podem acessar recursos do usuário conforme as permissões do host. Limites de saída e encerramento best-effort de processos não substituem isolamento nem quotas completas de CPU/memória/disco.
>
> Consulte [lacunas operacionais](./V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md), [roadmap](./ROADMAP.md), [gate comercial](./COMMERCIAL_RELEASE_GATE.md), [auditoria de licença/IP](./SOFTWARE_LICENSE_AND_IP_AUDIT.md), [riscos](./SECURITY_RISK_REGISTER.md), [integração Diagnostics](./DIAGNOSTICS_INTEGRATION.md) e [matriz de rastreabilidade](./REQUIREMENTS_TRACEABILITY.md).

> As seções abaixo são registros históricos e não substituem este snapshot.


Histórico de marcos até 29 de novembro de 2026. A atualização arquitetural e de nomenclatura está registrada na PR #45.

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

## Segurança e limites registrados no histórico anterior (não usar como snapshot atual)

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


## Estado atual consolidado — 11/12/2026 (PR #127)

- Relatório técnico consolidado: [PROJECT_STATUS_2026-12-11.md](./PROJECT_STATUS_2026-12-11.md).
- Commit validado: `df3e13746b6b38379ab99818d012c9f30556e90b`.
- Monorepo CI run [48837644705](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/48837644705): **success** — typecheck, testes de contratos/adaptadores/GitHub App, Smoke PowerShell e build.
- VS Code Extension CI run [48837644688](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/48837644688): **success** — testes Ubuntu/Windows e validação/empacotamento VSIX.
- PR #127 permanece aberta e Draft; nenhuma alteração foi integrada em `main`.
- A aprovação de CI não significa instalação GUI manual, publicação Marketplace/GHCR, worker/sandbox provisionado ou fluxo E2E de produção.
- **V1.0.0 continua não aprovada** até cumprir os bloqueadores operacionais e de segurança descritos no relatório.


## Governança de integração — auditoria 11/12/2026

A primeira página da API de PRs abertas retornou 100 registros (limite da página): 98 Draft e 93 com base em outra branch. A PR #127 está empilhada sobre a branch da PR #99. O total de PRs abertas pode ser maior que 100.

Isso cria risco de integração: CI verde em uma PR não equivale à validação da cadeia completa. A release exige inventário das dependências, integração ordenada por blocos, revisão de conflitos e CI em cada etapa. Nenhum merge ou alteração em `main` foi autorizado por esta auditoria. Consulte a seção 10 de [PROJECT_STATUS_2026-12-11.md](./PROJECT_STATUS_2026-12-11.md).


## Desenvolvimento de adaptadores — 11/12/2026

A PR #127 adicionou validação estrita e resolução segura dos marcadores `fileExists` no catálogo de adaptadores. Caminhos não portáveis, traversal e marcadores em symlink/junction são rejeitados. Smoke cobre seleção Maven, fallback Gradle e symlink. Schema, `Docs/ADAPTERS.md` e changelog estão sincronizados. Evidência e limitações no [relatório técnico](./PROJECT_STATUS_2026-12-11.md), seção 11.

CI do commit de código `36c23d3` ainda estava em execução na última consulta; não tratar como aprovado até concluir os dois workflows. PR #127 permanece Draft; V1.0.0 não aprovada.


## Validação e dependências — atualização 11/12/2026

HEAD validado `d14ca6421cb6665b31f52e2a7a464057bda99fd7`: 4/4 checks verdes (Monorepo CI e VS Code Extension CI: Ubuntu, Windows e VSIX). Consulte [relatório técnico, seção 12](./PROJECT_STATUS_2026-12-11.md).

Cadeia de dependência da PR #127: #69 → #71 → #72 → #74 → #75 → #77 → #79 → #80 → #83 → #88 → #90 → #91 → #95 → #99 → #127. Todas observadas abertas/Draft e ainda não integradas à `main`. A sequência exige revisão e integração ordenada, com CI em cada etapa. CI verde no HEAD não comprova implantação ou E2E operacional; V1.0.0 segue não aprovada.


## Testes do Schema e CI atual — 11/12/2026

O Smoke agora valida a expressão de caminho do JSON Schema de adaptadores com exemplos seguros e maliciosos. Commit de implementação dos testes: `2b5dee7`. HEAD `d94ee6c`: Monorepo CI e VS Code Extension CI concluídos com sucesso (4/4 checks). Ver relatório técnico, seção 13. A cadeia de PRs continua não integrada; V1.0.0 não aprovada.


## Cobertura de links multiplataforma

Smoke agora valida rejeição de symlink no Unix e directory junction no Windows para marcadores do catálogo de adaptadores. Commit `0e29964`; evidência/limitação na seção 14 do relatório técnico. CI do novo HEAD ainda precisa concluir para aprovação.


Nota de validação: o Smoke PowerShell atual roda apenas em `ubuntu-latest`; o job Windows da extensão não executa `Tests/Smoke.ps1`. Assim, a regressão de junction Windows está escrita, mas ainda requer execução dedicada em Windows. Não foi alterado workflow nem permissão.


## Raiz do projeto protegida na seleção de adaptadores

A resolução de variantes rejeita agora também uma raiz de projeto que seja symlink/junction, além de rejeitar links nos componentes do marcador. Implementação `90bfe39`, teste multiplataforma `ff3e666`, changelog `258d437`, relatório técnico seção 15. CI dos novos commits pendente; o job Windows atual não executa Smoke PowerShell.


## Grafo de integração ampliado

Auditoria da cadeia ancestral da PR #127: #30 → #31 → #32 → #36 → #39 → #40 → #41 → #42 → #43 → #45 → #52 → #54 → #55 → #56 → #57 → #58 → #59 → #60 → #69 → #71 → #72 → #74 → #75 → #77 → #79 → #80 → #83 → #88 → #90 → #91 → #95 → #99 → #127. Ramos paralelos: #46 e #51 sobre a base da #45; #53 sobre a base da #43; #61 sobre a base da #60. Todas observadas abertas/Draft. Nenhum merge autorizado ou executado. Ver seção 16 do relatório completo. Prioridade: integração ordenada por blocos, sem novas micro-PRs desnecessárias.


## Inventário global de PRs (11/12/2026)

Auditoria paginada completa: 120 PRs abertas; 118 Draft; 2 não Draft; 9 destinadas diretamente a `main`; 111 destinadas a branches intermediárias; 105 branches-base distintas. O backlog exige integração por subsistemas e bases comuns. Ver seção 17 do relatório completo.


## PRs destinadas à main

Nove PRs abertas apontam diretamente para `main`: #129 e #128 (não Draft); #44, #38, #37, #34, #33, #2 e #1 (Draft). Nenhuma foi integrada nesta operação. Detalhes e recomendação de sequência: seção 18 do relatório.


CI do snapshot `b9abfd562cd34c174fb3422c2ba0e450f751c486`: quatro checks concluídos com sucesso (testes VS Code Ubuntu/Windows, empacotamento VSIX e typecheck/build/testes de integração do monorepo). Isso não equivale a release V1.0.0 nem valida operação remota em produção. Relatório detalhado: `Docs/PROJECT_STATUS_2026-12-11.md`, seção 19.


## Atualização de CI — 12/12/2026

- PR #127, HEAD `db6c65797c332e365d977020dd3fd64c9e72376b`: 4/4 checks verdes (VS Code Ubuntu/Windows, pacote VSIX, monorepo typecheck/build/integration).
- PR #129, HEAD `9d1038259d3633f83d7b088186896c0e897ab149`: 8/8 checks verdes (PowerShell Smoke Ubuntu/Windows e seis integrações de pipeline).
- Ambas continuam abertas; #127 Draft, #129 não Draft. Nenhuma mesclada.
- CI verde não equivale a V1.0.0: GitHub App/worker remotos, sandbox, imagem distribuída e E2E de produção ainda precisam ser operacionalizados e comprovados.

Relatório detalhado: [PROJECT_STATUS_2026-12-11.md](PROJECT_STATUS_2026-12-11.md), seção 20.


## Atualização de entrega — 12/12/2026

- Plano de aceleração para 31/12/2026: `Docs/RELEASE_PLAN_2026-12-31.md`.
- PR #127 HEAD `21303470d1fb15a57d98064dea7b77772edfb092`: 4/4 checks verdes; aberta/Draft, sem merge.
- PR #129 HEAD `9d1038259d3633f83d7b088186896c0e897ab149`: 8/8 checks verdes; aberta, sem merge.
- PRs fundacionais #1 e #2 continuam abertas/Draft. Integração ordenada, GitHub App/worker remotos, runner publicado, sandbox e E2E continuam bloqueando V1.0.0.
- GHCR e workflow de publicação exigem autorização explícita. O prazo 31/12 é alvo agressivo, não garantia.

Detalhes em `PROJECT_STATUS_2026-12-11.md`, seções 20–21.


## Auditoria de integração — 12/12/2026 (atualização)

- PR #2 é evolução direta da #1 (4 commits à frente, 0 atrás); contém a fundação monorepo e acrescenta arquitetura de produto, modelo Freemium e plano técnico. Não integrar as duas como entregas independentes.
- O branch da PR #127 já contém os arquivos da fundação, VS Code, GitHub App, contratos compartilhados e documentação estratégica; evitar duplicação.
- CI confirmado no HEAD atual: #127 **4/4 checks verdes**; #129 **8/8 checks verdes**. Ambas permanecem abertas; sem merge.
- Próxima prioridade: auditoria de contratos e testes de integração do fluxo GitHub App → dispatcher → worker → runner. GHCR/workflow de publicação segue bloqueado até autorização explícita.
- Relatório detalhado: [PROJECT_STATUS_2026-12-11.md](PROJECT_STATUS_2026-12-11.md), seção 22.


## Prontidão operacional V1.0.0 — 12/12/2026

- Auditoria detalhada: [V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md](V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md).
- Principal bloqueio: composição de produção ainda não conecta Probot + PostgreSQL + publisher + dispatcher + worker + sandbox + artefato Quality Gate em um fluxo E2E. Os módulos existem, mas são majoritariamente adapters/contratos injetáveis.
- Runner remoto ainda depende de imagem, toolchain/dependências reproduzíveis, credenciais reais e validação de VM/cleanup. Execução remota permanece desabilitada.
- Nenhuma permissão/workflow/secret/publicação alterada; sem merge.


## Relatório consolidado — 12/12/2026

Relatório completo atualizado: [PROJECT_STATUS_2026-12-12.md](PROJECT_STATUS_2026-12-12.md).

- PR #127 permanece aberta/Draft e sem merge; HEAD auditado 94aed54e84a792cb54058897ee7bcb8eefebf8cb.
- Os quatro checks do HEAD estavam queued na consulta (Monorepo CI 49027798636; VS Code Extension CI 49027798523). Não registrar como aprovados.
- Implementados desde a auditoria anterior: worker service com consumo obrigatório de grant, consumidor durável vinculado à lease, leitor de artefato terminal, finalizer que recusa PR head superseded, authorizer PostgreSQL e factory de publisher PostgreSQL.
- Ainda faltam composition roots/deployment, credenciais e transport real GitHub, aprovação Checks: write, imagem do runner, dependências reproduzíveis, sandbox real e E2E completo.
- Nenhum merge, mudança de workflow/permissão/secret, publicação GHCR ou ativação de execução remota nesta atualização.
- 31/12/2026 permanece alvo condicionado, não garantia.


## Restrição de credenciais GitHub — 12/12/2026

O mantenedor informou que o projeto está sem tokens/credenciais necessários para CI/CD e outras integrações/ações autenticadas no GitHub; a previsão é de retorno somente em janeiro de 2027. Até lá, priorizar desenvolvimento e validação local sem credenciais. Não considerar checks pendentes como aprovados nem tentar contornar a ausência de tokens. Na retomada, confirmar escopos/secrets e executar CI integral no HEAD atualizado antes de declarar validação. Data exata de retorno ainda não informada.


## Worker HTTP transports — incremento de implementação

Adicionados `createFetchWorkerHeartbeatTransport` e `createFetchWorkerArtifactTransport` em `integrations/github-app/src/worker-http-client.ts`, com HTTPS obrigatório, rotas fixas, envio dos bytes HMAC assinados, rejeição de redirects e respostas JSON limitadas/validadas. Testes foram adicionados. No HEAD `483f702f7ef437b399ba09c85ac12726f4180c17`, os quatro checks automáticos estavam enfileirados/em execução, ainda sem conclusão. A indisponibilidade temporária de tokens externos continua limitando integrações autenticadas; não considerar validação aprovada antes dos resultados. O host ainda precisa injetar secret manager, wiring, timeouts/cancelamento e deployment HTTPS.


## Composition root PostgreSQL do worker

Adicionado `runPostgresWorkerService`, que compõe dispatcher PostgreSQL, consumo durável do grant e transporte HTTPS de heartbeat. Cancelamento agora é propagado ao Fetch. Execução, artefato/finalização, secrets, sandbox, migrations e deployment continuam sendo dependências do host; CI ainda está em validação no GitHub.


## Check Run outbox — composição por instalação

- Implementados consumer PostgreSQL com claim fencing/backoff, resolver de instalação/repositório/PR via API autenticada, registry PostgreSQL alimentado por webhooks Probot verificados e runtime sequencial de polling.
- A composição `runInstallationCheckRunOutboxWorker` executa uma instância por instalação e pode usar `PostgresInstallationRepositoryStore.resolveInstallationId` como lookup confiável.
- Testes adicionados para o pipeline integrado com fakes, webhooks de instalação, migrações e shutdown. Não foram executados neste ambiente.
- HEAD atual da PR #127: consultar o GitHub antes de validar; PR segue Draft e não mesclada. Nenhum workflow foi iniciado deliberadamente, nenhum resultado CI foi presumido.
- Pendências: minter real baseado em App private key/secret manager, factory Octokit de produção, migrações aplicadas em banco real, scheduler/deployment, aprovação `Checks: write`, testes PostgreSQL concorrentes e E2E real.


## Revalidação integral do HEAD — 22/12/2026 (commit `3da77b2addaf4d09a2547918164f9721cea8683c`)

- **VS Code Extension CI:** run [51138729310](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51138729310) — **success**. Os três jobs passaram: validação/empacotamento da extensão, testes Windows e testes Ubuntu.
- **Monorepo CI:** run [51138729774](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51138729774) — **success**. Os três jobs passaram: typecheck/build/testes de integração, smoke test PowerShell Ubuntu e smoke test PowerShell Windows.
- Artefatos retidos pelo workflow VS Code: VSIX `universal-cicd-vscode-0.9.2` (artifact ID `17581346807`), SBOM CycloneDX (artifact ID `17581906999`), inventário `THIRD_PARTY_NOTICES.md` (artifact ID `17581064061`) e npm audit (artifact ID `17582311264`). O VSIX e os relatórios são artefatos de CI, não uma release publicada.
- O inventário foi baixado e inspecionado. O pacote VSIX declara MIT; o componente runtime `@universal-cicd/contracts@0.1.0` permanece com licença não declarada no metadata. O relatório corretamente o marca **BLOCKED**, não infere MIT a partir do LICENSE raiz e declara que a proveniência não foi determinada.
- A evidência acima valida o HEAD exato nos workflows existentes. **Não** comprova instalação GUI limpa, upgrade, uninstall, compatibilidade macOS, auditoria integral de direitos/autoria ou aprovação comercial.
- PR #127 segue aberta e Draft, sem merge. `main` permanece em `ff1fcd89595014090e98b55d3b1d8e347daeb764`; nenhuma publicação Marketplace foi realizada.


## Revalidação do lifecycle VSIX — 23/12/2026 (commit `eb6b4720def0c98769e68120eb53fce4f3b8e8a5`)

- **VS Code Extension CI [#1774](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51392128790): success.** Os jobs de validação/empacotamento, testes Ubuntu e testes Windows concluíram com sucesso.
- O job de empacotamento validou a geração da fixture sintética da versão anterior e executou o lifecycle smoke: instalação `0.9.1`, upgrade para `0.9.2`, confirmação pelo inventário `--list-extensions --show-versions`, desinstalação, ausência no inventário e reinstalação da versão corrente.
- **Monorepo CI [#1933](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51392129024): success.** Typecheck/build/integração e smoke tests PowerShell Ubuntu/Windows passaram.
- Artefatos do run VS Code: VSIX `17685704585` (retenção até 06/01/2027), SBOM CycloneDX `17686723060`, notices `17688160893`, npm audit `17688056187` (estes relatórios com retenção até 23/03/2027).
- **Limitação:** a versão `0.9.1` é fixture sintética que reaproveita o código da versão atual e altera metadados de versão. Isso exercita o mecanismo do VS Code CLI, mas não comprova migração entre releases históricas nem GUI/Extension Host manual.
- PR #127 permanece aberta e Draft; sem merge. `main` preservada em `ff1fcd89595014090e98b55d3b1d8e347daeb764`. Nenhuma publicação ou release realizada.


## Revalidação integral do HEAD documental — 23/12/2026 (commit `2cc1964135ea34044dcdd156aca098d5ca65f367`)

- **VS Code Extension CI:** run [51402690227](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51402690227) — **success**. Os três jobs passaram: validação/empacotamento, testes Ubuntu e testes Windows. O job de empacotamento executou audit npm de produção, typecheck/build/testes da extensão, staging e verificação dos contratos empacotados, integridade do VSIX e lifecycle smoke com fixture sintética de upgrade.
- **Monorepo CI:** run [51402690223](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51402690223) — **success**. Os três jobs passaram: typecheck/build/testes de integração, smoke PowerShell Ubuntu e smoke PowerShell Windows. O job integrado concluiu typecheck de todos os workspaces, testes de contratos compartilhados, adaptador VS Code, GitHub App, smoke PowerShell e build de todos os workspaces.
- Artefatos do run VS Code: VSIX `universal-cicd-vscode-0.9.2` (artifact ID `17692301726`, 180.161 bytes; retenção até 06/01/2027), SBOM CycloneDX (`17693051212`, 6.693 bytes), notices (`17692477592`, 1.078 bytes) e npm audit (`17691483468`, 329 bytes). A API de artefatos confirmou nomes, IDs, tamanhos e validade; não foi realizada nesta atualização nova inspeção byte-level dos ZIPs baixados.
- A extensão CI passou em Ubuntu e Windows. O teste do gerador SBOM roda somente em Linux por condição explícita do workflow; o teste de notices roda nas duas plataformas.
- **Limitação de upgrade:** o workflow continua gerando a versão anterior `0.9.1` como fixture sintética a partir do pacote corrente. O resultado valida o mecanismo VS Code CLI de instalar, atualizar, desinstalar, confirmar ausência no inventário e reinstalar, mas não comprova migração entre releases históricas nem preservação de estado/configuração.
- A investigação de releases e artefatos não localizou um VSIX histórico anterior verificável; o repositório não possui releases publicadas. Manter o upgrade histórico como pendência, sem reclassificar a fixture sintética como evidência histórica.
- PR #127 permanece aberta/Draft e sem merge. HEAD `2cc1964135ea34044dcdd156aca098d5ca65f367`; base da PR `1bbfa1f9604406c7afa5d18bf54e5a0cb2ac6788`. `main` permanece em `ff1fcd89595014090e98b55d3b1d8e347daeb764`. Nenhuma release, publicação Marketplace, alteração de permissões ou execução remota foi autorizada.
