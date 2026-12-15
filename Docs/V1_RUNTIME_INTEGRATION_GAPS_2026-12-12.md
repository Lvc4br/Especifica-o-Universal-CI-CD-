

### Lease fencing — relógio do banco como autoridade
- `PostgresJobLeaseStore.renewJobLease` e `completeJob` agora usam `clock_timestamp()` no PostgreSQL para validade e expiração, em vez de comparar a validade com o timestamp informado pelo host.
- A geração da lease continua sendo a barreira de fencing; o relógio do banco passa a ser a autoridade temporal coerente com o dispatcher PostgreSQL.
- Testes de contrato SQL adicionados para renovação, conclusão e rejeição de lease expirado/supersedido. Ainda não executados; CI pendente.


### Worker grant consumption — cancelamento entre autorização e execução
- O worker revalida o sinal de shutdown depois da operação assíncrona de consumo do grant durável e antes do callback de execução. Isso cobre o intervalo em que PostgreSQL pode responder depois do encerramento do host.
- Um grant eventualmente consumido nesse cenário não autoriza iniciar código do projeto após shutdown; o job permanece sem finalização pelo worker cancelado e segue a recuperação durável por expiração/dispatcher.
- Teste de regressão adicionado com grant pendente e cancelamento concorrente; ainda não executado. Não há validação CI no HEAD desta alteração.


### Worker shutdown — prevenção de início tardio após cancelamento
- `runLeasedWorkerTask` agora verifica o `AbortSignal` dentro da microtask imediatamente antes de chamar o executor. Cancelamento ocorrido após dispatch, mas antes do início efetivo da tarefa, não entra no callback de consumo do grant nem em execução não confiável.
- O caminho de cancelamento continua aguardando `terminate("cancelled")` e não finaliza o job.
- Teste de regressão adicionado para a corrida; ainda não executado. Sem validação CI no HEAD desta alteração.

## Atualização incremental — outbox transacional de lease expirado
- Criada a migration `006_check_run_outbox.sql`, com FK para job, evento `lease_expired`, payload JSON, disponibilidade, tentativas, lock, entrega e índice parcial para itens pendentes. A unicidade `(job_id, event_type)` protege contra duplicação da intenção terminal.
- O dispatcher agora executa a transição para `failure` e a inserção da intenção no outbox dentro da mesma transação PostgreSQL. Assim, queda após o commit não perde a necessidade de publicar o Check Run; conflito de evento repetido não duplica a intenção.
- Testes de contrato foram adicionados para migration, idempotência e ordenação transacional. Não executados localmente nesta etapa.
- Pendente: consumidor do outbox com claim concorrente (`SKIP LOCKED`), backoff/retry, resolução segura dos dados de instalação/PR head, chamada ao `CheckRunPublisher` e marcação idempotente de entrega. Portanto, publicação ainda não é automática nem E2E.
- Nenhuma nova execução de Actions foi iniciada deliberadamente.

## Atualização incremental — publicação operacional de lease expirado
- Implementado no `CheckRunPublisher` o motivo operacional explícito `lease_expired`. Para jobs marcados como `failure` pelo dispatcher após esgotamento de tentativas, o Check Run pode ser concluído como falha operacional sem anexar um Quality Gate, findings ou artefato inexistente.
- O `PostgresCheckRunPublicationAuthorizer` autoriza esse caminho somente quando o registro exato de repositório/PR/SHA está em `failure`, possui `last_error_code = 'lease_expired'`, não mantém `lease_owner` nem `lease_expires_at` e registra ao menos uma tentativa. A publicação normal de Quality Gate continua exigindo artefato terminal e identidade worker/lease correspondente.
- Foram adicionados testes para publisher e authorizer, incluindo rejeição de motivo operacional em job que não esteja em falha.
- Limitação restante: o dispatcher ainda não chama automaticamente o publisher após marcar o job como falha; a composição webhook/worker/dispatcher/Check Run segue pendente. A nova rota é um contrato seguro e testável, não integração E2E ativa.
- Testes não executados e CI remoto não validado neste HEAD; credenciais/tokens permanecem indisponíveis conforme informado pelo mantenedor.
# V1.0.0 — auditoria de integração operacional

**Data:** 12/12/2026  
**Branch de auditoria:** `feat/universal-quality-engine-lint-command-v1`  
**Objetivo:** separar componentes implementados/testados isoladamente do produto que ainda precisa operar como um fluxo único.

## Resultado executivo

A fundação de segurança e os adaptadores principais existem no código e possuem cobertura automatizada relevante. Entretanto, o repositório ainda não contém a composição operacional completa que transforma os módulos em um serviço utilizável de ponta a ponta. A V1.0.0 não pode ser declarada concluída com base apenas nos checks de CI.

## Matriz de prontidão

| Camada | Estado verificado | Lacuna que impede V1.0.0 |
|---|---|---|
| Engine PowerShell / CLI | Implementado; capability CLI e testes smoke existentes | Gerar/publicar o artefato Quality Gate versionado a partir de uma execução real e validar o consumo pelo worker |
| VS Code | Extensão empacotada e checks Ubuntu/Windows aprovados no HEAD auditado | Teste de instalação/ativação em VS Code real e fluxo de execução local completo |
| Contratos compartilhados | Pacote TypeScript e contratos iniciais presentes | Fechar compatibilidade versionada entre Engine, App, worker e relatório; testes de contrato ponta a ponta |
| Webhook GitHub App | `createPostgresGitHubApp` agora compõe handlers Probot verificados com `PostgresOrchestrationStore`; testes usam pool PostgreSQL fake e verificam transação atômica | O entrypoint padrão `src/index.ts` continua passivo; host ainda deve criar Probot, fornecer pool/TLS/segredos, aplicar migrations e monitorar saúde |
| PostgreSQL / ingress | Store transacional, migrations e testes de integração PostgreSQL presentes | Host precisa provisionar pool/TLS/timeouts, aplicar migrations e injetar store; ainda não há configuração de produção verificada |
| GitHub Checks | Formatter, lifecycle, publisher, transporte e store de publicação implementados | Publisher não está conectado ao webhook nem ao resultado do worker; exige revisão explícita de permissões antes de habilitar `checks: write` |
| Dispatcher | Claim transacional com `SKIP LOCKED`, lease e grant durável | Falta processo/serviço de polling, configuração de chaves/política, entrega segura do grant e reconciliação do ciclo de vida |
| Worker | `runWorkerService` faz polling, valida identidade do lease, acopla heartbeat e exige consumo atômico do grant de uso único antes de chamar qualquer callback de execução; testes cobrem rejeição/replay, falha, shutdown e perda de lease | Ainda falta host concreto que implemente o consumidor durable, execute sandbox, produza/upload artefato e finalize com store/publisher reais |
| Sandbox remoto | Provider Vercel, SDK adapter, trusted source resolver e executor aprovado implementados/testados por mocks | Nenhuma execução real/hostil em VM foi comprovada; imagem confiável e toolchain não estão construídas/distribuídas |
| Dependências remotas | Política `deny-all` e bloqueio JavaScript prévio para dependências ausentes | Resolver dependências de forma reproduzível e offline para os ecossistemas suportados; não abrir egress irrestrito |
| Distribuição do runner | Script `uci-runner.ps1` existe e possui contrato de invocação | Falta imagem com layout, PowerShell, módulos e ferramentas fixadas; GHCR workflow/publicação depende de autorização |
| E2E / release | Testes unitários e integração PostgreSQL no CI | Falta fluxo real PR → webhook → job → dispatcher → grant → worker → VM → Quality Gate → Check Run, com cleanup e evidências |

