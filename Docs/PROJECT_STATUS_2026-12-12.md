

## Auditoria incremental — relógio autoritativo do PostgreSQL para leases

A renovação e a conclusão terminal de leases agora usam `clock_timestamp()` do PostgreSQL tanto para verificar validade quanto para calcular a nova expiração. Isso evita que diferenças de relógio entre worker/API e banco alterem a decisão de fencing. Foi criado `postgres-job-lease-store.test.cjs` para verificar o contrato SQL e a rejeição de leases expirados/supersedidos. Os testes foram adicionados, mas não executados; CI não foi iniciado manualmente.


## Auditoria incremental — cancelamento durante consumo do Execution Grant

Foi fechada uma segunda janela de corrida no worker: o consumo durável do Execution Grant pode aguardar PostgreSQL e terminar depois de um pedido de shutdown. `runWorkerService` agora verifica novamente o sinal de cancelamento após o consumo e imediatamente antes de entrar no executor não confiável. O teste de regressão mantém o consumo pendente, solicita encerramento e libera o grant, verificando que execução e finalização não começam. O teste foi adicionado, mas não executado; CI não foi iniciado manualmente.


## Auditoria incremental — corrida de shutdown antes do início do executor

Foi corrigida uma janela de corrida no `runLeasedWorkerTask`: o processo podia receber cancelamento externo depois do dispatch e antes da microtask do executor, mas ainda invocar o callback com `AbortSignal` já abortado. Agora a execução verifica o sinal imediatamente antes de entrar no callback; nesse caso, não inicia consumo de grant nem execução e aguarda o hook de encerramento do host. Foi adicionado teste de regressão para o cancelamento síncrono nessa janela. O teste foi adicionado, mas não executado; CI não foi iniciado manualmente.
# Relatório de estado do projeto — Universal CI/CD

