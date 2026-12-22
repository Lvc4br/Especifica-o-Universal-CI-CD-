# Roadmap

## Concluído
- [x] CLI, configuração, validação estrutural, detecção e plano JSON.
- [x] Executor de processos sem shell intermediário, aprovação explícita e timeout.
- [x] Relatórios JSON, stdout/stderr, exit code e duração.
- [x] Adaptadores iniciais Python e JavaScript/TypeScript.
- [x] Adaptadores iniciais Go: vet, test e build.
- [x] Adaptadores iniciais Rust: format check, test e build.
- [x] Adaptadores iniciais C#/.NET: format check, test e build.
- [x] Adaptadores iniciais Java Maven/Gradle: validate/check, test e package/build.
- [x] Testes de contrato para detecção/planejamento e mapeamento de comandos desses ecossistemas.
- [x] CLI pode operar em diretório externo com -ProjectPath, separando ferramenta e projeto-alvo.

## Próximas etapas prioritárias
## Universal Quality Engine
- [x] Comando CLI `lint` independente, reutilizando adaptadores estáticos allowlisted.
- [x] Planejamento de lint sem execução por padrão; execução exige `-Approve`.
- [x] Separar semanticamente lint, análise de código, build, testes, segurança e auditoria estrutural em capabilities independentes no catálogo e no planejador.
- [x] Auditor estrutural inicial somente leitura, com regras declarativas de arquivos/diretórios obrigatórios, caminhos proibidos e prefixos arquiteturais proibidos, limite de varredura e rejeição de traversal.
- [x] Definir contrato tipado e JSON Schema versionado para diagnósticos normalizados, com validador estrito e proteção de caminhos.
- [x] Fazer o auditor estrutural emitir achados no formato do contrato comum.
- [x] Integrar os primeiros produtores nativos de diagnósticos normalizados de ponta a ponta: Ruff, RuboCop e Stylelint (Lint).
- [ ] Expandir a normalização nativa para os demais adaptadores de Lint e análise estática.
- [x] Implementar avaliador Quality Gate fail-closed, política tipada/versionada, bloqueio por severidade e supressões com validade.
- [x] Integrar Quality Gate ao executor local: diagnósticos isolados por RunId, decisão antes de delivery e bloqueio de artefatos quando a política falhar.
- [x] Exibir no dashboard VS Code o resultado mais recente do Quality Gate, com estado, horário, severidades e bloqueios.
- [x] Testar isolamento contra diagnósticos antigos e bloqueio/liberação de delivery com fixtures de integração.
- [x] Adicionar histórico de execuções de qualidade por capability no dashboard VS Code (últimas 30 execuções válidas, com status agregado por etapa).
- [ ] Publicar resultados por capability em GitHub Checks e incluir histórico/status equivalente nos relatórios CLI.
- [x] Documentar a fronteira de confiança, autenticação HMAC, replay protection, fencing de leases e sequência de integração do worker GitHub App.
- [x] Implementar autenticação HMAC de workers, assinatura do corpo bruto, janela temporal, limite de payload e consumo durável de nonce PostgreSQL.
- [x] Implementar grants Ed25519 vinculados à lease, política e capabilities aprovadas.
- [x] Persistir grants no PostgreSQL com emissão transacional, digest do token, consumo único e revogação durável.
- [x] Implementar reserva atômica no dispatcher e emissão durável do Execution Grant vinculada à lease ativa.
- [ ] Integrar consumo do grant ao ciclo de vida do worker implantado e implementar gestão/rotação operacional de chaves.
- [ ] Provisionar implementação real de runner efêmero isolado e executar somente o plano aprovado sem expor tokens ao código do PR.
- [ ] Fixtures reais de lint por linguagem e matriz Windows/Linux.