## Evidências observadas no código

1. `integrations/github-app/src/index.ts` registra handlers passivos que apenas registram metadados.
2. `integrations/github-app/src/probot-runtime.ts` oferece `createGitHubApp` com store opcional. Com store ausente, continua em modo passivo; o host deve injetar os recursos.
3. `integrations/github-app/src/postgres-store.ts` implementa a transação de delivery + job, mas recebe um pool injetado.
4. `integrations/github-app/src/check-run-publisher.ts` exige transport, store e authorizer injetados e declara explicitamente que nenhum webhook/worker está conectado a ele.
5. `integrations/github-app/src/worker-dispatcher.ts` implementa a reserva de job e a emissão/persistência atômica do grant; é um primitivo de control plane, não um worker runtime.
6. `integrations/github-app/src/worker-runtime.ts` mantém heartbeat, e `leased-worker-task.ts` acopla uma callback cooperativa ao lease. Nenhum dos dois provisiona processo ou container por conta própria.
7. `integrations/github-app/src/worker-http-router.ts` é um handler Fetch; não registra rota, TLS, deployment, pool ou credenciais.
8. `integrations/github-app/src/github-vercel-sandbox-provider.ts` compõe checkout confiável e provider, mas ainda recebe SDK, token provider, imagem e executor confiável de fora.
9. `integrations/github-app/runner/uci-runner.ps1` é código-fonte; o layout da imagem e o conjunto de ferramentas continuam pendentes.
10. O README do GitHub App documenta explicitamente as composições não conectadas e a ausência de chamadas reais à API/VM.

## Ordem de execução obrigatória

### P0 — composição e contratos

- [ ] Criar composition root do GitHub App que injete pool PostgreSQL, migrations/health check, Probot handlers e token provider sem carregar segredos do repositório.
- [ ] Criar composition root do worker que faça polling controlado, claim/dispatch, transporte seguro do grant, consumo único, heartbeat e cancelamento.
- [ ] Definir o contrato único do artefato Quality Gate entre saída real do Engine, worker ingress e publisher.
- [ ] Conectar publicação de Check Run apenas depois de revisão de permissões e aprovação explícita; sem permissões adicionais por padrão.
- [ ] Adicionar testes de integração do composition root com Postgres real e transportes fake, incluindo reinício, retries, duplicidade e PR head superseded.

### P0 — execução remota confiável

- [ ] Construir imagem imutável com digest, runner, Engine, módulos PowerShell e toolchains aprovadas.
- [ ] Fechar estratégia de dependências offline/reprodutíveis; capability deve falhar antes da execução quando não houver dependências confiáveis.
- [ ] Provisionar Sandbox real com `persistent: false`, `networkPolicy: deny-all`, limites de recursos e identidade de serviço mínima.
- [ ] Validar checkout privado/fork com GitHub App real, sem executar scripts durante checkout.
- [ ] Provar terminação do processo e exclusão permanente da VM/snapshots em sucesso, falha, timeout, perda de lease e cancelamento.

### P0 — E2E e release

- [ ] Executar uma PR de teste real desde webhook até Check Run terminal, correlacionando delivery ID, job ID, SHA, lease generation, grant ID, execution ID e artifact.
- [ ] Testar PR sincronizada durante execução, duplicidade de webhook, worker morto, lease expirado, falha de banco, falha de sandbox e falha de cleanup.
- [ ] Validar instalação limpa da extensão e do Engine em Windows e Linux.
- [ ] Gerar inventário de dependências, auditoria de segurança, SBOM quando disponível, notas de release e evidência reproduzível.
- [ ] Só marcar V1.0.0 quando todos os gates acima tiverem evidência; caso contrário, publicar status honesto de release bloqueada.

## Restrições e autorizações

- Não fazer merge em `main` sem instrução explícita.
- Não alterar workflows, permissões, secrets ou configuração de publicação sem autorização explícita.
- Não conceder `checks: write` antes da revisão específica e aprovação do mantenedor.
- A imagem GHCR e seu workflow de publicação permanecem bloqueados até autorização explícita.
- Não habilitar execução remota enquanto imagem, dependências, isolamento, credenciais, cleanup e E2E não forem comprovados.

## Avaliação do prazo

31/12/2026 continua sendo o prazo-alvo solicitado, mas o caminho restante envolve composição de serviços, infraestrutura/credenciais, imagem de execução, dependências, sandbox real e E2E. A data não pode ser prometida como garantida. A prioridade é fechar primeiro as fatias verticais P0 e registrar imediatamente qualquer gate externo que impeça a release.


## Atualização incremental — composição Probot/PostgreSQL e worker loop

- `createPostgresGitHubApp` foi adicionado como factory injetável: liga os eventos Probot já verificados ao `PostgresOrchestrationStore`, sem criar pool, ler secrets ou executar migrations implicitamente.
- `runWorkerService` adiciona polling sequencial, heartbeat fenced, execução host-injetada e finalização host-injetada. Perda de lease, cancelamento e falha de terminação da VM nunca resultam em tentativa de finalização do job.
- Testes adicionais cobrem a composição Probot → transação PostgreSQL e a regra de não finalizar depois de lease perdido.
- Limite preservado: isso é composição de bibliotecas/adapters, não deployment. O host ainda precisa criar Probot, provisionar PostgreSQL/TLS, aplicar migrations, fornecer token provider e secrets, consumir o grant, provisionar VM real, persistir artefato e publicar Check Run sob permissão revisada.


### Reforço de autorização do worker