**Data da auditoria:** 12/12/2026  
**Repositório:** `Lvc4br/Especifica-o-Universal-CI-CD-`  
**Branch de referência:** `feat/universal-quality-engine-lint-command-v1`  
**PR principal acompanhada:** [#127 — feat(quality): add focused lint command](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/pull/127)  
**HEAD observado:** `94aed54e84a792cb54058897ee7bcb8eefebf8cb`  
**Estado da PR:** aberta, Draft, não mesclada.  
**Estado de main:** nenhuma alteração/merge executado nesta atualização.

---

## 1. Resumo executivo

O projeto possui uma base funcional extensa para o Quality Engine, extensão VS Code, GitHub App, orquestração PostgreSQL, autenticação de worker, Execution Grants, execução isolada e publicação de Check Runs. Nos últimos incrementos da PR #127 foram adicionados um loop de worker, composição Probot/PostgreSQL, consumo durável e vinculado do grant e composição do publisher de Check Runs com autorização baseada em estado PostgreSQL.

**Conclusão desta auditoria:** o projeto avançou significativamente na implementação dos componentes, mas ainda não está operacional como produto completo V1.0.0. O principal bloqueio deixou de ser apenas a ausência de módulos individuais e passou a ser a composição e validação de uma implantação real, com credenciais, infraestrutura, imagem de runner, sandbox e fluxo E2E.

Não declarar V1.0.0, não ativar execução remota e não tratar os módulos injetáveis como deployment pronto.

## 2. Estado verificável do GitHub

| Item | Estado observado |
|---|---|
| PR #127 | Aberta, Draft, não mesclada |
| Branch | `feat/universal-quality-engine-lint-command-v1` |
| HEAD | `94aed54e84a792cb54058897ee7bcb8eefebf8cb` |
| Checks no HEAD | 4/4 enfileirados |
| Monorepo CI | Run [49027798636](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/49027798636), queued |
| VS Code Extension CI | Run [49027798523](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/49027798523), queued |
| Merge em main | Não realizado |
| Release V1.0.0 | Não aprovada |

Os quatro checks reportados pelo GitHub no HEAD consultado são: testes VS Code Windows, testes VS Code Ubuntu, typecheck/build/testes de integração e validação/empacotamento da extensão. Como todos estavam queued na consulta, o resultado é **pendente**, não sucesso.

## 3. O que está implementado

### 3.1 Engine e Quality Gate
- CLI PowerShell com execução por capability e aprovação explícita.
- Planejamento e filtros de capability para lint, code-analysis, build, test e security; delivery permanece separado.
- Diagnósticos normalizados, validação de contrato e Quality Gate fail-closed.
- Integração de resultados por execução, bloqueio de delivery quando o gate reprova e relatórios auditáveis.
- Adaptadores nativos de diagnóstico para Ruff, RuboCop e Stylelint.
- Extensão VS Code com comandos Lint/Structure Audit, integração de diagnósticos no Problems panel e dashboards de Quality Gate/histórico.

**Limite:** cobertura nativa de ferramentas ainda é parcial; não assumir suporte universal a todos os linters, testes ou scanners.

### 3.2 GitHub App e PostgreSQL
- Handlers Probot e factory `createPostgresGitHubApp` que compõe eventos com `PostgresOrchestrationStore`.
- Store transacional e migrations para deliveries/jobs, grants, nonces, leases e artefatos.
- Dispatcher durável com reserva transacional e lease.
- Publisher de Check Runs, transporte HTTP, store de publicação e correlação/idempotência.
- `PostgresCheckRunPublicationAuthorizer` para autorizar estados queued, running e terminal a partir do estado persistido.
- `createPostgresCheckRunPublisher({ pool, transport })` para compor store, autorização e transport injetado.
- `PostgresQualityGateResultReader` e `publishStoredQualityGateResult` para recuperar artefato terminal fenced, conferir proveniência, validar o SHA atual do PR e delegar publicação ao publisher.

**Limite:** o host ainda precisa fornecer pool/TLS, migrations, cliente/token de instalação, transport real e composição com o runtime hospedado. A publicação não está ativada automaticamente nos handlers Probot.

### 3.3 Worker e grants
- `runWorkerService` com polling sequencial, identidade do worker, heartbeat e execução/finalização injetadas.
- Consumo atômico obrigatório do grant antes de executar código não confiável.
- `createDurableWorkerGrantConsumer` verifica token/assinatura, digest persistido, uso único e vínculo com worker, job, repositório, PR, SHA e geração do lease.
- Cancelamento e perda de lease impedem finalização indevida.

**Limite:** falta o host de produção que conecte polling, transporte seguro, banco real, execução em sandbox, upload do artefato e finalização real.

### 3.4 Sandbox e runner
- Provider Vercel Sandbox, adaptador SDK, resolução de fonte confiável do GitHub e executor aprovado estão implementados como componentes injetáveis.
- Política pretendida inclui VM descartável, rede `deny-all`, limites e limpeza.
- Runner PowerShell `uci-runner.ps1` com allowlist de capabilities e invocação sem shell.

**Limite:** não há evidência de imagem final reproduzível/publicada, toolchain completa, sandbox remoto real executado, dependências offline/reprodutíveis ou limpeza validada em produção. Não habilitar execução remota até esses pontos passarem.

## 4. Lacunas que impedem V1.0.0

| Prioridade | Lacuna | Critério para considerar concluída |
|---|---|---|
| P0 | Composition root de produção | Serviço hospedado cria Probot, pool PostgreSQL, migrations, health checks e dependências com configuração segura |
| P0 | Transport real do GitHub App | Token de instalação e cliente autenticado operacionais em ambiente de teste |
| P0 | Permissão Checks | Revisão e autorização explícita de `Checks: write`; sem alterar permissões antes disso |
| P0 | Composition root do worker | Serviço real faz polling, consome grant, heartbeat, cancelamento e recuperação após restart |
| P0 | Artefato Quality Gate | Engine gera artefato versionado; worker ingress persiste e publisher lê exatamente o mesmo contrato |
| P0 | Imagem do runner | Imagem imutável, não-root, digest fixado, PowerShell/Engine/módulos/toolchains e SBOM |
| P0 | Dependências | Estratégia offline/reprodutível para cada capability; falhar fechado quando faltarem dependências |
| P0 | Sandbox real | VM descartável real, rede deny-all, recursos/timeout, sem execução de scripts durante checkout |
| P0 | Cleanup | Provar exclusão de VM/snapshots em sucesso, falha, timeout, cancelamento e lease perdido |
| P0 | E2E | PR real percorre webhook → job → dispatcher → grant → worker → VM → artefato → Check Run |
| P1 | Instalação limpa | Instalar Engine e VSIX em Windows/Linux e validar ativação/uso |
| P1 | Release | Versões, changelog, documentação, licenças, SBOM e instruções reproduzíveis |

## 5. Dependências externas e autorizações

1. Credenciais e instalação real da GitHub App em repositório de teste.
2. PostgreSQL provisionado com TLS, migrations, backups e observabilidade.
3. Infraestrutura/conta Vercel Sandbox e imagem confiável.
4. Aprovação do mantenedor para `Checks: write`.
5. Autorização explícita para criar/publicar imagem no GHCR e configurar workflow de publicação.

Essas dependências não podem ser resolvidas apenas por commits no repositório.

## 6. Plano de execução priorizado

1. Aguardar e corrigir o CI do HEAD atual; não empilhar alterações sobre falhas sem diagnóstico.
2. Adicionar testes de integração da composição PostgreSQL/publisher com PostgreSQL real e transport fake, incluindo retry, duplicidade e reinício.
3. Construir o composition root hospedado do GitHub App e worker, com configuração externa e health checks.
4. Fechar o contrato do artefato desde a saída real do Engine até o ingress e publisher.
5. Resolver e aprovar as permissões GitHub necessárias; somente então conectar publicação automática.
6. Construir imagem de runner reproduzível e estratégia de dependências confiáveis/offline.
7. Provisionar e testar sandbox descartável real, isolamento, timeout e cleanup.
8. Executar E2E em PR de teste e guardar evidências.
9. Fazer auditoria final e decidir a release apenas com todos os gates comprovados.

## 7. Restrições preservadas nesta atualização

- Nenhum merge ou alteração em `main`.
- Nenhuma mudança em workflows, permissões, secrets ou publicação.
- Nenhuma concessão de `Checks: write`.
- Nenhuma imagem GHCR criada/publicada.
- Nenhuma execução remota ativada.
- PR #127 permanece Draft.

## 8. Prazo

31/12/2026 continua sendo o prazo-alvo solicitado, mas a conclusão depende de infraestrutura, credenciais, aprovações e testes reais ainda pendentes. Não é uma garantia. Segurança, isolamento e evidência E2E não devem ser reduzidos para cumprir a data.

## 9. Critério de encerramento

A V1.0.0 só poderá ser declarada quando o fluxo suportado estiver instalado, reproduzível e comprovado de ponta a ponta, com CI verde no snapshot final, GitHub App e worker operacionais, sandbox real, artefatos confiáveis, Check Run terminal, cleanup validado, documentação e distribuição. Caso algum gate permaneça externo ou sem evidência, registrar a release como bloqueada/incompleta em vez de declarar conclusão.


## Restrição operacional informada pelo mantenedor — credenciais GitHub

**Informação fornecida pelo mantenedor em 12/12/2026:** o projeto está temporariamente sem tokens/credenciais necessários para CI/CD e demais integrações/ações autenticadas no GitHub. A previsão informada é que o acesso volte somente no próximo mês (janeiro de 2027).

**Impacto no plano:** até a restauração, não considerar workflows dependentes desses tokens como operacionalmente validados; não interpretar checks enfileirados/em execução como aprovação. Priorizar trabalho local e alterações de código/documentação que não dependam das credenciais, testes locais reproduzíveis, revisão estática e preparação dos passos de retomada. Não tentar contornar a ausência de credenciais, reutilizar tokens antigos ou enfraquecer autenticação/permissões.

**Retomada em janeiro:** confirmar disponibilidade e escopo mínimo dos tokens/secrets com o mantenedor; verificar configurações e validade; executar CI integral no HEAD atualizado; inspecionar falhas; só então marcar validações como aprovadas. A data exata de retorno não foi especificada.

Esta restrição foi comunicada pelo mantenedor e não foi inferida a partir do estado dos workflows. Ela deve ser tratada como dependência externa temporária no cronograma V1.0.0.


## Incremento de implementação — transportes HTTP autenticados do worker

Foi adicionado `integrations/github-app/src/worker-http-client.ts`, com `createFetchWorkerHeartbeatTransport` e `createFetchWorkerArtifactTransport`. Os adapters aceitam somente uma origem HTTPS sem credenciais/caminho/query/fragmento, usam rotas fixas, enviam os bytes e cabeçalhos assinados sem reserialização, rejeitam redirects, desabilitam cache e limitam/validam as respostas JSON. O transporte de heartbeat reconhece somente `renewed`, `stale` e `replay`; o de artefato reconhece somente `accepted`, `duplicate`, `stale`, `replay` e `superseded`, com códigos HTTP esperados.

Foram adicionados testes automatizados para rota e bytes exatos, respostas de sucesso/conflito, base URL insegura, resposta excessiva/malformada e status/content-type inesperados. Os adapters foram exportados pelo pacote e documentados no README.

**Validação:** os testes foram adicionados ao conjunto do pacote. Na consulta ao HEAD `483f702f7ef437b399ba09c85ac12726f4180c17`, os quatro checks automáticos do GitHub estavam enfileirados/em execução (Ubuntu, Windows, VSIX e Monorepo); ainda não havia conclusões. O mantenedor informou indisponibilidade de tokens para CI/CD e integrações externas até janeiro de 2027; portanto, acompanhar os checks existentes, mas não presumir que credenciais externas estejam disponíveis nem considerar validação aprovada antes dos resultados finais. A implementação não cria credenciais, não registra rotas, não provisiona infraestrutura e não habilita execução remota.


## Composition root do worker PostgreSQL — avanço adicional

Foi criado `runPostgresWorkerService` em `integrations/github-app/src/postgres-worker-service.ts`. A composição instancia o dispatcher PostgreSQL, o `PostgresExecutionGrantStore` com consumidor de grant de uso único e o transporte HTTP de heartbeat, aplicando a identidade do worker ao dispatcher a partir da identidade principal do host. Execução, finalização/artefato, terminação da VM, pool, chaves, secret HMAC, public-key resolver e origem HTTPS continuam explicitamente injetados pelo host.

O transporte de heartbeat agora recebe o `AbortSignal` do loop para cancelar uma requisição Fetch em andamento durante shutdown; o transporte de artefato também aceita sinal de cancelamento para o host chamador. Foram adicionados testes para composição sem tocar o banco em shutdown prévio, rejeição de origem HTTP e configuração inválida de pool/chave.

**Limite:** esta é uma composition root de biblioteca, não deployment. Não executa migrations, não carrega secrets, não registra endpoints, não provisiona sandbox nem implementa o callback de execução/finalização. Os testes ainda aguardam conclusão dos checks automáticos do GitHub; nenhum resultado verde foi presumido.


## Consumidor durável do Check Run outbox — 12/12/2026

A camada de publicação operacional avançou além da gravação da intenção. Foi implementado `PostgresCheckRunOutbox` (`src/postgres-check-run-outbox.ts`) com:

- claim transacional em lote usando `FOR UPDATE SKIP LOCKED`;
- claim UUID e `locked_until` para recuperação de worker abandonado e fencing contra confirmação/reagendamento por worker obsoleto;
- chamada ao `CheckRunPublisher` somente depois do commit do claim;
- publicação operacional `lease_expired`, sem artefato Quality Gate inventado;
- backoff exponencial limitado e códigos de erro sanitizados;
- resolução injetada de installation ID, repository ID e SHA atual do PR por fonte GitHub autenticada;
- reconhecimento de PR superseded sem atribuir resultado ao SHA atual.

A migration 007 adiciona `claim_token` e `locked_until`. Testes adicionados cobrem SQL de claim, lock expirado, backoff, contexto indisponível, fencing stale e PR superseded.

**Estado de validação:** testes adicionados, ainda não executados localmente nem aprovados por CI neste HEAD. Não declarar verde. O consumidor não possui scheduler/host implantado e não foi ligado aos handlers Probot. Continuam pendentes transport de instalação, resolver autenticado real, aprovação `Checks: write`, integração PostgreSQL concorrente e E2E GitHub real.

**Governança:** PR #127 permanece Draft e não mesclada; nenhuma alteração em `main`, workflows, secrets, permissões ou billing. A indisponibilidade temporária de tokens/credenciais comunicada pelo mantenedor continua registrada; não iniciar novas execuções de Actions deliberadamente.

 
## Resolver autenticado e composição por instalação — incremento seguinte

Foram criados `github-check-run-outbox-context.ts` e `installation-check-run-outbox.ts`:

- o resolver recebe o ID de instalação por uma função do host baseada em vínculo confiável, nunca pelo payload do outbox;
- obtém token curto e consulta Repository API + Pull Requests API para verificar nome/ID do repositório, número do PR e SHA corrente;
- invalida cache do token em 401 e deixa a falha ser reagendada pelo outbox;
- a composição cria facade Checks autenticada, transport HTTP GitHub, publisher PostgreSQL, resolver e consumidor em escopo de uma instalação por instância;
- instâncias não aceitam processar evento associado a outra instalação.

Foram adicionados testes unitários para identidade do repositório/PR, SHA vivo, instalação ausente ou divergente, 401, composição vazia e escopo por instalação.

**Ainda não concluído:** token minter real baseado na chave privada da App/secret manager, lookup confiável de instalação no host, factory real do Octokit, scheduler implantado, PostgreSQL concorrente real, autorização `Checks: write` e E2E GitHub. Nenhuma permissão, secret, workflow ou deployment foi alterado. Testes adicionados, não executados; CI não declarado verde.

 
## Registro de instalação GitHub App — avanço adicional

Foi criada a migration 008 (`uci_cd_installation_repositories`) e o `PostgresInstallationRepositoryStore`. A composição PostgreSQL do Probot atualiza a associação instalação/repositório a partir de eventos verificados de criação, remoção e alteração de repositórios da instalação, além dos eventos de PR.

A resolução de instalação consulta o registry persistido e falha fechada se houver zero ou mais de um vínculo ativo para o repositório. O resolver autenticado criado na etapa anterior pode usar diretamente esse método como `resolveInstallationId`.

Foram adicionados testes para upsert, desativação parcial/total, lookup ambíguo, validação de IDs, migration e handlers Probot.

**Ainda pendente:** aplicar migration em PostgreSQL real, confirmar que os eventos de instalação estão habilitados na configuração do GitHub App e testar sincronização em instalação de teste. Isso não concede `Checks: write`, não habilita publicação e não cria secrets. Testes adicionados, ainda não executados; CI permanece sem aprovação neste HEAD.

 
## Supervisor do outbox — avanço adicional

Foi implementado `runCheckRunOutboxLoop` para execução sequencial e supervisionada do consumidor. Ele impede lotes sobrepostos, mantém métricas de entregas/retries/stale, aceita callbacks do host para lotes e erros e interrompe novos claims no shutdown. Foram adicionados testes para sequência, recuperação de erro transitório e AbortSignal.

O runtime ainda é uma função de biblioteca: não foi iniciado no Probot, não há serviço hospedado/implantado, nem health check ou supervisor externo configurado. O encerramento aguarda a conclusão do lote atual, pois a camada publisher ainda não propaga AbortSignal às requisições GitHub.

 
## Teste integrado do caminho operacional

Foi acrescentado um teste de composição que percorre o evento `lease_expired` por todo o pipeline in-process: claim, registry de instalação, leitura de PR/SHA, publisher PostgreSQL, transport Checks e acknowledgement. A API GitHub e o banco são fakes determinísticos. Isso reduz o risco de incompatibilidade de interfaces, mas não é validação de infraestrutura real. PostgreSQL concorrente, GitHub App de teste, token real, permissões e E2E continuam pendentes; o teste não foi executado.

## Hardening do cache de tokens de instalação — 12/12/2026

A auditoria encontrou uma corrida no `InstallationTokenProvider`: `invalidate(installationId)` e `clear()` impediam que um mint em andamento repovoasse o cache, mas ainda permitiam que os chamadores que aguardavam aquele mint recebessem o token antigo. Isso poderia manter uma chamada concorrente usando uma credencial já invalidada após HTTP 401.

A implementação agora trata invalidação/limpeza como fencing boundary: operações de mint iniciadas antes dela rejeitam com `InstallationTokenInvalidatedError` e não entregam o token. Uma nova solicitação após `invalidate` inicia um mint independente. Foram atualizados testes para invalidação por instalação, limpeza global e corrida concorrente; o erro foi exportado e documentado.

**Validação:** testes adicionados, não executados; nenhum workflow foi iniciado intencionalmente e nenhum resultado verde é alegado. Nenhuma credencial, permissão, secret, configuração de webhook ou deployment foi alterado.

## Composição do worker com registry PostgreSQL — 12/12/2026

Foram adicionadas as factories `createPostgresInstallationCheckRunOutbox` e `runPostgresInstallationCheckRunOutboxWorker`. Elas conectam o worker ao `PostgresInstallationRepositoryStore` já alimentado pelos webhooks verificados, eliminando a necessidade de o host implementar manualmente o callback de resolução de instalação. O worker mantém escopo fixo por installation ID e o registry continua bloqueando ausência ou ambiguidade de vínculo.

Foi adicionado teste de regressão que simula vínculo ausente e verifica que a operação é reagendada sem emitir token ou construir cliente GitHub.

**Limites:** composição de biblioteca, não deployment; ainda requer pool/migrations PostgreSQL, token minter seguro, client factory autenticado e supervisor externo. Testes adicionados, não executados. Nenhuma permissão ou secret foi alterada.

## Atualização de continuidade — HEAD 095de688 (12/12/2026)

- HEAD atual da PR #127: `095de688e425c10bd5131c820bab25b4a0019f22`; PR permanece aberta, Draft e não mesclada.
- A inspeção dos logs do Monorepo CI no HEAD anterior `d54610023d7a54043e20dd93c12be08ef2fa8f4a` identificou erro de sintaxe TypeScript em `github-check-run-outbox-context.ts:100`: a regex de owner/repository tinha escape duplicado. O parser falhou durante typecheck; os testes seguintes foram ignorados.
- Corrigida a regex para reconhecer literalmente o separador `/` e preservar a validação de segmentos, limites de tamanho e rejeição de `.`/`..`.
- Revisado o callback de perda de lease: falhas em notificações/telemetria não podem sobrescrever o resultado autoritativo `lease-lost` nem impedir o hook de terminação da tarefa. Adicionados testes de regressão no heartbeat e no worker acoplado.
- O HEAD `095de688...` foi consultado e não apresentava workflow runs associados no momento da consulta. Não declarar validação aprovada. Os testes novos ainda não foram executados localmente.
- A falha do CI ocorreu em execução automática da PR; nenhuma reexecução manual foi solicitada. A restrição de credenciais/tokens informada pelo mantenedor permanece registrada: não iniciar Actions manualmente, não contornar credenciais e não alterar permissões/orçamento.
- Próxima validação: quando a janela de CI autorizada/credenciais estiver disponível, executar typecheck completo primeiro; depois suíte integral, incluindo os dois testes novos de isolamento de callback. Até lá, continuar revisão estática e não declarar V1.0.0.

## Continuidade — isolamento de callbacks do worker

- Revisão adicional de `runWorkerService` identificou que `onError` era chamado diretamente em caminhos de polling, lease-owner mismatch, execução/terminação e finalização. Um logger que lançasse exceção poderia derrubar o loop ou interromper recuperação.
- Centralizada a notificação em `reportError`, que trata callbacks de observabilidade como best-effort. Isso não altera a decisão operacional de lease, execução ou finalização. Adicionado teste de regressão para falha de polling junto com `onError` que também lança exceção.
- O último caminho de lease-owner mismatch também foi migrado para o helper após revisão de todos os call sites.

## Continuidade — typecheck do GitHub App (13/12/2026)

- A execução automática do Monorepo CI no HEAD `1ee96fd3d51a5894f8a593c27be2205d8b9cbd09` passou pelos workspaces contracts e VS Code, mas falhou no typecheck do GitHub App em dois pontos: narrowing do estado terminal no finalizer e uso de Node Buffer como Fetch BodyInit.
- `quality-gate-check-run-finalizer.ts`: agora exige explicitamente `success` ou `failure` do reader antes de validar e publicar; estados não terminais retornam `not-ready`.
- `worker-http-client.ts`: os corpos assinados de heartbeat e artifact são copiados para ArrayBuffer independente antes de chamar Fetch. A cópia preserva os bytes assinados e resolve a incompatibilidade de tipagem Buffer/BodyInit.
- Testes de regressão adicionados para reader não terminal e igualdade byte-a-byte dos corpos HTTP.
- HEAD após correções: `fccbbdeb451511c54a9ee11775884b4520399619`. A consulta de workflows para esse HEAD não retornou execuções. Não declarar typecheck aprovado; testes não executados localmente.
- Nenhuma Actions foi iniciada manualmente. As execuções descritas foram automáticas, disparadas por atualizações da PR. Respeitar a restrição de credenciais/tokens informada pelo mantenedor.

## Continuidade — relógio autoritativo do PostgreSQL nas leases (13/12/2026)

- A revisão encontrou que renovação/conclusão já usavam `clock_timestamp()`, mas aquisição de lease, retry exhaustion e leitura de lease ativa ainda comparavam `lease_expires_at` com `input.now` ou `NOW()`.
- `PostgresJobLeaseStore` agora usa o relógio do PostgreSQL em todo o ciclo: aquisição, expiração, retry exhaustion, leitura, renovação, conclusão, aceitação do artefato e nonce. O timestamp `now` permanece na interface por compatibilidade/validação, mas não decide fencing ou expiração no banco.
- O teste de lease store ganhou regressão com horário do worker propositalmente antigo, verificando os predicados e parâmetros SQL de aquisição e terminalização.
- Alterações commitadas na branch da PR #127. Os testes não foram executados neste ambiente e não há validação de CI para este HEAD. Não iniciar Actions manualmente durante a restrição de credenciais/tokens.

## Continuidade — Execution Grant alinhado ao relógio e à lease (13/12/2026)

- A revisão do dispatcher encontrou uma segunda divergência temporal: o claim era feito pelo PostgreSQL, mas `issuedAt`/`expiresAt` do Execution Grant eram calculados pelo relógio do processo de controle. Isso poderia produzir grants prematuros ou válidos além da lease em cenários de clock skew/atraso.
- O claim agora retorna `clock_timestamp() AS database_now`; o dispatcher assina o grant com esse instante e limita o TTL ao tempo restante até `lease_expires_at` retornado pelo banco. Com menos de 30 segundos restantes, a transação faz rollback sem persistir grant.
- O mínimo configurável de lease passou a 60 segundos, preservando margem operacional acima do TTL mínimo de 30 segundos. A opção `now` foi mantida por compatibilidade, mas não influencia o relógio autoritativo.
- Testes do dispatcher atualizados para usar relógio do host em 1999 enquanto o banco retorna 2026, verificar TTL de 50 segundos e garantir rollback quando restam apenas 20 segundos. Ainda não executados.

## Continuidade — caminho alternativo de Execution Grant durável (13/12/2026)

- A auditoria encontrou que `issueDurableExecutionGrant` ainda usava `input.now`/`options.now`/`Date.now()` para assinar tokens, mesmo após o dispatcher principal ter sido corrigido. Isso poderia gerar grants no futuro/passado em relação ao PostgreSQL ou válidos além da lease.
- `ExecutionGrantPersistence` agora expõe `getActiveLeaseWindow`, que obtém `clock_timestamp()` e `lease_expires_at` para a binding exata. O serviço assina usando o relógio do banco e limita o TTL à lease, recusando janela inferior a 30 segundos.
- `persistIfLeaseActive` trava e revalida a lease, rejeitando grant que expire depois dela ou `issuedAt` futuro segundo o banco. O consumo/verificação usa o relógio do PostgreSQL e revogação/consumo persistem timestamps com `clock_timestamp()`.
- Testes de serviço foram ajustados para relógio local em 1999 e banco em 2026, incluindo janela curta; integração PostgreSQL verifica a expiração do grant contra a lease. Não executados neste ambiente.


## Auditoria de continuidade — relógio do heartbeat do worker

A consistência temporal foi parcialmente corrigida nas operações de lease e Execution Grant do PostgreSQL, mas a revisão do runtime identificou que o heartbeat ainda usa `Date.now()` local para decidir a expiração e gerar o timestamp HMAC. O claim já retorna `database_now`, mas esse horário não é propagado ao worker; a resposta de renovação também não inclui o horário do servidor.

Isso mantém uma divergência real entre a autoridade temporal do banco e o relógio da máquina worker. A correção deve usar uma âncora servidor/monotônica capturada no despacho, atualizar essa âncora com `serverNow` em cada heartbeat e usar o tempo monotônico decorrido para estimar o horário do servidor. A mudança precisa ser atômica nos contratos do dispatcher, serviço, runtime, endpoint e transporte HTTP, com testes de clock skew, mudança do relógio de parede, atraso de inicialização e respostas inconsistentes.

**Status:** lacuna confirmada por inspeção estática; ainda não corrigida. Não foi feita alteração parcial de código nem executada suíte local. Não declarar a proteção de heartbeat concluída.
## Continuidade — primeira implementação da âncora temporal do heartbeat (12/12/2026)

O fluxo dispatcher → worker service → heartbeat runtime → endpoint → transporte HTTP recebeu a primeira implementação da sincronização temporal. A âncora combina `database_now` do PostgreSQL com `performance.now()` capturado antes do round-trip do claim; o runtime estima o horário do servidor apenas com tempo monotônico, assina heartbeats com essa estimativa e recalibra a partir do `serverNow` devolvido pelo endpoint. A âncora pré-request é preservada na recalibração para que a latência de rede não aumente artificialmente o tempo restante da lease.

Foram atualizados os testes unitários de dispatcher, worker service, runtime, endpoint e transporte HTTP. Cobertura inclui salto do relógio de parede, regressão do monotônico, geração divergente e resposta sem horário do servidor.

**Estado de validação:** implementação e fixtures commitadas na branch; não executamos testes localmente e não iniciamos Actions manualmente. Ainda falta typecheck/suíte integral, integração PostgreSQL real e análise da tolerância de relógio na autenticação HMAC do endpoint. A correção permanece provisória até validação autorizada.


## Continuidade — relógio HMAC do endpoint de heartbeat (12/12/2026)

A autenticação HMAC do endpoint agora usa PostgreSQL clock_timestamp() como relógio padrão, alinhando a janela de aceitação do timestamp assinado com a mesma autoridade temporal que controla as leases. verifyWorkerRequest verifica primeiro o HMAC e só então consulta o relógio assíncrono; assim, tráfego não autenticado não abre conexão PostgreSQL apenas para consultar a hora. A conexão é liberada em finally e options.now continua disponível para testes e injeção explícita.

Foram adicionados testes para skew à frente/atrás, limite excedido, autenticação sem relógio injetado, timestamp inválido, liberação de conexão e rejeição de HMAC inválido sem consulta ao banco. **Não executados**: testes locais, typecheck ou CI. A implementação segue não validada e depende de integração PostgreSQL real.

## Continuidade — correção de tipos em leased worker task (13/12/2026)

A falha de typecheck reportada no Monorepo CI em `integrations/github-app/src/leased-worker-task.ts` foi tratada com tipos explícitos para os resultados concorrentes do executor, heartbeat e cancelamento externo. A união discriminada preserva `cancelled`, `completed`, `failed`, `heartbeat` e `external-abort`, mantendo a terminação do host e a propagação de erros.

Commit: `2928f3e15c35cc6b2f26c11ab78e7885f3a130f7`. A consulta passiva não encontrou workflow associado ao SHA para `push` nem `pull_request`; nenhum teste ou typecheck foi executado nesta etapa. Status: correção implementada, validação pendente.

### Continuidade — falha inesperada do heartbeat (13/12/2026)

`runLeasedWorkerTask` agora trata rejeições inesperadas do loop de heartbeat como perda de lease, aborta a execução e aguarda o hook de terminação antes de devolver `lease-lost`. A notificação de observabilidade não pode impedir o fencing. Foi adicionado teste para exceção do relógio monotônico. Commits: `c1b7a4c`, `a65346c`, `c9b1115`. Testes/typecheck continuam pendentes.

### Continuidade — precedência de lease loss em corrida de cancelamento (13/12/2026)

O resultado `lease-lost` agora tem precedência sobre o resultado `cancelled` do executor quando a perda da lease já foi registrada pelo heartbeat. A terminação recebe a razão correta e a tarefa não é confundida com shutdown externo. Commit `b16dbc5ef3ed5f002f00fce04df15bce1dfb8bff`. Validação de execução permanece pendente.

### Continuidade — corrida lease loss/cancelamento (13/12/2026)

Foi corrigida a precedência do estado de lease no `Promise.race`: quando a perda já foi registrada, ela prevalece sobre o resultado `cancelled` produzido pelo aborto do executor. A terminação recebe a razão de fencing original. Commit `b16dbc5ef3ed5f002f00fce04df15bce1dfb8bff`; validação por testes ainda pendente.

## Validação automática do HEAD — 13/12/2026

**HEAD validado:** `c2d70095f7c299210541df6774a3295c74c115a3`.

- Monorepo CI run `49057395421`: sucesso. Typecheck de todos os workspaces, 132 testes de contratos compartilhados, 206 testes do adaptador VS Code, 351 testes da GitHub App (incluindo PostgreSQL), smoke test PowerShell e build de todos os workspaces concluídos sem falhas.
- VS Code Extension CI run `49057395423`: sucesso nos testes Ubuntu, Windows e validação/empacotamento VSIX.
- A suíte anterior da GitHub App tinha 14 falhas. Foram corrigidas validação de token, payload de `installation.created`, validação de owner/repository, fixtures/asserções SQL e integração de expiração de lease com relógio PostgreSQL. Na rodada final, os 351 testes passaram.

**Escopo da evidência:** isso valida o snapshot de código e as integrações automatizadas executadas no CI; não comprova deployment hospedado, instalação real da GitHub App, publicação de Check Run em repositório externo, runner image publicada, sandbox Vercel real nem E2E de produção.

PR #127 continua aberta/Draft, sem merge. Nenhuma alteração em `main`, permissões ou secrets foi feita.
 
## Continuidade técnica — heartbeat e runner image (13/12/2026)

- O heartbeat passou a repetir somente falhas explicitamente classificadas como `WorkerHeartbeatTransportError`. O transporte HTTP classifica falhas de rede e HTTP 408/429/5xx como retryáveis, limitadas pela janela segura restante da lease.
- Erros de protocolo, respostas desconhecidas, status inesperados, payloads inválidos e falhas locais do relógio monotônico não são tratados como falhas transitórias. O supervisor de tarefa aplica fencing, aborta a execução e aguarda o hook de terminação.
- Foram adicionados testes para relógio regressivo, exceção local após resposta, estado desconhecido, erro não classificado, falha de rede e HTTP 503.
- Foi criada a definição inicial de imagem em `integrations/github-app/runner/Dockerfile`, com base PowerShell obrigatoriamente fixada por digest, engine confiável read-only, entrypoint fixo e usuário não-root. O script `build-runner-image.ps1` apenas constrói localmente; não publica nem envia imagens.
- Teste estático cobre o contrato da imagem. Build Docker real, escolha/validação do digest base, publicação e teste em Vercel Sandbox permanecem pendentes.
- CI automático do HEAD mais recente está aguardando execução/conclusão. Não iniciar workflows manuais nem publicação de imagem.

 
## CI automático — correção de heartbeat e runner contract (13/12/2026)

**Commit de código validado:** `6b5cccbc17e065bc6aaee5192be99a5c7b40d581`.

- Monorepo CI run `49059164599`: sucesso.
- 132/132 testes de contratos compartilhados.
- 206/206 testes do adaptador VS Code.
- 358/358 testes da GitHub App, incluindo os novos testes do heartbeat classificado e do contrato estático da imagem runner.
- Smoke test PowerShell: `Smoke tests: PASSED`.
- Build de todos os workspaces: sucesso.
- VS Code Extension CI run `49059164962`: sucesso em Ubuntu, Windows e validação/empacotamento VSIX.

**Total:** 696 testes automatizados aprovados (132 + 206 + 358), além do smoke test PowerShell. O HEAD atual posterior `716bde865cb50307e9ce1a0b8bb251b484e76051` contém apenas documentação em relação ao commit de código validado. Seus workflows automáticos foram enfileirados e ainda precisam concluir.

A validação não equivale a build Docker real, publicação de imagem, provisionamento Vercel Sandbox, instalação real da GitHub App ou E2E em PR externa.


## Atualização consolidada — 13/12/2026

**PR #127:** `feat/universal-quality-engine-lint-command-v1`, aberta/Draft, base `feat/docker-node-sandbox-image-build-v1`. HEAD documental observado: `5dae878363a7262d4534194bee3eca1d236675a7`. Último commit de código validado: `471336aee2c366bdfe893503df1ccc87d84396f2`.

### Implementado nesta sequência
- Contrato JSON único para `execute-capability`; runner fixo invoca `-OutputFormat Json`.
- Parser host-side valida envelope, schema, capability, allowlist, ordem, exit code, quantidade e tamanho de saída.
- Builder confiável substitui callback arbitrário na composição principal `runPostgresSandboxWorkerService`.
- Política Quality Gate é validada e copiada para snapshot antes do polling; digest do objeto completo deve coincidir com `grant.policySha256`.
- O host calcula `gate.passed` usando `evaluateQualityGate` compartilhado; o guest não controla política, decisão, provenance ou supressões.
- Supressões fornecidas pelo guest são bloqueadas; exceções de SDK/provider têm mensagens sanitizadas antes de publicação; o parser recebe apenas claims do grant, nunca bearer token.
- Smoke cobre stdout JSON do runner e CLI fail-closed quando não há etapa configurada.

### Validação do commit de código `471336a`
- Monorepo CI run `49174931517`: sucesso.
- 132/132 testes contratos; 206/206 VS Code engine adapter; 415/415 GitHub App.
- Smoke PowerShell: sucesso.
- Build de todos os workspaces: sucesso.
- VS Code Extension CI run `49174931516`: sucesso em Ubuntu, Windows e empacotamento VSIX.
- Total de testes automatizados: **753/753**, além do Smoke PowerShell.
- O HEAD documental `5dae878` atualiza apenas documentação; revalidar seus workflows antes de atribuir o mesmo resultado a esse SHA.

### Bloqueios reais restantes
1. Selecionar/revisar digest oficial da base PowerShell e executar Docker build real. O ambiente desta sessão não possui Docker CLI.
2. Construir e publicar imagem runner em registry autorizado; GHCR não foi publicado.
3. Incluir toolchain versionada/reproduzível na imagem. A imagem atual é apenas uma definição de layout, não contém evidência de ferramentas de todos os adaptadores.
4. Provisionar Vercel Sandbox e provar start/stop/cleanup, rede deny-all, limites e comportamento em restart.
5. Provisionar PostgreSQL hospedado e configurar TLS/credenciais no host.
6. Configurar GitHub App real, installation tokens e permissão revisada `Checks: write`.
7. Executar E2E com app instalada e PR externa, incluindo Check Run e stale-head handling.

PR permanece Draft e não mergeada. `main` permanece intacta; não houve deploy, push de imagem, alteração de permissões ou gravação de secrets.


## Atualização — Quality Gate e runner image smoke (13/12/2026)

**HEAD validado:** `8d13e32d1969577129ef74d1a02e03f65a49b0fa`.

- Monorepo CI run `49175787711`: sucesso; 132/132 contratos, 206/206 VS Code engine adapter, 417/417 GitHub App; Smoke PowerShell e build de todos os workspaces aprovados.
- VS Code Extension CI run `49175787584`: Ubuntu, Windows e empacotamento VSIX aprovados.
- Total: **755 testes automatizados aprovados**, além do Smoke PowerShell.
- O parser diferencia JSON inválido de limite agregado excedido e limita a saída estruturada a 4 MiB.
- `build-runner-image.ps1` agora executa, após o build local, um smoke do entrypoint real em container descartável sem rede, com workspace tmpfs não-root. O teste estático do script passou no CI.
- **Não confundir smoke do script com build real:** Docker CLI não está disponível nesta sessão; o script ainda não foi executado com Docker. Base digest, Docker build real, toolchain completa, push GHCR, sandbox Vercel, PostgreSQL hospedado e E2E externo permanecem bloqueios.
- PR #127 continua Draft e não mergeada; `main` intacta.


## Atualização — supervisor integrado worker + Check Run outbox (14/12/2026)

**HEAD validado:** `275acc95656ee8162e1702328c818994d4755d6d`.

- Novo `runPostgresSandboxWorkerHost` em `integrations/github-app/src/postgres-sandbox-worker-host.ts`, exportado por `src/index.ts`.
- Executa worker sandbox e outbox Probot no mesmo processo, usando um único pool PostgreSQL e AbortSignal interno compartilhado; exige mesma instalação GitHub App.
- Se qualquer loop falhar ou terminar antes do shutdown do host, aborta o peer, aguarda ambos e propaga erros agregados. O host continua responsável por Probot ingress, migrations, health/readiness, secrets e encerramento do pool.
- Testes dedicados cobrem shutdown pré-abortado, identidade divergente, argumentos obrigatórios e falha de inicialização com cancelamento do peer.
- CI do HEAD: Monorepo `49176766217` e VS Code Extension `49176766247` aprovados; 132 + 206 + 421 = **759 testes**, Smoke PowerShell e build de workspaces aprovados, Ubuntu/Windows/VSIX aprovados.
- O teste do supervisor ainda não é E2E com PostgreSQL real + GitHub App + VM real. Não há prova de deploy ou de operação com credenciais de produção.