- [x] Fixtures reais de Go, Rust, .NET e Maven executadas pelo pipeline em CI Ubuntu.
- [ ] Expandir validação real para Windows, Gradle e os demais ecossistemas.
- [x] Descoberta e execução individual de projetos em workspaces/monorepos.
- [ ] Wrappers (mvnw/gradlew) e seleção de soluções .NET específicas.
- [x] Validação estrutural expandida, com tipos e propriedades adicionais restritos.
- [ ] Validação integral usando motor JSON Schema.
- [ ] Testes unitários e integração dedicados por módulo.
- [x] Histórico de execuções JSON.
- [x] Exportação de relatórios HTML e Markdown.
- [ ] Cobertura consolidada e tendências históricas.
- [ ] Cancelamento interativo e limites de memória/CPU.
- [ ] Sandbox real para projetos não confiáveis.

## Adaptadores iniciais adicionados nesta etapa
- [x] PHP/Composer (lint/test/build via scripts e validação do manifesto).
- [x] Ruby/Bundler (RuboCop/RSpec/check).
- [x] Lua (Luacheck/Busted).
- [x] C/C++ com CMake/CTest.
- [x] Kotlin via Gradle.
- [x] Swift Package Manager.
- [x] Dart (analyze/test/compile).

Esses adaptadores estão implementados no planejador/executor, mas ainda não foram validados por fixtures reais.

## Adaptadores ainda ausentes
- [x] PHP/Composer scripts e validação do manifesto (adaptador inicial).
- [x] Ruby/Bundler com RuboCop/RSpec (adaptador inicial).
- [x] Lua com Luacheck/Busted (adaptador inicial).
- [x] HTML: validação inicial com HTMLHint.
- [x] CSS: lint inicial com Stylelint.
- [ ] Acessibilidade automatizada e auditorias visuais.
- [x] SQL lint inicial com SQLFluff.
- [ ] SQL com banco configurado e fixtures isoladas.
- [x] Varredura inicial de segredos com Gitleaks.
- [x] Varredura inicial de vulnerabilidades e misconfigurações com Trivy.
- [x] SAST inicial com Semgrep.
- [x] Verificação de vulnerabilidades conhecidas com OSV-Scanner.
- [ ] SAST específico por linguagem e verificação de licenças.
- [x] Empacotamento local do código-fonte em ZIP com exclusões de dependências, caches e arquivos sensíveis comuns.
- [ ] Publicação remota, cache, paralelismo e deploy com aprovação separada.

## Critério de suporte
Uma linguagem só será considerada validada após execução real de fixture reproduzível, em Windows e Linux quando aplicável. A existência de um adaptador e testes de contrato não prova, por si só, compatibilidade integral com todo projeto daquele ecossistema.


## Política de validação desta fase
- A campanha formal de testes abrangentes e adversariais continua pendente até o congelamento das funcionalidades.
- O workflow legado `.github/workflows/ci.yml` permanece manual (`workflow_dispatch`) e não deve ser confundido com os workflows de PR.
- `.github/workflows/monorepo-ci.yml` e `.github/workflows/vscode-extension.yml` executam em pull requests quando os caminhos declarados mudam; ambos incluem documentação de engenharia, status, segurança, README e changelog entre os gatilhos.
- No último baseline validado `d84e3e9225ba5a4a591b53a0b6c2876cdc867456`, Monorepo CI run `51113074282` e VS Code Extension CI run `51113074184` passaram. Os cinco jobs concluíram com sucesso: testes da extensão em Ubuntu/Windows, empacotamento/integridade VSIX + npm audit + SBOM, typecheck/build/testes dos workspaces com PostgreSQL e smoke PowerShell em Ubuntu/Windows. Artefatos: VSIX `17569787554`, SBOM `17568734627`, npm audit `17570333260`. Depois desse baseline ocorreram apenas atualizações documentais; ainda não há nova execução de CI associada a esses commits. A evidência é específica do baseline e dos jobs executados; não substitui campanha completa, testes manuais, revisão independente ou validação de todos os adaptadores.
- Validações pontuais indispensáveis para corrigir regressões podem ser feitas durante o desenvolvimento, mas não substituem a campanha final.