O loop agora exige `consumeGrant` como dependência obrigatória. O callback deve consumir atomicamente o grant durável e retornar `true`; qualquer outro resultado bloqueia a execução e produz falha controlada, sem chamar `execute`. Isso reduz o risco de executar duas vezes um grant replayado, mas o adaptador de produção que liga essa callback ao `PostgresExecutionGrantStore` ainda precisa ser composto e testado com PostgreSQL real.


### Publicação do resultado Quality Gate — avanço

Foi adicionado `PostgresQualityGateResultReader` e `publishStoredQualityGateResult`. O fluxo lê apenas artefato terminal persistido para job/worker/lease generation exatos, revalida a proveniência, consulta o SHA atual do PR, recusa revisão superseded, formata diagnósticos e delega a publicação ao `CheckRunPublisher` já existente (lock advisory, autorização e reconciliação remota).

**Limite atual:** o helper ainda depende de composição pelo host. É necessário injetar um `CheckRunPublisher` real com transport da instalação GitHub e implementação de `CheckRunPublicationAuthorizer`; o módulo não cria credenciais nem altera permissões. Também falta testar integração de ponta a ponta com PostgreSQL e API Checks reais.


### Autorização PostgreSQL e composição do publisher

Foi adicionado `PostgresCheckRunPublicationAuthorizer`: publicação queued exige job ainda queued; publicação running exige lease vivo com owner/generation exatos; publicação terminal exige artefato Quality Gate committed para o mesmo worker/generation e estado terminal. `createPostgresCheckRunPublisher({ pool, transport })` compõe esse authorizer com o advisory-lock store e o transport GitHub injetado.

**Ainda externo ao repositório/runtime:** provisionamento do pool e TLS, token de instalação e factory Octokit, aprovação explícita da permissão `Checks: write`, ligação da factory ao processo hospedado e teste real contra GitHub/PostgreSQL. Os handlers Probot permanecem sem publicação automática.


## Auditoria consolidada — 12/12/2026

Relatório geral: [PROJECT_STATUS_2026-12-12.md](PROJECT_STATUS_2026-12-12.md).

Snapshot auditado: PR #127 aberta/Draft, não mesclada; HEAD 94aed54e84a792cb54058897ee7bcb8eefebf8cb. Os checks do HEAD estavam todos queued: Monorepo CI 49027798636 e VS Code Extension CI 49027798523, além dos quatro check-runs de Windows, Ubuntu, typecheck/build/integration e empacotamento. Não há aprovação de CI para esse HEAD nesta consulta.

A camada de publicação agora tem leitor PostgreSQL de artefato terminal, finalizer com validação de proveniência e SHA atual, authorizer durável e factory que compõe store/lock/authorizer com transport injetado. Isso reduz o trabalho de integração, mas não prova operação: transport/token de instalação, composition root hospedado, autorização Checks: write e E2E real continuam pendentes.

A camada worker agora possui loop de polling/heartbeat, consumo obrigatório do grant e adaptador de consumo durável que vincula claims à reserva/lease. Ainda falta host operacional para executar o sandbox, fazer upload do artefato e finalizar em infraestrutura real.

Restrições preservadas: sem merge, sem alteração de workflows/permissões/secrets, sem GHCR e sem ativar execução remota.


## Restrição de credenciais GitHub — 12/12/2026

O mantenedor informou que o projeto está sem tokens/credenciais necessários para CI/CD e outras integrações/ações autenticadas no GitHub; a previsão é de retorno somente em janeiro de 2027. Até lá, priorizar desenvolvimento e validação local sem credenciais. Não considerar checks pendentes como aprovados nem tentar contornar a ausência de tokens. Na retomada, confirmar escopos/secrets e executar CI integral no HEAD atualizado antes de declarar validação. Data exata de retorno ainda não informada.


### Transportes HTTP do worker — avanço de código

`src/worker-http-client.ts` agora fornece transportes Fetch injetáveis para heartbeat e upload de artefato. Os clientes exigem origem HTTPS, usam paths canônicos, enviam bytes assinados inalterados, rejeitam redirects e validam respostas JSON limitadas. Isso fecha a ausência do adapter HTTP cliente básico entre o processo worker e os endpoints já implementados.

**Ainda pendente:** obtenção do HMAC secret no secret manager do runtime, wiring no worker host, cancelamento/timeouts/retries do host, deployment HTTPS dos endpoints e integração real com PostgreSQL. Os testes foram adicionados; no HEAD `483f702f7ef437b399ba09c85ac12726f4180c17`, os quatro checks automáticos estavam enfileirados/em execução, sem conclusão disponível. A indisponibilidade de tokens externos comunicada pelo mantenedor continua sendo uma restrição para etapas que dependam dessas credenciais; não marcar CI como aprovado antes dos resultados.


### Composition root do worker PostgreSQL — atualização

`runPostgresWorkerService` agora compõe o dispatcher PostgreSQL, o store de grants duráveis/consumo de uso único e o cliente HTTPS de heartbeat com `runWorkerService`. A identidade é uma única configuração do host, reutilizada no dispatcher. O loop propaga cancelamento ao Fetch de heartbeat; o cliente de artefato também aceita AbortSignal.

Isso fecha a composição local de dispatch → consumo do grant → heartbeat → callback de execução. Permanecem externos: provisionamento/migrations/TLS do PostgreSQL, secret manager, resolver de chave pública, callback de execução isolada, upload/finalização fenced do artefato, termination real de VM/processo, rotas HTTPS e deployment. Sem essas dependências, o worker não está operacional em produção.

## Atualização incremental — 12/12/2026 (continuidade)
- O finalizador de Check Run agora valida também a identidade do job solicitado (jobId) e a correspondência de repository e pullRequestNumber entre o artefato persistido e o job terminal.
- Foram adicionados testes de regressão para ID de job divergente e proveniência de PR divergente; em ambos os cenários, a publicação deve falhar antes de chamar o publisher.
- Esta alteração reduz o risco de publicar um resultado terminal sob contexto de job/PR incorreto. Não substitui a validação E2E com PostgreSQL e GitHub reais.
- Validação remota: não executada. Não há workflow run associado ao HEAD consultado; a indisponibilidade temporária de credenciais/tokens de CI/CD continua registrada.

## Atualização incremental — revalidação do artefato persistido
- O finalizador agora executa novamente o validador estrito compartilhado sobre o artefato lido do PostgreSQL antes de formatar/publicar o Check Run. Isso inclui schema, proveniência do job/PR/SHA/lease, estrutura dos diagnósticos, contagens, findings e consistência com o estado terminal.
- O contrato do validador foi reduzido para receber somente os campos de identidade durável que ele efetivamente utiliza, permitindo reutilização segura no ingress e no finalizador.
- Teste de regressão incluído: contagem de severidade adulterada no artefato persistido deve bloquear publicação sem chamar o publisher.
- O teste remoto continua pendente; nenhum CI verde é declarado enquanto não houver execução válida no HEAD atual.

## Atualização incremental — encerramento seguro do worker
- Corrigida uma lacuna no cancelamento externo: `runLeasedWorkerTask` agora aborta a tarefa e o heartbeat e aguarda o hook de terminação do sandbox/processo com motivo `cancelled` antes de retornar.
- O contrato de terminação do `WorkerService` foi ampliado para propagar esse motivo ao supervisor do ambiente de execução.
- Testes de regressão adicionados ao nível de tarefa e serviço: exigem a chamada de terminação e confirmam que cancelamento externo não grava resultado terminal do job.
- A recuperação continua sendo responsabilidade do lease durável/dispatcher; o worker cancelado não tenta finalizar um job possivelmente interrompido.
- Execução de testes e CI remoto ainda pendentes; não há validação verde declarada para o HEAD atual.

## Atualização incremental — limite de tentativas e recuperação de lease
- Revisado o fluxo transacional de `PostgresWorkerDispatcher`: leases expirados com `attempt_count >= maxAttempts` são marcados como `failure` antes da seleção de novo trabalho; a consulta de claim só seleciona jobs abaixo do limite e permite reapropriar leases expirados ainda elegíveis.
- Adicionado teste de regressão que verifica o limite configurado nos parâmetros SQL, as condições de elegibilidade e a ordem terminalização → claim. O teste complementa os casos existentes de concessão durável, fila vazia e rollback se a persistência do grant falhar.
- Limitação ainda aberta: a terminalização por esgotamento de tentativas grava `last_error_code = 'lease_expired'`, mas a publicação/atualização automática do Check Run para esse caminho ainda não está integrada ao ciclo real do worker. O finalizador de Quality Gate exige artefato terminal confiável; um job que nunca produziu artefato não deve receber um resultado de Quality Gate inventado. É necessário um caminho explícito de finalização operacional para timeout/abandono.
- Testes não foram executados neste ambiente; CI remoto não validado. Nenhum workflow, segredo ou permissão foi alterado.

 
### Consumidor durável do Check Run outbox — avanço incremental

Foi adicionado `PostgresCheckRunOutbox` para consumir os eventos `lease_expired` gravados atomicamente pelo dispatcher:

- claim em transação curta com `FOR UPDATE SKIP LOCKED`;
- fencing por UUID exclusivo do claim e `locked_until`, permitindo recuperar claims abandonados sem permitir que worker antigo confirme/reagende claim novo;
- publicação fora da transação via `CheckRunPublisher`, com `terminalReason: "lease_expired"` e sem fabricar artefato Quality Gate;
- retry exponencial limitado e persistência somente de códigos de erro sanitizados;
- resolver de contexto explicitamente injetado para instalação, repositório e SHA atual do PR.

A migration 007 adiciona `claim_token` e `locked_until`. Os testes cobrem SKIP LOCKED, recuperação de lock expirado, backoff, ausência de contexto confiável e fencing de worker obsoleto.

**Limite operacional:** ainda não existe scheduler/host implantado que execute o consumidor. O host precisa fornecer um resolver que consulte a instalação e o PR por API autenticada, o transport GitHub Checks de instalação e autorização revisada para `Checks: write`. O consumidor não é ligado aos handlers Probot nem executado automaticamente. Nenhum workflow, secret, permissão ou cobrança foi alterado. Os testes foram adicionados, mas não executados; CI não foi declarado verde.

 
### Resolver GitHub autenticado e composição por instalação

Foi implementado `GitHubCheckRunOutboxContextResolver`. Para cada evento ele:

- consulta o vínculo confiável repositório → instalação, fornecido pelo host;
- obtém token curto da instalação pelo `InstallationTokenAccess`;
- consulta o repositório e o PR pela API autenticada;
- valida ID/nome do repositório, número do PR e SHA atual antes de devolver o contexto de publicação;
- invalida o token em resposta 401 e propaga a falha para retry, sem repetir automaticamente operações de escrita.

Também foi criada `createInstallationCheckRunOutbox`, que compõe o consumer PostgreSQL, publisher, transport Checks e resolver autenticado em um processo escopado a uma instalação. O escopo impede que uma linha do outbox escolha outra instalação.

**Limite:** a composição ainda é uma biblioteca. O host precisa fornecer minter de token baseado em chave privada/secret manager, mapeamento confiável de instalação, factory de cliente Octokit compatível, pool PostgreSQL e scheduler/supervisor. Ainda não há processo implantado, wiring Probot, concessão `Checks: write`, teste com PostgreSQL real nem E2E contra GitHub. Testes adicionados, não executados neste HEAD.

 
### Registro durável de instalação ↔ repositório

Foi adicionada a migration 008 e `PostgresInstallationRepositoryStore`. A composição PostgreSQL do Probot agora mantém vínculos a partir de webhooks verificados:

- `installation.created`: registra os repositórios fornecidos no evento;
- `installation_repositories.added/removed`: ativa ou desativa os repositórios alterados;
- `installation.deleted`: desativa todos os vínculos da instalação;
- `pull_request.opened/synchronize`: atualiza o vínculo usando installation ID e repository ID do evento verificado.

O lookup só devolve um installation ID quando há exatamente um vínculo ativo para o nome do repositório; ausência ou ambiguidade retorna indefinido e bloqueia a publicação. `createPostgresGitHubApp` já compõe esse registry com o ingresso PostgreSQL.

**Limites:** ainda depende de migrations aplicadas e entrega real desses eventos à App. O registry não cria token, não consulta nem altera permissões e não ativa Check Runs. Testes adicionados, mas não executados neste HEAD.

 
### Supervisor sequencial do outbox

Foi criado `runCheckRunOutboxLoop`, que executa lotes sequenciais, impede sobreposição de claims, agrega contadores, reporta falhas ao callback do host e encerra novas consultas após `AbortSignal`, aguardando o lote em andamento terminar. O intervalo de polling possui limites validados.

**Limite:** o loop não é iniciado automaticamente pelo Probot e não constitui deployment. O host deve iniciar e supervisionar o processo, fornecer shutdown signal, pool, token minter e composição de instalação. O cancelamento não interrompe uma chamada GitHub já em andamento; o shutdown aguarda o lote atual. Testes adicionados, não executados neste HEAD.

 
### Teste integrado da composição do outbox