## Distribuição para testadores beta
- [x] Documentação de distribuição, requisitos, instalação de avaliação e orientações de segurança.
- [x] Modelos padronizados de issue para bugs e sugestões.
- [x] Política inicial de reporte responsável de vulnerabilidades.
- [x] Workflow de empacotamento de release corrigido.
- [x] Escolher e adicionar licença MIT explícita ao repositório.
- [ ] Validar instalação limpa em Windows e Linux.
- [ ] Executar campanha final de testes e revisão de segurança antes de convidar testadores.
- [ ] Publicar primeira beta com notas de versão, matriz de compatibilidade e limitações conhecidas.

- [x] Criar persistência PostgreSQL para nonces de workers com chave única composta e testes de duplicidade/rollback.
- [x] Implementar ingresso HTTP autenticado e aceitação transacional de artefatos/conclusão de lease com fencing.


## Worker GitHub App — segurança e execução remota

- [x] Verificação HMAC de requisições sobre bytes brutos e nonce durável.
- [x] Ingresso HTTP Fetch API com HTTPS obrigatório, limites de payload e respostas genéricas.
- [x] Persistência atômica de nonce, artefato confiável e conclusão de lease com fencing.
- [x] Assinador exato de requisição no lado do worker.
- [x] Contrato Ed25519 de Execution Grant vinculado a worker/job/repositório/PR/head/lease/policy/capabilities e expiração.
- [x] Serviço durável de emissão, consumo único e revogação de grants, vinculado ao lease ativo e à política aprovada.
- [ ] Worker efêmero isolado com checkout exato por SHA, sem segredos/tokens acessíveis ao código da PR.
- [ ] Route registration/deployment no control plane, gestão/rotação de chaves e auditoria operacional.
- [ ] Outbox/reconciliação e publicação automática de GitHub Check Runs atrás de feature flag.
- [ ] Revisar e aprovar separadamente a permissão GitHub App \`Checks: write\` antes de ativar publicação.


### Worker orchestration — atomic dispatch foundation

- [x] Claim one queued/expired job with PostgreSQL row locking and fencing generation.
- [x] Issue a short-lived Ed25519 Execution Grant bound to the exact repository, PR head, worker, job and lease generation.
- [x] Persist the grant digest and lease claim in one transaction; roll back both on grant persistence failure.
- [x] Implementar heartbeat HMAC com nonce durável e renovação transacional da lease (rota ainda precisa ser registrada no host).
- [x] Implementar cliente/assinador HMAC do worker, roteador HTTP Fetch API e contratos de heartbeat/artefato autenticados.
- [ ] Registrar e implantar a rota no host de produção, com TLS, rate limits, segredos e pools.
- [ ] Add cancellation, timeout handling, retry backoff and durable dispatch reconciliation.
- [ ] Provision ephemeral isolated execution environments and run only granted capabilities.
- [ ] Wire validated terminal artifacts to GitHub Check Runs after separate permission approval.

O dispatcher continua sendo um componente PostgreSQL injetável: a reserva/grant atômica está implementada, mas ele ainda não está registrado no runtime Probot de produção e não executa código não confiável.


### Worker lifecycle — HTTP integration layer

- [x] Expor roteador Fetch API unificado para ingresso de artefatos e heartbeat.
- [x] Exigir HTTPS, caminhos canônicos, JSON e limites de corpo no heartbeat.
- [x] Manter autenticação HMAC e renovação transacional com nonce de uso único.
- [ ] Registrar a rota no host de produção e configurar TLS, rate limits, segredos e pools.
- [x] Implementar loop de heartbeat no worker com retry limitado, margem de segurança e cancelamento cooperativo.
- [x] Ligar a perda de lease ao AbortSignal da tarefa e ao hook injetável de encerramento do host.
- [ ] Implementar e validar o supervisor de processo/container no runner isolado.
- [x] Implementar contratos e adapters de provider/SDK Vercel Sandbox, resolver de fonte exact-SHA e executor de capabilities com entrypoint fixo.
- [ ] Provisionar runner efêmero real, executar apenas capacidades autorizadas e comprovar isolamento em ambiente controlado.


- [x] Criar assinador HMAC do heartbeat no lado do worker, compatível com o verificador do control plane.
- [x] Implementar loop de heartbeat com margem de renovação, retry limitado de transporte e parada cooperativa via AbortSignal.


### Runner provider boundary

- [x] Definir contrato injetável de provider/handle para runner efêmero.
- [x] Verificar Execution Grant e vínculo exato antes de provisionar compute.
- [x] Encaminhar ao provider somente claims aprovadas, capabilities allowlisted e limites de recursos; não encaminhar bearer grant.
- [x] Implementar timeout de provisionamento (120 s) e execução, cancelamento, encerramento e descarte do handle; testar cancelamento durante startup.
- [x] Criar base do adapter Vercel Sandbox com `persistent: false`, `networkPolicy: deny-all`, validação de imagem digest-pinned, limites de arquivos/bytes, alocação de recursos compatível e teto de sessão Hobby de 45 minutos.
- [x] Implementar binding do SDK real Vercel Sandbox e adapter testado; o peer opcional exige Node.js 22.19.0+ quando habilitado.
- [x] Implementar resolver confiável GitHub exact-SHA com verificação de PR aberto/head antes e depois, suporte a fork source repository, integridade de blobs, rejeição de symlink/submodule e limites de leitura.
- [x] Compor resolver GitHub com Vercel Sandbox; validar SHA, paths e limites antes de provisionar compute.
- [x] Implementar adapter executor de capabilities com entrypoint fixo `/opt/uci/bin/uci-runner`, argumentos allowlisted, deadline, cancelamento, fail-fast e limite de saída.
- [x] Implementar comando PowerShell `execute-capability` (plan-only por padrão, aprovação explícita, capability filter exato, sem delivery/Quality Gate).
- [x] Implementar entrypoint PowerShell `integrations/github-app/runner/uci-runner.ps1` com argumentos fixos, ambiente mínimo, validação do workspace e timeout/cancelamento do processo.
- [ ] Empacotar runner em imagem com script em `/opt/uci/bin/uci-runner`, engine/módulos em `/opt/uci/engine` e toolchain pré-instalado; workflow de publicação depende de autorização explícita do mantenedor.
- [ ] Definir e implementar resolução segura de dependências (cache offline verificado ou etapa isolada de fetch), sem abrir egress irrestrito ao código do PR; política inicial documentada em `integrations/github-app/DEPENDENCY_RESOLUTION_POLICY.md`.
- [ ] Testar encerramento forçado de árvore de processos e limpeza após falha/crash do worker.

- [x] Registrar ADR de segurança para VM/microVM descartável, exclusiva por job, com checkout exato, isolamento de credenciais, limites de rede/recursos e critérios de aceitação.
- [x] Documentar a separação entre o Docker Sandbox local do VS Code e o worker remoto do GitHub App.
- [x] Selecionar Vercel Sandbox como primeiro provider candidato documentado (microVM Firecracker e firewall de egress host-enforced).
- [x] Implementar binding do SDK Vercel e resolver de checkout confiável; não confundir com Vercel Functions.
- [ ] Integrar helper ao worker dispatcher/composition root de produção, implementar supervisor/reconciliação após crash e limpeza verificável de sandboxes órfãos.
- [ ] Validar testes adversariais de filesystem, rede, credenciais, limites, cancelamento e isolamento entre jobs.
- [ ] Só então habilitar execução remota por feature flag; publicação automática de Check Runs continua dependendo da integração autenticada e revisão de permissões.