Foi adicionado um teste de composição com fakes determinísticos que percorre claim do outbox → lookup da instalação → leitura autenticada de repositório/PR → autorização durável → advisory lock PostgreSQL (simulado) → criação/atualização do Check Run → acknowledgement. Ele valida a ligação entre os componentes em processo.

Esse teste **não** substitui PostgreSQL real, concorrência entre processos, credenciais reais, GitHub API E2E nem prova de deployment. Ainda não foi executado neste ambiente.

### Token de instalação — fencing de invalidação

O cache agora impede que uma operação de mint iniciada antes de `invalidate` ou `clear` entregue seu token aos chamadores após a fronteira de invalidação. A operação antiga rejeita com `InstallationTokenInvalidatedError`; uma chamada posterior pode iniciar novo mint. Isso fecha uma corrida de credencial concorrente, mas não implementa o minter de produção nem substitui a integração com secret manager/Octokit.

Testes de regressão adicionados, não executados. Sem credenciais reais, chamadas GitHub, alterações de permissões ou deployment.

### Factory de worker ligada ao registry PostgreSQL

Foram adicionadas factories públicas que compõem o consumidor do outbox diretamente com `PostgresInstallationRepositoryStore`. Isso reduz a possibilidade de o host fornecer acidentalmente um resolver não confiável: a identidade da instalação vem do registry persistido, com bloqueio fail-closed para vínculo ausente/ambíguo e verificação do escopo fixo da instância.

A factory ainda recebe token provider e client factory autenticado do host; não implementa a emissão real do token nem cria/recupera segredos. Não inicia automaticamente pelo Probot e não é deployment. Teste de ausência de vínculo adicionado, não executado.

## Atualização incremental — correção de typecheck e isolamento de callback de lease (12/12/2026)

- O Monorepo CI automático no HEAD `d54610023d7a54043e20dd93c12be08ef2fa8f4a` falhou no passo de typecheck por erro de parser em `github-check-run-outbox-context.ts:100`: regex com escape duplicado no separador owner/repository. A execução parou antes das suítes de testes; o VS Code Extension CI do mesmo HEAD concluiu com sucesso, mas não cobre esse erro do GitHub App.
- Corrigida a expressão regular na branch da PR para aceitar o separador literal `/`, mantendo limites e rejeição de segmentos de navegação.
- Endurecido `runWorkerHeartbeatLoop`: exceções lançadas por `onLeaseLost` são tratadas como falha de telemetria, sem substituir o resultado `lease-lost`. Isso garante que `runLeasedWorkerTask` receba a perda de lease e execute o hook host-injetado de terminação.
- Adicionados testes de regressão para callback de notificação que lança exceção, tanto no loop isolado quanto na composição da tarefa.
- HEAD resultante: `095de688e425c10bd5131c820bab25b4a0019f22`; PR #127 continua Draft e não mesclada. A consulta de workflows para esse HEAD retornou lista vazia. Código e testes foram commitados; não foram executados localmente nem validados por CI nesse HEAD.
- Nenhum rerun manual foi disparado. Manter a restrição do mantenedor sobre tokens/CI: aguardar a retomada autorizada, sem burlar credenciais ou mudar workflows/permissões.

### Próxima ação técnica

1. Após disponibilidade autorizada do CI, confirmar que o typecheck passa na regex corrigida.
2. Executar suíte GitHub App completa e verificar os testes de lease-loss notification e terminação.
3. Revisar outros callbacks host-injetados em caminhos de segurança para garantir que observabilidade não interfira em cancelamento, fencing ou finalização.
4. Continuar a integração de composition root/worker real somente após manter os limites de autorização e isolamento existentes.

## Atualização incremental — callbacks de observabilidade do worker

- `runWorkerService` agora centraliza `onError` em `reportError`; exceções do logger não interrompem o polling, a espera de retry, o tratamento de perda de lease ou a tentativa única de finalização.
- Incluído teste para erro de polling com callback `onError` que também falha. O callback `onLeaseLost` já está isolado no heartbeat runtime, preservando o resultado fenced e a chamada de terminação.
- Implementação e testes commitados na PR #127; ainda sem execução local ou CI no HEAD atual. O comportamento precisa ser confirmado na próxima validação autorizada.

## Atualização incremental — typecheck e transporte Fetch (13/12/2026)

- Evidência do CI automático no HEAD `1ee96fd3d51a5894f8a593c27be2205d8b9cbd09`: o typecheck avançou até o workspace GitHub App e identificou (a) `JobState` não estreitado para `success | failure` na validação do finalizer e (b) Node `Buffer<ArrayBufferLike>` incompatível com `BodyInit` em dois transportes.
- Correção do finalizer: leitor customizado não pode introduzir estado `queued`, `running` ou `cancelled` na publicação de Quality Gate; o resultado é `not-ready` antes de qualquer publicação.
- Correção HTTP: heartbeat e artifact transport agora passam cópia ArrayBuffer dos bytes assinados para Fetch. Testes confirmam tipo de corpo e preservação byte-a-byte.
- HEAD com correções: `fccbbdeb451511c54a9ee11775884b4520399619`; workflow runs para esse SHA ainda não aparecem na consulta. Não há confirmação de typecheck/testes aprovados.
- As execuções automáticas da PR ocorreram após commits; nenhuma foi iniciada manualmente. Continuar sem reruns manuais e sem alterar orçamento/permissões.

## Auditoria incremental — consistência temporal de leases (13/12/2026)

- Fechada a dependência do relógio do worker nas decisões de expiração do `PostgresJobLeaseStore`: claim, seleção de leases expiradas, retry exhaustion, active-lease lookup, renewal, terminal completion e persistência de Quality Gate/nonce usam `clock_timestamp()`.
- O contrato de entrada ainda valida `now` para rejeitar timestamps inválidos, mas esse valor não é mais usado para conceder tempo adicional, invalidar uma lease válida ou aceitar uma conclusão após expiração.
- Cobertura adicionada para o caso de worker com relógio divergente durante o claim. A cobertura SQL é estática/contratual; ainda falta executar a suíte com PostgreSQL real e testar concorrência/relógio sob transação.
- Estado: código e teste commitados; execução local e CI pendentes. A PR permanece Draft; nenhuma mudança em `main`, permissões, secrets ou workflows.

## Auditoria incremental — validade do Execution Grant (13/12/2026)

- O `PostgresWorkerDispatcher` agora deriva `issuedAt` do `clock_timestamp()` retornado no claim, e não de `Date.now()`/relógio configurável do host.
- O TTL efetivo do grant é o menor entre o TTL solicitado e o tempo restante da lease medido pelo banco. Se a margem cair abaixo dos 30 segundos mínimos do protocolo, a transação reverte o claim e não grava o grant. Lease configurável mínima: 60 segundos.
- Teste de regressão atualiza o fake PostgreSQL para devolver o relógio autoritativo e uma lease com apenas 50 segundos restantes; o grant precisa expirar exatamente no limite da lease. Outro cenário exige rollback com apenas 20 segundos.
- Os testes foram escritos/atualizados, mas ainda não executados. Falta validação com PostgreSQL real e concorrência sob carga; não declarar CI verde.

## Auditoria incremental — caminho alternativo de grant durável (13/12/2026)

- O caminho `issueDurableExecutionGrant` agora deriva a validade de `getActiveLeaseWindow` no PostgreSQL, não do relógio do host. A assinatura usa `databaseNow`, TTL é limitado ao tempo restante da lease e janela inferior a 30 segundos falha fechada.
- A gravação do digest valida novamente a lease com `FOR UPDATE`, confirma `expiresAt <= lease_expires_at` e `issuedAt <= clock_timestamp()`. O caminho de consumo verifica assinatura usando o relógio do banco e revalida lease/consumo atomicamente.
- Teste de serviço cobre host clock em 1999 versus database clock em 2026 e lease com tempo insuficiente; teste de integração PostgreSQL verifica o limite de validade.
- Resta executar a suíte e integração em PostgreSQL real, além de validar os demais consumidores/implementações da interface `ExecutionGrantPersistence`. Nenhuma Actions iniciada manualmente.


## Auditoria incremental — relógio do worker heartbeat ainda não sincronizado

A revisão cruzada de `worker-dispatcher.ts`, `worker-service.ts`, `worker-runtime.ts`, `worker-heartbeat.ts` e `worker-http-client.ts` identificou uma lacuna distinta do uso de `clock_timestamp()` no PostgreSQL:

- O dispatcher recebe `database_now` no claim e usa esse valor para assinar o Execution Grant, mas não transmite uma âncora temporal ao runtime.
- O endpoint renova a lease usando `clock_timestamp()`, porém a resposta contém somente `leaseExpiresAt` e `leaseGeneration`; não devolve o horário autoritativo da renovação.
- O heartbeat runtime compara a expiração com `Date.now()` local e assina a requisição com o mesmo relógio local. Um worker com relógio adiantado pode declarar uma lease expirada prematuramente; um relógio atrasado pode continuar tentando operar quando a margem real já acabou. Uma alteração do relógio de parede durante a tarefa também altera essas decisões.
- Trocar isoladamente `Date.now()` por `performance.now()` não resolve, pois o timestamp HMAC e a expiração são horários de parede/servidor, não durações monotônicas.

**Correção necessária antes de considerar o heartbeat robusto:** propagar do claim uma âncora formada pelo `database_now` e pelo instante monotônico capturado imediatamente após a resposta do PostgreSQL; calcular o horário estimado do servidor por tempo monotônico decorrido; incluir `serverNow` autoritativo na resposta de cada renovação; recalibrar a âncora a cada resposta válida; e falhar fechado diante de âncora inválida, relógio monotônico regressivo ou resposta temporal inconsistente. A assinatura HMAC e o cálculo da janela de segurança devem usar o horário estimado do servidor, nunca `Date.now()`.

**Cobertura obrigatória:** relógio de parede do worker muito adiantado/atrasado; alteração do relógio de parede durante a execução; atraso entre claim e início do runtime; recalibração após heartbeat; resposta sem `serverNow`, timestamp não canônico ou expiração anterior ao horário do servidor; relógio monotônico inválido/regressivo. Atualizar fixtures e contratos de dispatcher, runtime, endpoint e Fetch transport em conjunto.

**Estado desta auditoria:** problema confirmado por leitura estática. Nenhuma correção parcial foi aplicada, para não mascarar a divergência entre timestamp HMAC e validade da lease. Testes não executados; CI não consultado/iniciado nesta etapa. PR #127 permanece Draft e sem merge.
### Implementação parcial — âncora temporal monotônica no heartbeat (12/12/2026)

Foi implementado um primeiro corte coordenado da correção:

- O dispatcher captura `performance.now()` imediatamente **antes** da consulta de claim e devolve essa âncora junto com o `database_now` do PostgreSQL. O instante monotônico anterior ao round-trip faz a estimativa avançar conservadoramente, em vez de subestimar o tempo real já decorrido.
- `runWorkerService` propaga a âncora ao runtime heartbeat.
- O runtime deixou de consultar `Date.now()`: calcula o horário estimado do servidor a partir do timestamp PostgreSQL e do tempo monotônico decorrido; usa essa estimativa para o timestamp HMAC e para a margem de expiração.
- A renovação SQL devolve `serverNow` junto com `leaseExpiresAt` e `leaseGeneration`; o cliente HTTP exige timestamp canônico.
- Após uma resposta válida, o runtime recalibra usando o horário do banco e conserva o instante monotônico de envio da requisição. O atraso de rede fica do lado conservador da estimativa.
- Testes atualizados/adicionados para âncora do dispatcher, resposta temporal, mudança do relógio de parede, relógio monotônico regressivo e ausência de `serverNow`. O harness de `runLeasedWorkerTask` também foi migrado para o contrato de relógio monotônico e âncora obrigatória.

**Ainda pendente:** validar typecheck e suíte GitHub App quando o CI/ambiente local estiver autorizado; executar integração PostgreSQL real; revisar a validação HMAC do endpoint em ambientes onde o relógio do host da API difere do PostgreSQL; verificar comportamento com latência extrema e jitter. O código foi escrito, mas não foi executado. Não declarar a correção validada nem a V1.0.0 pronta.


### Alinhamento do relógio HMAC do endpoint de heartbeat (12/12/2026)

A revisão identificou que verifyWorkerRequest usava Date.now() por padrão, embora o worker agora assine com horário estimado a partir do PostgreSQL. Isso poderia rejeitar heartbeats válidos quando o relógio do host da API divergisse do banco.

- renewWorkerHeartbeat usa PostgreSQL clock_timestamp() como relógio padrão quando options.now não é injetado.
- O relógio é consultado de forma assíncrona somente depois que o HMAC é verificado; requisições sem assinatura válida não consomem conexões PostgreSQL para consultar a hora.
- A conexão usada para obter o horário é liberada em finally, inclusive quando a consulta ou a validação do timestamp falha.
- verifyWorkerRequest aceita relógio assíncrono e só avalia a janela temporal após validar a assinatura; a injeção explícita continua disponível para testes determinísticos.
- Foram adicionados testes para skew à frente/atrás, limite excedido, timestamp inválido, liberação da conexão e ausência de consulta ao banco para HMAC inválido.

**Validação:** alterações commitadas na branch; testes não executados. Ainda faltam typecheck, suíte integral, integração com PostgreSQL real e revisão do restante da composição de produção. A proteção temporal continua provisória até validação autorizada.

### Correção de inferência TypeScript em runLeasedWorkerTask (13/12/2026)

A falha observada no Monorepo CI apontou inferência inconsistente da união discriminada retornada por `taskOutcome` e pela composição de `Promise.race`. O código agora declara explicitamente `TaskOutcome` (`cancelled`, `completed`, `failed`) e `FirstOutcome` (incluindo heartbeat e cancelamento externo), tipa a promessa do executor e a lista de resultados concorrentes, preservando o narrowing de `kind` sem remover caminhos de cancelamento ou propagação de erro.

**Validação:** correção commitada em `2928f3e15c35cc6b2f26c11ab78e7885f3a130f7`. Nenhum workflow foi encontrado para esse SHA nos eventos `push` e `pull_request`; testes/typecheck não foram executados. A correção é uma resposta estática ao erro reportado, ainda não comprovada por execução. Não iniciar Actions manualmente enquanto a restrição de credenciais estiver vigente.

### Falha inesperada do heartbeat — fail-closed (13/12/2026)

A revisão adicional identificou que uma rejeição inesperada de `runWorkerHeartbeatLoop` poderia rejeitar o `Promise.race` sem abortar/terminar a tarefa executora. O wrapper agora converte falha inesperada do heartbeat em perda de lease (`lease-expired`), aborta a tarefa, notifica a perda de forma isolada e aguarda a terminação do host. Foi adicionado teste de regressão com relógio monotônico que lança exceção.

**Validação:** commits `c1b7a4c`, `a65346c` e `c9b1115`. Teste e typecheck ainda não executados; o tratamento é fail-closed por revisão estática e permanece pendente de execução.

### Precedência da perda de lease sobre cancelamento da tarefa (13/12/2026)

Foi corrigida uma corrida no `runLeasedWorkerTask`: ao detectar perda de lease, o heartbeat aborta a tarefa; a tarefa pode então resolver como `cancelled` antes de o resultado `lease-lost` do heartbeat vencer o `Promise.race`. O wrapper agora verifica primeiro a razão de perda já registrada e devolve `lease-lost`, aguardando a terminação com a razão correta. Assim, cancelamento cooperativo não mascara perda de lease nem altera a contagem/telemetria do worker.

**Validação:** commit `b16dbc5ef3ed5f002f00fce04df15bce1dfb8bff`. O teste existente de lease stale já exercita executor abortado; testes ainda não executados.

### Prioridade de lease loss sobre cancelamento cooperativo (13/12/2026)

A revisão do wrapper encontrou a corrida em que o callback de perda de lease abortava a tarefa, e a tarefa podia resolver como `cancelled` antes da promessa de heartbeat resolver como `lease-lost`. O wrapper passou a consultar `leaseLossReason` antes de classificar o primeiro resultado da corrida. Isso preserva a razão de fencing e impede que a perda de lease seja reportada como shutdown comum. Commit `b16dbc5ef3ed5f002f00fce04df15bce1dfb8bff`. O teste de lease stale existente cobre a interrupção cooperativa, mas não foi executado nesta sessão.

### Validação CI do worker e GitHub App (13/12/2026)

A rodada final no HEAD `c2d70095f7c299210541df6774a3295c74c115a3` concluiu com Monorepo CI verde. Typecheck, contratos compartilhados, adaptador VS Code, 351 testes da GitHub App (incluindo integração PostgreSQL), smoke test PowerShell e build geral passaram. O VS Code Extension CI também concluiu com sucesso em Ubuntu, Windows e empacotamento VSIX. Runs: `49057395421` e `49057395423`.

A falha anterior de 14 testes da GitHub App foi eliminada; a suíte final registrou 351/351 aprovados. Permanecem fora do escopo dessa validação o deployment real do worker/control plane, instalação real da GitHub App, sandbox provisionado, runner image publicada e E2E em PR externa.
 
### Heartbeat transport classification and runner image build definition (13/12/2026)

The heartbeat loop now retries only the exported `WorkerHeartbeatTransportError`. The built-in HTTP transport marks network failures and HTTP 408/429/5xx as retryable; unexpected statuses, malformed payloads, unknown response states, local clock failures and fencing mismatches are not retried as transport failures. Regression tests cover these paths. This prevents local/protocol faults from being hidden by retries while preserving bounded retry for explicitly classified transport failures.

A first digest-gated Dockerfile and local-only build script now define the isolated runner image layout. The image packages the trusted engine and fixed runner entrypoint, uses a non-root identity and read-only engine files. No base digest has yet been approved, no Docker build has run, and no image has been published or tested in Vercel Sandbox. CI for the latest branch head is pending; no manual workflow was started.

 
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


## Validação automática do HEAD — 13/12/2026

**Commit:** `6a55f83c6e596e4d514d7bc800bca864c9718463`  
**PR:** #127 — aberta como Draft; sem merge e sem alterações na `main`.

Os quatro check-runs associados exatamente a este SHA concluíram com sucesso:

- Monorepo — typecheck, build e testes de integração: sucesso (run `49161347143`).
- VS Code — testes em Windows: sucesso.
- VS Code — testes em Ubuntu: sucesso.
- Validação e empacotamento da extensão VS Code (VSIX): sucesso.

A suíte do Monorepo executou typecheck de todos os workspaces, testes de contratos compartilhados, adaptador VS Code, GitHub App, smoke test PowerShell e build de todos os workspaces. Isso valida o snapshot de código deste commit nos ambientes automatizados configurados.

**Não confundir CI verde com release operacional.** Permanecem pendentes: composition root hospedado e supervisionado, provisionamento PostgreSQL/TLS e migrations, secrets e credenciais reais da GitHub App, aprovação explícita de `Checks: write`, imagem runner construída e publicada por digest, execução real em Vercel Sandbox, dependências reproduzíveis/offline e E2E de PR externa até Check Run terminal com evidência de cleanup.

Nenhuma Action foi iniciada manualmente nesta etapa. Não houve alteração de workflows, permissões, secrets, publicação de imagem, deploy, merge ou alteração da `main`.

## Incremento — contrato JSON do runner e avaliação Quality Gate no worker (13/12/2026)

- O entrypoint `uci-runner.ps1` passa `-OutputFormat Json` ao engine. O comando `execute-capability` emite um envelope único e estrito com schemaVersion, capability, exitCode e diagnostics; execução não aprovada ou sem etapa allowlisted executada gera diagnóstico bloqueante e exit code 1.
- `runPostgresSandboxWorkerService` deixou de aceitar um `buildArtifact` arbitrário. A composição usa o novo `createTrustedQualityGateArtifactBuilder`, que valida o envelope JSON, valida cada diagnóstico com o contrato compartilhado, limita tamanho/quantidade, verifica a ordem/allowlist assinada e gera falhas do lado do host para JSON inválido, saída ausente ou execução incompleta.
- A política é obtida de `dispatch.policy.qualityGate`. O digest de todo o objeto de política é recalculado e comparado com `grant.policySha256` antes da avaliação; o worker executa `evaluateQualityGate` compartilhado. O guest não define `gate.passed`, política ou proveniência.
- O finalizer passa o objeto dispatch completo ao builder para validar binding e digest, além da lease ativa. Testes de parser cobrem aprovação, finding bloqueante, JSON inválido, saída ausente, política divergente e envelope com exit code inconsistente.
- Smoke PowerShell foi ampliado para verificar que uma capability não configurada gera somente JSON válido e falha fechada.
- Dependência do pacote de contratos compartilhados adicionada ao workspace GitHub App e ao lockfile.
- **Validação pendente neste commit:** CI automático ainda precisa executar typecheck, suíte GitHub App, smoke PowerShell e build. Não houve execução local nem E2E real. A configuração operacional do worker deve incluir `qualityGate` dentro de `dispatch.policy`; sem isso, o worker não publica artefato e a lease segue a recuperação durável.
- Continuam externos: PostgreSQL hospedado, credenciais GitHub App, sandbox Vercel real, imagem runner construída/publicada por digest e E2E em PR externa.


## Validação automática — runner JSON e Quality Gate host-side (13/12/2026)

**HEAD validado:** `b8b087d70cfb1c32d3eefba1dec59696d433a981`.

- Typecheck de todos os workspaces: sucesso.
- Contratos compartilhados: 132/132 testes.
- Adaptador VS Code: 206/206 testes.
- GitHub App: 413/413 testes, incluindo parser JSON do runner, binding do digest de política, falha fechada para saída ausente/inválida e snapshot da política.
- Smoke PowerShell: `Smoke tests: PASSED`, incluindo o runner chamando engine com `-OutputFormat Json` e o CLI emitindo envelope JSON fail-closed quando não há etapa configurada.
- Build de todos os workspaces: sucesso.
- VS Code Extension CI: Ubuntu, Windows e empacotamento VSIX aprovados.

A política Quality Gate é validada e copiada para snapshot privado na criação do builder; configuração ausente/inválida impede a inicialização do worker antes de polling/claim. O JSON de saída agregado é limitado a 4 MiB, para manter o artefato resultante abaixo do limite de transporte de 5 MiB.

**Limites da evidência:** não houve build Docker, push de imagem, execução real Vercel Sandbox, PostgreSQL hospedado, GitHub App instalada em produção ou E2E com PR externa. A PR #127 continua Draft e não mergeada.


### Hardening adicional — supressões de diagnóstico não confiáveis (13/12/2026)

A revisão do parser encontrou uma tentativa de bypass possível se um processo do PR pudesse enviar `suppression.expiresAt` no próprio diagnóstico: o avaliador compartilhado honra supressões válidas no futuro. O parser do worker agora rejeita toda supressão fornecida pelo guest e gera um diagnóstico de erro host-side `CAPABILITY_DIAGNOSTIC_SUPPRESSION_UNTRUSTED`. Apenas fontes de política/configuração confiáveis do host podem fornecer supressões. Teste regressivo garante que um finding error com expiração em 2099 continua bloqueante e mantém `suppressedCount=0`. Validação CI pendente para este commit.


### Redação de exceções do provider no artefato público (13/12/2026)

A revisão identificou que `Error.message` de SDK/HTTP pode incluir bearer tokens, signed URLs ou corpos de resposta. O parser agora publica apenas o nome de classe validado (regex limitada) e uma mensagem genérica; detalhes de exceção permanecem restritos aos logs protegidos do host. Regressão cobre mensagem contendo token e URL assinada e garante que nenhum fragmento seja publicado. **CI no commit 471336a:** 414/414 testes GitHub App, 132/132 contratos, 206/206 testes VS Code, Smoke PowerShell e build integral passaram; Ubuntu, Windows e VSIX também passaram.


## Runner image build-script hardening — 13/12/2026

- `build-runner-image.ps1` now runs a disposable local image smoke after `docker build`: network disabled, non-root UID/GID tmpfs workspace, engine initialization and real fixed entrypoint invocation. It validates the strict JSON fail-closed response for an unconfigured capability.
- Static regression test covers offline networking, tmpfs ownership, JSON parsing and expected blocking diagnostic.
- CI on HEAD `8d13e32d1969577129ef74d1a02e03f65a49b0fa`: Monorepo CI run `49175787711` and VS Code Extension CI run `49175787584` both succeeded. Test counts: 132 contracts + 206 VS Code + 417 GitHub App = 755; Smoke PowerShell and all-workspace build passed; Ubuntu, Windows and VSIX passed.
- This does **not** mean a Docker image was built: the current session has no Docker CLI and no official base digest has been selected. Registry publication, full toolchain manifest, real Vercel VM, hosted PostgreSQL and external E2E remain pending.


## Supervisor de runtime — worker sandbox e Check Run outbox (14/12/2026)

- Adicionado `runPostgresSandboxWorkerHost` para iniciar e supervisionar o worker e o consumidor da outbox na mesma unidade de processo.
- Compartilha pool PostgreSQL, instalação GitHub App e sinal de shutdown; valida a igualdade da instalação antes de iniciar os loops.
- Falha/retorno inesperado de um loop aborta o outro e aguarda ambos. O helper não assume handlers de sinal do processo, lifecycle do Probot ingress, migrations, readiness/health, secrets ou fechamento do pool; essas responsabilidades permanecem explicitamente no host de deployment.
- Testes no Monorepo CI passaram no HEAD `275acc9`, mas exercitam shutdown pre-abortado e falha controlada com pool fake, não uma implantação integrada.
- CI: 759 testes (132 contratos, 206 VS Code, 421 GitHub App), Smoke PowerShell e build geral aprovados; VS Code Ubuntu/Windows e VSIX aprovados.
- Bloqueios externos/infra: Docker build e smoke em container ainda não executados; base image digest não fixado; imagem não publicada; Vercel Sandbox real não provisionado; PostgreSQL hospedado e GitHub App de produção não configurados; E2E com PR externa ausente.
