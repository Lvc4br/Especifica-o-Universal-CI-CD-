## Unreleased — inventário de notices derivado do VSIX
- Adicionado gerador de `THIRD_PARTY_NOTICES.md` a partir da SBOM CycloneDX do VSIX efetivamente empacotado; componentes do tipo arquivo são excluídos da lista de pacotes, e metadados de licença ausentes permanecem explicitamente não resolvidos.
- A CI executa testes do gerador, produz e publica o inventário como artefato separado, preservando o VSIX e a SBOM originais.
- O inventário não determina procedência first-party/third-party, titularidade, obrigações jurídicas nem compatibilidade comercial; o contrato compartilhado continua com licença não declarada no manifesto e exige confirmação documentada.

## Unreleased — testes de regressão do SBOM VSIX
- Adicionada suíte Node.js para verificar licenciamento declarado/não declarado do contrato bundled, ausência de inferência MIT, hashes SHA-256 do conteúdo empacotado, identidade/versão do componente e falhas para arquivos obrigatórios ausentes ou versões divergentes.
- O comando `test:sbom` foi integrado ao workflow VS Code Extension CI. Como a fixture usa as ferramentas `zip`/`unzip` do runner, a etapa é executada apenas em Linux; a matriz Windows continua validando build e testes gerais da extensão.
- Os testes não certificam conformidade integral com o schema CycloneDX nem substituem revisão jurídica de titularidade e licenças.

## Unreleased — consolidação de status e rastreabilidade (22/12/2026)
- Atualizado o snapshot do projeto, README e roadmap com o HEAD `caf6453e`, evidências CI dos runs `51077483052` e `51077482729`, estado Draft da PR #127 e limites comerciais/operacionais.
- Criada `Docs/REQUIREMENTS_TRACEABILITY.md` para relacionar requisitos, implementação, testes, riscos e evidências.
- Os workflows Monorepo CI e VS Code Extension CI agora incluem roadmap, matriz de rastreabilidade, gate comercial e auditoria de licença/IP nos gatilhos de pull request.
- A atualização documental não altera o escopo de execução, não integra Diagnostics, não implanta componentes remotos e não autoriza merge ou publicação.

## Unreleased — auditoria de advisories de dependências npm
- A CI executou `npm audit --omit=dev --workspace=universal-cicd-vscode --audit-level=low` e reteve o relatório JSON; no run `50323816428`, o resultado registrou zero advisories conhecidos.
- Os metadados indicaram 89 dependências prod e 4 dev no contexto do lockfile; a contagem não está isolada no VSIX. O gate não substitui análise de código próprio, binários, componentes não npm ou revisão manual.

## Unreleased — SBOM CycloneDX baseado no VSIX
- A CI passa a gerar o SBOM depois do empacotamento, lendo o manifesto e componentes runtime diretamente do arquivo VSIX.
- O gerador valida a versão do contrato compartilhado bundled e registra hashes SHA-256 de todos os arquivos sob `extension/` e modela o contrato compartilhado como dependência runtime; o SBOM é publicado como artefato separado, com retenção de 90 dias.
- A geração no novo fluxo ainda depende da CI do HEAD e revisão do artefato; a análise de licenças/vulnerabilidades e a cobertura de todos os componentes continuam pendentes.

## Unreleased — gate comercial específico para extensão VS Code
- Reestruturados os gates comerciais para avaliar a extensão VS Code e o VSIX como produto primário, incluindo manifesto/Marketplace, permissões de extensão host, comandos e execução local, privacidade/telemetria, testes de compatibilidade, distribuição, suporte e release control.
- Escopo GitHub App, worker, sandbox remoto, PostgreSQL hosted e SaaS agora é condicional à sua inclusão na oferta, evitando tratar infraestrutura hospedada como requisito automático para comercializar a extensão local.
- Especificada auditoria de titularidade/licenças baseada no pacote VSIX efetivo, SBOM, dependências bundled, notices, assets e direitos de contribuições. Status permanece bloqueado/não verificado; nenhuma certificação ou release foi declarada.

## Unreleased — baseline obrigatório de engenharia de privacidade inspirado em lgpd-skills
- Estabelecida em AGENTS.md a regra permanente para colaboradores e agentes aplicarem privacy-by-design, minimização, least privilege, redaction, retenção controlada, rastreabilidade e checkpoints humanos conforme o escopo.
- Criado Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md com gatilhos de avaliação para dados pessoais, webhooks, logs, telemetria, tokens, relatórios e artefatos, incluindo testes e limites explícitos de claims de conformidade.
- Referência upstream atribuída: https://github.com/goul4rt/lgpd-skills (MIT). Não foram copiados skills ou artefatos normativos; conteúdo local é baseline adaptado ao Universal CI/CD. Revisão/validação de CI pendente.

## Unreleased — integridade de retry do Check Run terminal
- O publisher agora compara título e resumo retornados pelo GitHub com o conteúdo terminal solicitado, tanto após `update` quanto ao recuperar um Check Run já concluído.
- Uma conclusão coincidente não é mais suficiente para confirmar entrega: conteúdo terminal antigo/divergente falha fechado, evitando que o outbox confirme uma publicação cujo resumo visível não corresponde ao resultado atual.
- Adicionados testes para retry idempotente com conteúdo correspondente e rejeição de conteúdo terminal divergente. A validação automatizada deste novo HEAD permanece pendente.

## Unreleased — outbox durável para Quality Gate terminal
- A transação de ingestão agora grava o artefato validado, finaliza o job e insere o evento `quality_gate_terminal` no outbox PostgreSQL atomicamente.
- Migration `010_quality_gate_check_run_outbox.sql` amplia o constraint de eventos; o payload do outbox mantém somente worker e geração da lease, sem duplicar o artefato.
- O consumidor valida payload e contexto confiável, invoca o finalizador Probot, e só confirma a entrega após publicação ou confirmação de PR superseded. Resultado ainda não disponível e falhas externas seguem retry com backoff.
- A composição Probot do outbox agora injeta automaticamente o finalizador terminal. A execução segue opt-in e depende do host executar o loop, aplicar migrations e conceder `Checks: write`; CI e E2E real ainda não foram executados para este HEAD.

## Unreleased — composição Probot do finalizador Quality Gate
- Adicionada `createProbotPostgresQualityGateFinalizer`: compõe leitor PostgreSQL de artefato terminal, autenticação de instalação Probot, cliente Octokit Checks/Repositories/Pull Requests e publisher PostgreSQL idempotente.
- O finalizador resolve o ID real do repositório e reconsulta o head da PR imediatamente antes da publicação; o publisher continua verificando a autorização durável da lease e a correspondência do artefato terminal.
- Corrigido o cliente Octokit para exigir também a API de Repositories e passar credenciais como objeto `auth: { token }`, compatível com a estratégia de autenticação personalizada do Probot.
- Testes cobrem a composição do finalizador e a forma das opções de autenticação. Execução local/CI e publicação real continuam pendentes; o host ainda precisa invocar o finalizador após o commit do artefato e configurar `Checks: write`.

## Unreleased — autenticação Probot para Check Run outbox
- Adicionado adaptador que usa a autenticação App do Probot 14 para emitir tokens de instalação com expiração e criar clientes Octokit token-authenticated com os plugins/configuração do Probot.
- Adicionada composição `createProbotPostgresInstallationCheckRunOutbox`, que conecta autenticação real do Probot, cache/fencing de tokens, registry PostgreSQL de repositórios e publicação durável de Check Runs para uma instalação por processo.
- Testes de unidade cobrem emissão de token escopado, factory de clientes, rejeição de credenciais malformadas e composição do outbox. A validação CI deste incremento ainda está pendente; nenhum deploy ou Check Run real foi executado.

## Unreleased — revogação de instalação suspensa
- O webhook `installation.suspend` agora desativa todos os vínculos da instalação usando o mesmo caminho atômico de cancelamento de jobs e revogação de grants não consumidos.
- `installation.unsuspend` não restaura permissões automaticamente: o registry permanece fechado até reconciliação confiável da seleção de repositórios.
- Adicionado teste de regressão para suspensão e retomada sem reativação implícita. CI automático pendente para este HEAD.

## Unreleased — integração PostgreSQL para isolamento e revogação
- Adicionado teste de integração PostgreSQL real (quando `DATABASE_URL` está configurado): dois workers de instalações distintas só reivindicam seus próprios jobs; remover um repositório cancela seu job, revoga o grant não consumido e faz a renovação da lease falhar, sem afetar o worker da outra instalação.
- O teste aplica migrations 001–009 necessárias em banco de teste e limpa os registros criados ao terminar. CI automático pendente para este incremento.

## Unreleased — autorização de ingress e revogação de repositórios
- O Probot agora exige correspondência exata e não ambígua entre instalação, ID do repositório e nome completo no registry ativo antes de enfileirar um PR. Deliveries atrasadas/reproduzidas após remoção são ignoradas; PR webhooks nunca reativam vínculos.
- A remoção de repositório ou desinstalação agora desativa o vínculo, cancela jobs queued/running desse repositório e revoga Execution Grants ainda não consumidos na mesma instrução SQL atômica. Workers em execução perdem a lease no próximo heartbeat e devem encerrar o sandbox.
- O dispatcher exige instalação explícita e só reivindica/terminaliza jobs com um único vínculo ativo pertencente à instalação do worker. Migration 009 adiciona índice parcial para essa consulta.
- Testes de regressão cobrem autorização exata, bloqueio após remoção, cancelamento e revogação, além do contrato SQL de dispatch. CI automático pendente neste HEAD.

## Unreleased — isolamento de dispatch por instalação GitHub
- O dispatcher PostgreSQL agora exige um `installationId` explícito e só reivindica ou esgota jobs cujo repositório tenha exatamente um vínculo ativo no registry e esse vínculo pertença à instalação do worker.
- Isso impede que workers de instalações diferentes disputem a fila global e consumam tentativas de repositórios que não pertencem à sua instalação. Vínculos ausentes, removidos ou ambíguos não são elegíveis.
- A regra é aplicada tanto à seleção de jobs quanto à terminalização de leases expirados, dentro da transação do dispatcher.
- Adicionados testes de contrato SQL e validação do identificador da instalação; CI automático pendente para este HEAD.

## Unreleased — isolamento dos callbacks de observabilidade do outbox
- O loop sequencial do Check Run outbox agora separa falhas de processamento de falhas de logging/telemetria. Exceções em `onBatch` são encaminhadas a `onError` sem alterar os contadores de entrega; falhas em `onError` são isoladas e não encerram o loop.
- Adicionado teste cobrindo falha do sink de métricas após batch entregue, falha transitória do processador e logger que também lança exceção; o loop continua até o shutdown solicitado.
- Nenhuma permissão, credencial, workflow ou configuração de deployment foi alterada. A execução do teste depende do próximo CI automático.

## Unreleased — authoritative GitHub App repository selection
- Repository-to-installation authorization is now changed only by verified installation lifecycle events (`installation.created`, repository additions/removals, and installation deletion). Pull-request webhooks can enqueue a job but can no longer reactivate a repository link.
- This prevents a delayed/replayed PR delivery from undoing an owner's explicit repository removal. The outbox resolver continues to fail closed for missing, inactive, or ambiguous registry links.
- Added a regression test that removes a repository and then delivers a PR webhook, asserting that the PR is enqueued without reactivating the repository link.
- No GitHub App permissions, secrets, deployment settings, or workflows were changed.

## Unreleased — PostgreSQL-authoritative lease fencing
- Lease renewal and terminal completion now compare expiry against PostgreSQL `clock_timestamp()` and calculate renewed expiry from the same database clock, rather than trusting the worker/API host timestamp. This prevents clock skew between worker hosts and PostgreSQL from extending an expired lease or incorrectly rejecting a valid one.
- Added SQL-contract regression tests for database-clock renewal/completion and stale/superseded lease rejection.
- Tests added but not executed in this environment; no Actions run was started manually.

## Unreleased — worker shutdown during durable grant consumption
- The worker now rechecks both task and host shutdown signals after the asynchronous durable Execution Grant consumption and immediately before entering the untrusted executor. A shutdown racing with PostgreSQL can no longer allow project code to start after cancellation.
- Added a regression test with a deliberately pending grant-consumption promise; it requests shutdown, resolves the grant, and asserts that execution and finalization never begin.
- Test added but not executed in this environment. No Actions run was started manually.

## Unreleased — worker shutdown startup race
- Fixed a race where an external shutdown arriving after dispatch but before the executor microtask could still invoke the task callback with an already-aborted signal. The task now checks cancellation immediately before invoking the executor; cancelled work does not enter grant consumption/execution and still awaits the host termination hook.
- Added a regression test that aborts synchronously after starting the leased-task function and proves the executor callback is never entered.
- Test added but not executed in this environment; no Actions run was started manually.

## Unreleased — correções de typecheck do worker e finalizer
- O finalizer do Quality Gate agora rejeita como `not-ready` qualquer resultado fornecido por um reader que ainda não esteja em estado terminal, antes de validar/publicar o artefato.
- Os transportes HTTP do worker copiam os bytes assinados para um `ArrayBuffer` independente antes de passar ao Fetch. Isso mantém o corpo byte-a-byte idêntico e evita incompatibilidade de tipos entre Node Buffer e DOM BodyInit.
- Testes de regressão cobrem o reader não terminal e confirmam corpo ArrayBuffer com bytes inalterados nos transportes heartbeat/artifact.
- O CI automático do HEAD anterior detectou estes erros de typecheck; nenhuma execução foi iniciada manualmente.

## Unreleased — isolamento dos callbacks de observabilidade do worker
- O loop do worker agora trata `onError` como callback best-effort: uma falha de logging/telemetria não interrompe polling, recuperação ou a política de finalização.
- Adicionado teste de regressão para erro de polling combinado com callback de observabilidade que também lança exceção.
- A decisão de lease, execução e finalização continua sendo controlada pelo resultado operacional; nenhum callback de observabilidade pode alterá-la.

## Unreleased — worker lease-loss notification isolation
- Lease-loss notification callbacks are now isolated from the authoritative heartbeat result: a host telemetry callback that throws cannot turn a confirmed lease loss into an unexpected rejection.
- Added regression coverage for the heartbeat loop and the composed leased-task lifecycle, including confirmation that the task termination hook still runs.
- Callback failures are intentionally non-fatal to lease enforcement; hosts should report telemetry failures through their own independent logging path.
- No workflow, credential, deployment or GitHub permission changes were made.

## Unreleased — worker runtime lease timestamp validation
- The heartbeat runtime now independently enforces canonical ISO-8601 UTC timestamps for the initial lease expiry and every renewed lease response, including when a host injects a custom transport.
- Non-canonical timestamps cannot extend the worker lease; regression tests cover both the initial dispatch value and a malformed renewal response.
- This hardens the runtime boundary without changing worker credentials, API routes, deployment or GitHub permissions.

## Unreleased — canonical heartbeat lease-expiry validation
- The worker HTTP heartbeat transport now accepts a renewed lease expiry only when it is a valid canonical ISO-8601 UTC timestamp, matching the server's toISOString() response contract.
- Added regression coverage for invalid dates, date-only values and non-canonical timezone representations. Malformed responses fail closed before they reach the worker runtime.
- No worker credentials, routes, deployment settings or GitHub permissions were changed.

## Unreleased — GitHub repository identifier path hardening
- Hardened the authenticated Check Run outbox context resolver to reject dot/dot-dot path segments and overlong owner/repository identifiers before invoking the GitHub API client.
- Added regression coverage proving malformed identifiers fail before token minting or API access.
- This is input validation only; it does not enable publication, grant Checks permissions, or replace trusted installation/repository ownership checks.

## Unreleased — worker HTTP JSON content-type parser fix
- Corrected the JSON media-type regular expression in the worker heartbeat/artifact Fetch transports. The previous over-escaped expression caused TypeScript parser errors and blocked the Monorepo typecheck.
- The change is limited to the response content-type check; HTTPS-origin enforcement, redirect rejection, bounded streaming reads and strict response validation remain unchanged.
- The Monorepo CI failure on the preceding HEAD identified the syntax error. This correction has not yet been validated on a subsequent HEAD; the VS Code Extension CI result is tracked separately.

## Unreleased — PostgreSQL-backed installation outbox composition
- Added `createPostgresInstallationCheckRunOutbox` and `runPostgresInstallationCheckRunOutboxWorker`, which bind the outbox worker to `PostgresInstallationRepositoryStore` rather than requiring the host to hand-roll the trusted repository-to-installation resolver.
- Repository ownership continues to fail closed when the durable registry has no unique active installation. The fixed installation scope is still enforced by the existing worker composition.
- Added regression coverage for missing registry ownership proving that token minting and GitHub client creation do not occur.
- This is a library composition improvement, not a deployed worker or live GitHub integration. Tests were added but not executed; no CI workflow was intentionally triggered.

## Unreleased — installation token invalidation fencing
- Fixed a stale-credential race: `invalidate(installationId)` and `clear()` now fence in-flight token mint operations, and callers awaiting an invalidated mint receive `InstallationTokenInvalidatedError` instead of a token minted before the invalidation boundary.
- Added regression assertions for per-installation invalidation, global clear, and a concurrent request started after invalidation; exported the typed invalidation error.
- This is a local credential-cache correctness fix. No credentials, App permissions, webhook configuration, or remote API calls were added. Tests are committed but have not been executed in this environment; do not treat them as passing.

## Unreleased — durable lease-expiry publication intent
- Added migration `006_check_run_outbox.sql` for durable, retryable Check Run publication intents, with unique `(job_id, event_type)` idempotency and pending-delivery indexing.
- Changed dispatcher lease-exhaustion SQL to transition the job and insert its `lease_expired` publication intent in the same PostgreSQL transaction. Duplicate terminal events are ignored by the unique constraint.
- Added migration and dispatcher regression coverage for the durable outbox contract and transaction ordering.
- A publisher/consumer that claims, retries, and marks outbox records delivered is still required; this change prevents the terminal publication intent from being lost, but does not yet make GitHub publication automatic.
- Tests not executed; no new workflow run was intentionally triggered.

## Unreleased — operational Check Run finalization for expired leases
- Added an explicit `lease_expired` terminal publication path for dispatcher-exhausted jobs. It publishes the orchestration failure state without fabricating a Quality Gate artifact or diagnostics.
- PostgreSQL authorization requires the exact repository/PR/head job to be failed with `last_error_code = 'lease_expired'`, no active lease owner/expiry, and a recorded attempt. Quality Gate terminal publication remains fenced to its committed artifact and worker lease.
- Added publisher and authorizer regression cases, including rejection when the operational reason is attached to a non-failure job.
- Tests and remote CI have not been executed/validated on this head.

## Unreleased — worker retry-budget regression coverage
- Added dispatcher regression coverage for the durable retry boundary: expired leases at `maxAttempts` are terminalized before another claim, while claim selection excludes jobs already at the attempt limit.
- The test verifies the configured retry limit is bound into both SQL statements and preserves the terminalization-before-claim ordering.
- This is source-level regression coverage against the query contract; PostgreSQL integration execution remains pending, and remote CI is still queued/unavailable under the maintainer-reported credential interruption.

## Unreleased — worker shutdown sandbox termination
- External worker cancellation now invokes and awaits the host sandbox/process termination hook before returning a cancelled task result.
- The termination contract accepts the explicit `cancelled` reason; worker shutdown still avoids writing a terminal job result, leaving durable lease recovery to the control plane.
- Added regression coverage at leased-task and worker-service levels for termination invocation and the no-finalize-on-cancellation invariant.
- Remote CI remains unavailable pending maintainer-reported credential restoration in January 2027; tests are committed but not claimed as executed.

## Unreleased — persisted Quality Gate artifact revalidation
- The Check Run finalizer now reuses the strict shared artifact validator before formatting or publishing database-loaded artifacts, checking schema, provenance, diagnostic structure, gate counts and terminal-state consistency.
- Narrowed the validator context type to the durable job/lease identity fields actually required, allowing safe validation at both worker ingress and finalization.
- Added regression coverage proving malformed persisted severity counts block publication. Existing provenance regression expectations were updated for the stricter validation error.
- No remote CI run is available while maintainer-reported CI/CD credentials remain unavailable until January 2027.

## Unreleased — Quality Gate finalizer provenance binding
- The Check Run finalizer now verifies that the stored result belongs to the exact requested job ID and that the artifact repository and pull-request number match the terminal job before any GitHub publication.
- Added regression tests proving mismatched job IDs and mismatched PR provenance fail closed without invoking the publisher.
- Remote CI was not run: GitHub CI/CD credentials remain unavailable until January 2027 per maintainer report.

## Unreleased — safe adapter variant markers
- Smoke now validates the JSON Schema marker-path expression against safe nested paths and unsafe absolute/traversal/Windows-separator/ADS/wildcard cases.
- The Windows-separator schema fixture uses a single literal backslash, matching the actual path form the validator must reject.
- Added platform-specific filesystem regression coverage: Unix symlink markers and Windows directory-junction markers must both fail closed.
- Variant selection now also rejects a project root that is itself a symlink/junction, with cross-platform Smoke coverage.

- Adapter catalog `fileExists` conditions now accept only portable project-relative paths and reject absolute paths, traversal/dot segments, Windows separators, drive/ADS syntax, wildcards, control characters and empty segments.
- Variant resolution checks each existing path component and fails closed when a marker or parent component is a symlink/junction; it never follows linked project markers to select Maven/Gradle or another tool.
- Added Smoke coverage for regular Maven marker selection, Gradle fallback and symlink-marker rejection; tightened the JSON Schema and documented the behavior in `Docs/ADAPTERS.md`.
- This is a path-selection hardening measure, not a sandbox boundary or proof that project execution is safe.

## Unreleased — strict native lint severity normalization
- Consolidado relatório técnico do estado em 11/12/2026, com maturidade por componente, CI observada, bloqueios e critérios objetivos de V1.0.0; atualizado README, índice de status, roadmap, gates de release e instruções do VSIX para refletir a diferença entre código implementado e operação implantada.
- Updated the beta VS Code installation guide to reference the current extension package version `0.9.2` instead of the stale `0.9.1` artifact name.


- Missing RuboCop `files`/`offenses` keys are now read through safe hashtable indexing, so malformed external JSON returns `LINT_OUTPUT_INVALID` instead of throwing under `Set-StrictMode -Version Latest`.
- Ruff, RuboCop and Stylelint parsers now use safe key access for optional fields and explicitly validate required collections, preventing malformed external JSON from escaping as StrictMode property-access exceptions; Smoke regressions cover omitted Ruff/Stylelint fields and missing Stylelint warnings.
- Stylelint now also rejects a non-array JSON root before processing file entries; added a regression test for object-root output.

- RuboCop offenses without the optional `location` object are now accepted safely under PowerShell StrictMode; available source positions are preserved when present.

- RuboCop output now validates that every file has an `offenses` array and that every offense is an object; missing, null, wrong-type, or malformed collections/records invalidate the output with `LINT_OUTPUT_INVALID`. An empty `files` array and empty `offenses` arrays remain valid.

- RuboCop diagnostics preserve `info` severity, map documented `refactor` offenses to `info`, and map `fatal`/`error` to `error` plus `warning`/`convention` to `warning`. Unknown severities now invalidate the structured output instead of being silently downgraded.
- Stylelint accepts its documented `error` and `warning` severities (and the documented default when omitted); unknown explicit values invalidate the structured output. Invalid severity records are discarded and produce a normalized `LINT_OUTPUT_INVALID` diagnostic.
- Added PowerShell smoke regressions for RuboCop `info` preservation and unknown severities from both tools.

## Unreleased — optional JavaScript dependencies

- Added a regression test proving optionalDependencies are shape-validated but do not block a step when their packages are absent from node_modules; they remain optional at preflight time.

## Unreleased — stricter JavaScript dependency manifest shape

- JavaScript dependency preflight now validates package names and requires every declared dependency specification in dependencies, devDependencies, peerDependencies and optionalDependencies to be a non-empty string. Malformed objects, blank/numeric specifications and unsafe package names fail closed before execution. This validates manifest shape only; it does not interpret npm range syntax, resolve aliases/workspaces, verify transitive packages or establish lockfile integrity.

## Unreleased — capability-scoped PowerShell runner entrypoint

- Added the PowerShell CLI command `execute-capability -Capability {lint,code-analysis,build,test,security}`. It is plan-only by default, requires `-Approve` to execute, enables only the selected pipeline stage, applies an exact capability filter, and always disables delivery and the standalone Quality Gate. Delivery is not a valid worker capability.
- Added `integrations/github-app/runner/uci-runner.ps1`, a fixed image entrypoint that validates the action/capability/workspace/timeout, rejects unsafe or symlinked workspace/engine roots, invokes the trusted engine through `ProcessStartInfo.ArgumentList` without a shell, forwards only a small environment allowlist, and kills the engine process tree on timeout.
- Extended PowerShell smoke coverage for capability-only planning, delivery rejection, runner argument mapping, credential environment stripping, workspace traversal rejection and timeout termination.
- Boundary: the entrypoint source is not yet packaged into a runner image. The image build, preinstalled toolchain, image-level adversarial tests and publishing workflow remain pending. Per `AGENTS.md`, publishing workflow/permission changes require explicit maintainer authorization; remote execution remains disabled.

## Unreleased — approved capability executor adapter

- Added `createVercelSandboxApprovedExecutor`, which invokes only the fixed image-owned `/opt/uci/bin/uci-runner` entrypoint with signed capability IDs and a workspace path as separate arguments. It rejects delivery/unknown/duplicate capabilities, does not invoke a shell or accept PR-controlled commands/paths, applies the remaining total deadline, propagates cancellation, stops after the first nonzero exit code, and bounds combined stdout/stderr to 1 MiB per capability by default.
- Added tests for fixed command/argument construction, capability allowlisting, fail-fast behavior, timeout budget, cancellation, output limits and trusted executable path validation.
- Boundary: this is the control-plane invocation adapter only. The actual runner executable, capability handlers, preinstalled toolchain, immutable production image and adversarial acceptance tests remain pending; remote execution remains disabled.

## Unreleased — trusted GitHub exact-SHA source resolver

- Added `GitHubTrustedSourceResolver` using the GitHub App installation-token provider. It verifies the PR is open and its head SHA against the signed job before and after source retrieval, resolves fork-aware source from the PR's actual head repository, resolves the commit and recursive tree, fetches Git blobs without executing repository code, and verifies Git object SHA-1 integrity.
- The resolver rejects truncated/unverified trees, symlinks, submodules, unsupported Git modes, unsafe/case-colliding paths, malformed metadata, invalid base64, oversized responses, and file-count/per-file/aggregate size violations. Defaults: 2,000 files, 25 MiB total, 10 MiB per file, four concurrent reads. It rejects redirects, propagates cancellation, and invalidates installation tokens on HTTP 401.
- Added mocked-API tests for exact-head checks, head changes during transfer, symlink/submodule/path rejection, truncated trees, resource limits, blob integrity, authentication failure and pre-aborted cancellation. Added `createGitHubVercelSandboxProvider` to compose the trusted resolver with the Vercel provider. Source is resolved and validated before VM provisioning, so stale/closed PRs, symlinks, unsafe paths and limit violations do not create billable compute. Live GitHub App access, the deployed worker composition and remote execution remain pending.

## Unreleased — Vercel Sandbox adapter foundation

- Added an injectable Vercel Sandbox provider adapter with explicit non-persistent sessions, default-deny egress, SHA-256-pinned image validation, bounded source-file transfer, path traversal/duplicate rejection, platform-aligned vCPU allocation (the platform derives 2048 MiB per vCPU), exact memory-limit matching, Hobby-default 4-vCPU/45-minute ceilings, validated canonical workspace root, bounded source limits, and retryable cleanup that surfaces repeated stop failures.
- Added adapter tests for security configuration, source path validation, image pinning, resource mismatch, Vercel's one-or-even vCPU allocation rules, plan CPU/session ceilings, source file/byte limits, workspace canonicalization, and cleanup retry/failure reporting. The Vercel provider now resolves and validates the trusted source tree before creating a sandbox; invalid or stale source does not provision compute. Added `createVercelSandboxSdkAdapter(Sandbox)` to bind the actual `@vercel/sandbox` v5 static API (`Sandbox.create`, `name`, `writeFiles`, object-form `runCommand`, and permanent `delete({ deleteOrphanSnapshots: true })` cleanup), passing the startup AbortSignal and rejecting persistent sessions. Declared the SDK as an optional peer dependency (`^5.2.0`) so non-runner installs do not load it. The binding is unit-tested but has not been exercised against live Vercel infrastructure; trusted exact-SHA checkout, approved-plan executor, production image, crash reconciliation, deployment configuration, and adversarial provider tests remain pending; production execution is still disabled.

## Unreleased — Vercel Sandbox provider selection

- Corrected the runner-provider decision: Vercel Sandbox is distinct from Vercel Functions and is the preferred first implementation candidate. Its documented Firecracker microVM per sandbox and host-enforced egress firewall align with the remote runner isolation target.
- Recorded mandatory adapter safeguards: disposable sandboxes, explicit default-deny network policy, controlled image, trusted exact-SHA checkout and bounded source transfer, no reusable credentials in the guest, plan-aware limits, and verified cleanup.
- No adapter or production execution is enabled yet. Vercel Functions remain control-plane hosting only; Vercel Sandbox must be integrated and adversarially validated before use.

- GitHub App: adicionada fronteira injetável de runner efêmero; Execution Grant Ed25519 é validado antes do provisionamento, e somente vínculo de job/PR/SHA/lease, capabilities aprovadas e limites de recursos são encaminhados ao provider. Provisionamento tem timeout de 120 s, cancelamento, limpeza de handles tardios e descarte após execução. O contrato não é sandbox: provider real, isolamento VM/container e testes de encerramento continuam pendentes.
# Changelog

## Unreleased — Runner provider security boundary

- Added `integrations/github-app/RUNNER_PROVIDER_ADR.md` defining one disposable single-tenant VM/microVM per remote job as the production isolation target, with exact-SHA checkout, credential separation, host-enforced resource/network controls, supervisor termination and acceptance tests.
- Explicitly distinguished the GitHub App remote worker from the existing local VS Code Docker sandbox. The local provider's workspace-readable secret exposure remains fail-closed; its pending filtered-snapshot design is not a substitute for remote VM isolation.
- No concrete remote provider is selected or deployed; no PR-controlled code is executed by the control plane. See [the runner provider ADR](integrations/github-app/RUNNER_PROVIDER_ADR.md) for the distinction between local VS Code Docker execution and the remote GitHub App worker.

## Unreleased

- SBOM CycloneDX: registra explicitamente quando a licença do pacote bundled não está declarada no manifesto, sem inferir automaticamente a licença do repositório.

- GitHub App: heartbeat de worker autenticado por HMAC, com nonce durável e renovação de lease na mesma transação PostgreSQL; replay e lease obsoleta não renovam a execução.
- Testes unitários para renovação, replay, lease obsoleta e validação da rota.

- Implementado ciclo de vida durável de Execution Grants: migration PostgreSQL 005, emissão Ed25519 condicionada à lease ativa e revalidada sob lock, persistência somente do SHA-256 do token, consumo único com nova checagem de lease/fencing e revogação de grants não consumidos. Adicionados testes de serviço e integração PostgreSQL; worker real, transporte, KMS/rotação de chaves e runner isolado continuam pendentes.
- O digest da política do Execution Grant agora usa JSON canônico com chaves de objeto ordenadas, preservando a ordem dos arrays e rejeitando valores não JSON, referências circulares, propriedades acessoras e estruturas não simples; adicionados testes de estabilidade entre ordens de chave e rejeição de entradas inválidas.
- O verificador de Execution Grant agora falha de forma fechada quando recebe opções ausentes/malformadas, resolvedor de chave inválido, relógio que lança exceção ou tolerância temporal fora do limite; adicionados testes de regressão para esses cenários.
- Adicionada persistência PostgreSQL de artefatos confiáveis do Quality Gate, com unicidade por job/geração de lease e RunId, digest SHA-256 e JSONB.
- Implementada conclusão atômica da lease: a transição terminal e a gravação do artefato ocorrem na mesma transação, revalidando worker, geração, repositório, PR, SHA e lease não expirada; retries idênticos são idempotentes e conflitos são rejeitados.
- Adicionados testes unitários e de integração PostgreSQL para aceite, lease obsoleta, retry duplicado, conflito e rollback. O endpoint autenticado e a publicação de Checks continuam desativados.

- Corrigida a sequência das migrations do GitHub App: a tabela de nonces do worker agora usa `003_worker_nonces.sql`, após `002_job_leases.sql`.
- Adicionado teste de regressão para impedir prefixos numéricos duplicados nas migrations SQL.

- O protocolo de autenticação do worker agora rejeita caminhos canônicos com segmentos `.`/`..`, barras invertidas, codificação percentual, query ou fragmento, evitando divergências de normalização entre proxy, roteador e assinatura HMAC.

- Adicionado contrato versionado para artefatos finais do Quality Gate, com vínculo ao job, repositório, PR, SHA e lease fencing atual; valida decisão terminal, correlação dos achados, limites de tamanho/quantidade e timestamps. O contrato valida metadados, mas não substitui canal autenticado nem implementa worker/publicação.

- O publisher agora também rejeita anotações com caminhos absolutos/traversal, colunas inválidas e resultados de Quality Gate associados a um SHA substituído; foram adicionadas regressões específicas para esses casos.

- O publisher idempotente do GitHub App agora aceita saída final do Quality Gate apenas quando ela corresponde ao estado terminal do job, valida limites de título/resumo/anotações e preserva as anotações no Check Run. O runtime Probot/worker ainda não injeta esse resultado.

- O contrato de saída de Check Runs agora tipa as anotações; o formatador correlaciona severidade e regra com o achado do Quality Gate e distingue achados omitidos por falta de vínculo seguro dos que excedem o limite de 50.

- O GitHub App agora possui um formatador puro do resultado do Quality Gate para Check Runs: resumo com totais e estado fail-closed, anotações por arquivo/linha com níveis de severidade, validação de caminhos e limite de 50 anotações. A publicação continua desativada até integração com produtor confiável, autorização durável e revisão de `Checks: write`.


- O histórico por capacidade agora apresenta o estado do Quality Gate em português e o código de saída de cada execução, facilitando a leitura do resultado geral junto dos estados individuais.

- O leitor do histórico agora aceita somente relatórios com `approved: true` e `performed: true`, além do schema e das validações de integridade; testes cobrem registros não aprovados e não executados.

- O dashboard VS Code agora exibe histórico das últimas 30 execuções por capacidade, lendo os resultados persistidos nos relatórios de pipeline. Estados são derivados de cada etapa (aprovado, falhou, bloqueado, ignorado ou não implementado), com prioridade para falhas/bloqueios quando há várias etapas da mesma capacidade; leitura limitada e protegida contra relatórios malformados, grandes ou symlinkados, com atualização automática ao mudar o relatório.

- Cada resultado de uma execução aprovada agora persiste a `capability` de sua etapa no relatório JSON (incluindo estados passed/failed/blocked/skipped/not-implemented); o Quality Gate interno recebe a capability `quality-gate`. Isso prepara consumidores para histórico confiável por capacidade sem inferir execução pela ausência de diagnósticos.

- O dashboard agora determina o resultado mais recente pela data real de avaliação (`evaluatedAt`) do relatório, usando a modificação do diretório apenas como desempate. Isso evita que cópias/restaurações ou alterações de timestamp do sistema de arquivos façam um Quality Gate antigo parecer o mais recente; teste cobre timestamps de diretório em ordem oposta.

- Corrigida a seleção do último resultado do Quality Gate: o dashboard considera os diretórios de execução até um limite explícito de 10.000 e falha de forma fechada acima dele, evitando apresentar silenciosamente um resultado antigo. Teste de regressão cobre mais de 100 execuções.

- A extensão VS Code agora lê o relatório estruturado da execução de Lint e publica diagnósticos por arquivo/linha no painel Problems, com limites de tamanho/quantidade e rejeição de caminhos inseguros; o caminho do relatório é emitido antes dos achados para suportar saídas extensas.

- O dashboard VS Code agora apresenta o resultado real mais recente do Quality Gate (aprovado/bloqueado, data, contagem por severidade e bloqueios), lendo somente relatórios de execução válidos e rejeitando arquivos grandes, malformados ou caminhos com symlink. O painel lateral e a janela dedicada também atualizam automaticamente quando um relatório de Quality Gate é criado, alterado ou removido.

- Adicionado suporte a diagnósticos JSON nativos do Stylelint no adaptador CSS: regras, severidade, mensagem e localização são normalizadas; JSON inválido e caminhos inseguros falham de forma fechada.

- Adicionado suporte a diagnósticos JSON nativos do RuboCop no adaptador Ruby: severidade, cop, arquivo relativo e localização são normalizados; saída malformada e caminhos inseguros falham de forma fechada.
### Quality
- Integrado o Quality Gate ao CLI PowerShell: `init` cria política padrão fail-closed, `inspect-structure` exporta diagnósticos normalizados e `quality-gate` avalia política, supressões temporárias e diagnósticos inválidos, gerando relatório JSON e código de saída bloqueante.
- Adicionado comando CLI `lint`, focado nas verificações estáticas allowlisted já suportadas pelo planejador. O comando é somente plano por padrão; executar ferramentas requer `-Approve` e não dispara testes, builds, security scans ou delivery.
- Adicionado `inspect-structure`, auditor somente leitura com regras declarativas, rejeição de caminhos absolutos/traversal, ignorando symlinks e limitando a varredura; erros estruturais retornam código não-zero.
- Criado contrato TypeScript e JSON Schema versionado para diagnósticos de qualidade, com validação de severidade, capability, provenance, localização segura e supressões auditáveis.
- Adicionado avaliador Quality Gate determinístico e fail-closed, com política explícita por severidade, validação de diagnósticos e supressões temporárias.
- Expostos no VS Code os comandos de Lint com aprovação modal explícita e auditoria estrutural somente leitura.
- O auditor estrutural passou a emitir achados no formato do contrato comum de diagnósticos, omitindo caminhos que não atendem ao formato seguro.
- A validação PowerShell de diagnósticos foi alinhada aos limites e formatos de metadados opcionais do contrato TypeScript (tool, toolVersion, helpUri, suggestion e suppression).
- O executor `run` passou a avaliar o Quality Gate antes de delivery quando há regras estruturais configuradas, usando diagnósticos isolados por RunId e bloqueando a criação de artefatos em caso de bloqueio ou falha do gate.
- Falhas, bloqueios e etapas não implementadas de check/test/build/security agora também são convertidos em diagnósticos normalizados da execução atual e avaliados pelo gate antes de delivery.
- O catálogo e o planejador agora distinguem explicitamente lint, análise de código, build, testes e segurança; o comando `lint` executa somente adaptadores com capability `lint`.
- O adaptador Ruff solicita JSON estruturado e converte regras, mensagens e localizações em diagnósticos de lint normalizados; o CLI exibe os achados e o gate os consome por execução.
- Relatórios de execução distinguem o estado `SKIPPED` de uma avaliação real do Quality Gate e registram explicitamente `PASSED` ou `BLOCKED`.
- Relatórios de execução passaram a apontar diretamente para os arquivos de diagnósticos e resultado do Quality Gate da mesma execução.
- Diretórios `.cicd`, `artifacts` e `reports` agora rejeitam symlinks/junctions antes de gravar artefatos ou relatórios.
- A auditoria estrutural ignora diretórios gerenciados de execuções anteriores (`runs`, `reports`, `artifacts`, `plans` e `quality`) para evitar que o próprio histórico altere futuras auditorias. Links simbólicos/junctions nesses caminhos continuam sendo reportados e nunca são seguidos.
- Corrigida a gravação do caminho do artefato no resultado da entrega, reutilizando o campo `artifacts` já definido pelo contrato de resultado.


### Security
- Catálogo de adapters 1.1: declaração explícita de entradas, glob restrito determinístico, exclusões globais, limites de varredura/arquivos/bytes e materialização host-side somente dos arquivos selecionados.
- Registro host-side de snapshots: ciclo prepared/approved/executing/consumed/cleaned/failed, expiração, vínculo ao request/grant, leases de uso único, proteção contra replay e retenção de falhas de limpeza para nova tentativa.
- Contratos de autorização V2 separados dos contratos V1: ExecutionRequest e ApprovalGrant passam a ter schemas próprios com snapshot ID e manifest digest; o digest V2 cobre a referência inteira. Os serviços V1 permanecem inalterados.
- Broker de aprovação V2 isolado: exibe metadados do snapshot, congela request/policy antes do modal, rejeita mutação durante a aprovação e consome grants de uso único vinculados ao snapshot.
- Coordenador V2 isolado: consome o grant, adquire lease único do registro, verifica snapshot antes/depois do provider, valida receipt contra digest V2 e limpa o lease em falhas; não conectado ao Docker provider atual.
- O coordenador V2 congela request, policy e capacidades do provider antes da execução, impedindo mutação do objeto aprovado durante o ciclo assíncrono.
- Provider Docker V2 ganhou caminho de bind mount exclusivo para o snapshot e diretório de trabalho relativo ao snapshot; continua declarando `workspace-files-readable` porque o scanner heurístico não prova ausência de segredos, mantendo o coordenador bloqueado.
- Todos os itens acima ainda são protótipos host-side e contratos; não estão conectados ao provider Docker nem ao fluxo de aprovação. A execução permanece bloqueada até integração, testes adversariais multiplataforma e validação com Docker real.

- Protótipo de materialização de snapshot com manifesto explícito de arquivos, exclusão de caminhos sensíveis/VCS/cache, detecção heurística de credenciais, rejeição de symlinks/hard links e caminhos ambíguos, limites de tamanho, SHA-256 e verificação da árvore completa.
- Suíte dedicada com 12 cenários e execução multiplataforma Ubuntu/Windows adicionada ao CI da extensão.
- O snapshot ainda não está conectado ao provider nem vinculado ao digest de aprovação; o provider continua bloqueado com `workspace-files-readable`. O protótipo não é uma fronteira de segurança e não habilita execução.
- Sandbox Docker: nomes de containers passam a ser únicos por tentativa, evitando colisões entre execuções concorrentes do mesmo request e impedindo que a rotina de limpeza de uma tentativa alcance o container de outra.
- A confirmação de execução agora informa explicitamente que arquivos sensíveis existentes no workspace continuam legíveis, mesmo com o bind mount somente leitura; o host não injeta valores de segredos, mas não filtra arquivos do projeto.
- O provider Docker declara `workspace-files-readable` e o coordenador bloqueia a execução antes de consumir a aprovação ou iniciar o container enquanto o workspace inteiro continuar montado.
- O comando VS Code também falha de forma preventiva antes de selecionar workflow ou solicitar aprovação, enquanto não houver snapshot filtrado e verificado.
- Os testes do orquestrador agora validam o bloqueio do provider Docker antes de iniciar containers e antes de solicitar aprovações para etapas posteriores.
- O construtor local de imagem usa `docker build --pull=false` (opção booleana do build), sem buscar automaticamente uma base que não esteja presente localmente.

### Added
- CI: verificação de integridade do VSIX 0.9.0, identidade/versionamento do manifesto e presença do entrypoint e runtime compartilhado.

### Added
- VS Code 0.9.0: navegação do DAG UPS com rótulos de ondas, busca por nome/ID e zoom entre 50% e 200%, sem alterar o plano ou executar jobs.

### Added
- VS Code 0.8.0: painel gráfico interativo para DAG UPS v1, com ondas, arestas de dependência, caminho crítico estrutural, seleção de jobs e diagnósticos; atalho integrado à seção Inteligência de pipeline do dashboard.
- Visualização alimentada exclusivamente pelo UPS Validator, Execution Plan Generator e Pipeline Intelligence compartilhados; sem execução, runners ou telemetria simulada.
- UPS v1 schema e runtime validator alinhados para nomes/executáveis não vazios, IDs de jobs, unicidade de `needs`/`runsOn` e limite máximo de 500 jobs e 100 steps por job; testes de paridade e fixture end-to-end adicionados.
- VSIX agora verifica explicitamente a inclusão do runtime de `@universal-cicd/contracts` no pacote final.
- Testes de segurança para CSP restritiva, ausência de assets remotos, renderização por text nodes e navegação por teclado.
- Comando VS Code UPS Inspector: seleciona um documento UPS v1, valida pelos contratos compartilhados e apresenta DAG, ondas, caminho crítico estrutural e diagnósticos em modo somente leitura.
- Limites defensivos do inspector: arquivo até 1 MB, até 500 jobs e relatório até 100.000 caracteres; nenhuma etapa é executada.
- Extensão VS Code 0.7.0 passa a consumir `@universal-cicd/contracts`; CI compila os contratos antes do typecheck e inclui a dependência interna no VSIX.
- Dashboard VS Code atualiza o inspector automaticamente quando `.cicd/plans/latest-plan.json` é criado, alterado ou removido, inclusive por processos externos/CLI.
- Dashboard VS Code lê o último plano PowerShell salvo em `.cicd/plans/latest-plan.json` e apresenta tecnologias, etapas, status e motivos.
- Normalização defensiva do snapshot: schema `1.0`, limite de tamanho/quantidade de etapas, strings limitadas e estados desconhecidos tratados sem quebrar a interface.
- Testes automatizados para planos válidos/inválidos, dados excessivos e texto não confiável.

### Security
- O painel lê somente o arquivo de plano esperado dentro do workspace, rejeita symlinks/paths fora da raiz e limita a leitura a 1 MB.
- Campos do plano são renderizados via `textContent`; nenhum dado do arquivo é interpretado como HTML.


### Added
- First visual VS Code dashboard preview with workspace and PowerShell engine status, responsive UI, and shortcuts for existing local commands.
- Secure webview message allowlist and nonce-based Content Security Policy; no remote assets or simulated GitHub/runner telemetry.

### Security
- Opening the dashboard does not execute pipelines; operational actions continue through existing guarded commands.

### Added
- Declarative Policy & Trust assessment for UPS v1 plans: max job count, forbidden executable and required capability rules.
- Distinct block, human-review-required and warning findings; assessment explicitly does not authorize execution.
- Policy validation and tests for outcomes, malformed rules, and input immutability.

### Security
- Policy evaluation is assessment-only; no approvals, secrets, runner contact or command execution.

### Added
- Deterministic, analysis-only Pipeline Intelligence Engine for UPS v1 dependency graphs.
- Stable topological ordering, structural critical path, parallel waves, independent/terminal jobs, fan-out and actionable diagnostics.
- Tests for DAGs, cycles, missing/duplicate dependencies, malformed inputs, deterministic output and input immutability.

### Security
- Static graph analysis only; no command execution, runner communication/reservation, authorization, secrets or AI calls.

### Added
- Draft Universal Pipeline Specification v1: JSON Schema, example pipeline, portability and safety invariants.
- Initial ecosystem fixture validation matrix with honest planned status and acceptance criteria.
- Tree View nativa no Explorer com atalhos organizados por workspace, análise, execução e relatórios.
- Indicador de localização do motor PowerShell e atalhos para inicializar e descobrir projetos.
- Guia de instalação, configuração, comandos, testes e segurança da extensão VS Code.
- Estrutura de responsabilidades de Luca (mantenedor e base técnica), Higor (gerenciamento e validação) e Arthur (design e layout nas fases futuras).
- Adaptador PowerShell com allowlist de comandos, argumentos separados, timeout configurável, cancelamento e captura limitada de saída.
- Execução local de pipelines protegida por geração de plano e aprovação modal explícita.

### Security
- Nenhuma execução remota, dispatch de workflow GitHub ou integração de IA é habilitada nesta etapa.

## [0.5.0-dev] - 2026-11-16
- Adicionada licença MIT com aviso de copyright.
- Atualizadas as instruções de distribuição para refletir os termos da licença.
- Corrigida a estrutura do executor e removida duplicação/inconsistência no módulo de empacotamento de artefatos.
- Reforçadas exclusões do ZIP de código-fonte para diretórios de dependências, caches, credenciais comuns e links simbólicos.
- Corrigido o workflow de release para gerar e anexar o pacote ZIP sem linhas YAML escapadas incorretamente.
- Adicionado guia de distribuição beta, requisitos de avaliação, segurança e critérios de saída da beta.
- Adicionados modelos de issue para relatos de bugs e sugestões.
- Adicionada política de reporte responsável de vulnerabilidades.

## [0.5.0-dev] - 2026-11-14
- Expandido o planejamento e executor para Go (vet/test/build).
- Adicionado Rust (cargo fmt check/test/build).
- Adicionado C#/.NET (dotnet format/test/build).
- Adicionada Java via Maven e Gradle (validate/check, test, package/build).
- Adicionada etapa build para JavaScript/TypeScript via script npm.
- Relatórios identificam versão 0.5.0-dev.
- CLI aceita -ProjectPath e mantém configuração, planos e relatórios dentro do projeto-alvo.
- Adicionadas fixtures reais de Go, Rust, .NET e Maven e job de integração que executa check/test/build e valida os relatórios JSON.

## [0.4.0-dev] - 2026-11-14
- Runner de processos com argumentos separados, timeout e captura stdout/stderr.
- Executor allowlisted, aprovação explícita e relatórios JSON.

## Unreleased — UPS Execution Plan Generator
- Added deterministic UPS v1 planning, dependency waves, capability summary and explanatory rationale.
- Plan-only; no process execution.
- Added planner tests.

## Unreleased — Capability Resolution Engine
- Added deterministic, analysis-only runner capability matching, inventory validation, and unresolved-job reasons.
- Added defensive plan/job/runner validation, unknown-status diagnostics, and expanded edge-case tests.
- No runner execution, provisioning, authorization or secret handling.


## 0.9.2 — UPS v1 PowerShell bridge

- Adiciona comando dedicado da Command Palette para inspecionar documentos UPS v1 pelo motor PowerShell.
- Encaminha o arquivo selecionado por argumento separado, sem shell intermediário.
- Mantém o inspetor visual legado separado e compatível.
- Adiciona smoke tests do motor para documento UPS v1 válido e dependências cíclicas.
- A inspeção continua estritamente somente leitura; nenhuma etapa é executada.


- VS Code dashboard: add a findings-based breakdown by quality capability, including severity counts, active suppressions and blocking findings. The view reads the run-scoped diagnostics artifact with size/path guards and does not imply that a capability ran when no findings are present.


- VS Code dashboard: add a bounded diagnostic detail view with rule, message, severity, capability, source location, tool, Quality Gate blocking state and active suppression state. Unsafe source paths are omitted, output is capped at 100 findings, and the diagnostics artifact is watched for live refresh.

- VS Code dashboard: clear previous capability and diagnostic details when the latest Quality Gate report disappears, preventing stale findings from remaining visible after workspace/report changes.

## Unreleased — Trusted Quality Gate artifact validation

- Hardened the GitHub App Quality Gate artifact contract: strict RFC3339 calendar timestamps, per-diagnostic contract validation, recomputed severity totals and invalid indexes, and safe relative source paths.
- Added regression coverage for impossible dates, severity/count mismatches, invalid diagnostic indexes and Windows path separators.
- Validation remains separate from authenticity; artifacts still require a future authenticated worker-to-control-plane channel.


### Worker authentication hardening

- Added authenticated worker request verification using per-worker HMAC-SHA256 credentials, exact raw-body hashing, strict canonical request fields, bounded clock skew and request size.
- Added PostgreSQL-backed nonce consumption with cross-instance uniqueness and transactional expired-key cleanup.
- Retain replay nonces for a full clock-skew window from server receipt, including requests at the oldest accepted timestamp boundary.
- Added unit coverage for signature tampering, unknown workers, timestamp skew, nonce replay, PostgreSQL duplicate handling and rollback behavior.
- No HTTP ingress, runner execution or automatic Check Run publication is enabled by this change.


## Unreleased — Atomic worker artifact ingress boundary

- Split \`verifyWorkerRequest\` from nonce consumption so a control-plane ingress can authenticate the exact raw body and validate the artifact before opening the database transaction; retained \`authenticateWorkerRequest\` as a backwards-compatible verify-and-consume helper.
- Added \`PostgresJobLeaseStore.persistQualityGateArtifactAndCompleteWithNonce\`: durable nonce insertion, replay detection, lease/fencing recheck, artifact persistence and terminal job transition now share one PostgreSQL transaction.
- Duplicate nonce requests return \`replay\`; stale leases roll back nonce consumption; identical artifact retries with a fresh nonce return \`duplicate\`; persistence failures roll back all state changes.
- Added regression coverage for verification without nonce consumption, atomic acceptance ordering, replay, stale-lease rollback, idempotent retry and nonce expiry validation.
- This is still a framework-neutral primitive: no HTTP endpoint, isolated execution provider, current-PR-head resolver or automatic Check Run publication is wired.


## Unreleased — Framework-neutral trusted worker artifact ingress

- Added \`acceptWorkerQualityGateArtifact\`: verifies the canonical POST route and HMAC over exact raw bytes before strict UTF-8 JSON parsing; rejects unknown envelope fields.
- Reloads the exact active worker lease, validates the artifact against job/repository/PR/head/worker/fencing generation, and checks the current PR head before persistence.
- Delegates to the single PostgreSQL transaction that consumes the nonce, rechecks the lease using database time, persists the trusted artifact and completes the job.
- Added regression tests for valid acceptance, invalid signatures, route mismatch, malformed JSON/UTF-8, unknown fields, stale leases, invalid provenance, superseded PR heads, replay and idempotent outcomes.
- The service is not wired to an HTTP endpoint or Probot; the host must preserve raw request bytes and inject credentials, PostgreSQL stores and the current-head resolver. No isolated runner or automatic Check Run publication is enabled.


## Unreleased — Bounded worker artifact HTTP adapter

- Added \`handleWorkerArtifactHttpRequest\`, a Web Fetch API adapter suitable for a Vercel/serverless route without registering or enabling the route itself.
- Requires HTTPS and the exact canonical path; rejects query/fragment and path normalization mismatches, unsupported content types, missing authentication headers and invalid content lengths.
- Reads the request stream with a strict byte cap, preserves the exact body bytes for HMAC verification, checks declared length against actual bytes and returns generic non-cacheable JSON responses.
- Maps authentication, malformed payload, invalid artifact, replay, stale lease and superseded-head outcomes to bounded HTTP statuses without leaking internal error details.
- Added tests for successful acceptance, TLS/path enforcement, content type, missing headers, size limits, authentication failures, duplicate/replay/conflict results and generic internal errors.
- The adapter is not registered with Probot or Vercel; TLS termination, route registration, raw-body preservation and dependency composition remain deployment work.


## Unreleased — Worker-side artifact request signing

- Added \`signWorkerArtifactRequest\` to generate the canonical HMAC-SHA256 request signature over the exact serialized body bytes.
- Generates a cryptographically random 24-byte nonce by default, bounds secret/body/nonce inputs and returns the exact raw body with the required worker authentication headers.
- Added compatibility tests that verify the client signature with the server verifier, reject byte tampering and weak secrets, and validate random nonce/body-size behavior.
- The helper does not send requests, retrieve secrets or execute repository code. The isolated worker must obtain its credential from a dedicated runtime secret provider that is unavailable to untrusted PR code.


## Unreleased — Ed25519 execution grants

- Added a compact Ed25519-signed Execution Grant contract. The control plane signs with a private key; workers verify using a public-key resolver and key ID, enabling public-key rotation without sharing signing authority.
- Binds grants to worker ID, job ID, repository, PR number, exact head SHA, lease generation, policy SHA-256 digest, allowlisted capabilities and expiry.
- Limits initial capabilities to lint, code-analysis, build, test and security; delivery and arbitrary commands are not grantable.
- Enforces a 30-second to one-hour lifetime (five-minute default), random 128-bit grant IDs, strict claim shape and signature/expiry/binding checks.
- Added tests for valid issuance, tampering, unknown key IDs, stale lease/head mismatch, expired/future grants, overlong TTL, capability escalation, duplicate capabilities and invalid signing keys.
- This is a signed contract primitive only. Durable grant issuance/revocation, active-lease/policy integration, isolated worker provisioning and automatic Check Run publication remain pending.


- Hardened Execution Grant verification to compare the signed policy digest and exact sorted capability set against the independently supplied approved plan; added regression tests for policy mismatch and capability-set mismatch.


### Added
- PostgreSQL worker dispatcher that atomically claims a fenced job lease and persists its signed Execution Grant in one transaction.
- Dispatcher tests covering successful grant issuance, empty queues, unsafe configuration, and rollback when grant persistence fails.


- Bound dispatcher-issued Execution Grant lifetime to the initial lease duration; added a regression test rejecting a longer configured grant TTL.


## Unreleased — Unified worker HTTP router

- Added `handleWorkerHttpRequest` to route the exact artifact-ingress and heartbeat endpoints through the Fetch API.
- Heartbeat routing enforces HTTPS, canonical path, JSON content type, bounded streaming body, content-length consistency and generic non-cacheable responses.
- Preserves raw request bytes for HMAC verification; server-side lease duration remains controlled by the host.
- Added route-boundary tests for unknown paths, HTTP rejection, missing authentication and query-string variants.
- The handler is not deployed or registered with Probot/Vercel; production route composition, TLS, rate limiting, credential delivery and isolated worker runtime remain pending.


## Unreleased — Worker heartbeat signing client

- Added `signWorkerHeartbeatRequest` to create the strict heartbeat payload and HMAC-sign the exact raw bytes accepted by the worker heartbeat ingress.
- Uses cryptographically random nonces by default and validates worker/job identity, fencing generation, secret strength and nonce format.
- Added compatibility tests that verify the signed request through the server authentication verifier and reject malformed bindings.
- The helper does not send network requests or load secrets; runtime credential delivery and the worker heartbeat loop remain host responsibilities.


## Unreleased — Worker heartbeat runtime loop

- Added an injectable worker heartbeat loop with bounded scheduling margin and HMAC request signing.
- Retries transient transport failures only while the existing lease remains inside its safety window.
- Stops fail-closed on stale/replayed heartbeat responses, fencing-generation mismatch or lease expiry; supports cooperative shutdown through `AbortSignal`.
- Added deterministic tests for renewal, transient retry, stale lease, generation mismatch and expiry.
- This remains a runtime primitive: process cancellation wiring, isolated runner provisioning and production route registration are not included.


## Unreleased — Lease-bound worker task cancellation

- Added `runLeasedWorkerTask` to coordinate task completion, heartbeat renewal and cooperative cancellation.
- Aborts the task signal on stale/replayed/expired leases or fencing-generation mismatch and invokes an injected host termination hook.
- Stops heartbeat renewal when the task completes and propagates executor failures after cleanup.
- Added tests for successful completion, stale lease termination, external cancellation and executor errors.
- Actual child-process/container termination remains the responsibility of the isolated runner host.

## Unreleased — arquitetura estrutural por prefixos
- Adicionada a regra declarativa `forbiddenPathPrefixes` ao auditor estrutural para bloquear diretórios e todos os seus descendentes, com comparação sensível a limites de segmento e respeito ao sistema de arquivos.
- Incluídos testes para descendentes, limites de segmento, compatibilidade com regras v1 existentes e rejeição de traversal; a auditoria continua somente leitura e não interpreta imports nem resolve dependências.

## Unreleased — política de caminhos e links estruturais
- O auditor registra entradas symlink/junction sem segui-las e agora também aplica regras de caminho proibido exato e por prefixo à própria entrada do link, evitando que links escapem das políticas por serem ignorados na varredura.
- Adicionado teste Linux para comprovar que o destino não é seguido e que o caminho do link continua sujeito à regra arquitetural.
 
## Unreleased — consumidor PostgreSQL do Check Run outbox

- Added `PostgresCheckRunOutbox`, which claims pending operational publication events in short transactions using `FOR UPDATE SKIP LOCKED`, then performs GitHub publication outside the transaction.
- Added claim fencing with a per-claim UUID and expiry. Abandoned claims become eligible after `locked_until`; stale workers cannot acknowledge or reschedule a newer claim.
- Added bounded exponential retry backoff and sanitized error codes; raw transport exception text is never persisted.
- The consumer invokes the existing `CheckRunPublisher` with the explicit `lease_expired` terminal reason and requires a host-injected trusted context resolver for installation ID, repository ID and current PR head.
- Added migration 007, consumer tests and migration assertions.
- Boundary: the consumer is a library component, not a scheduled/deployed process. The host must run it, supply the resolver and installation-scoped Checks transport, and approve `Checks: write`. No Probot handler, workflow, secret or permission was changed. Tests are committed but have not been executed locally or in CI.

 
## Unreleased — resolver GitHub autenticado e composição do outbox por instalação

- Added `GitHubCheckRunOutboxContextResolver`: resolves the installation through trusted host linkage, obtains its short-lived installation token, and re-reads repository identity and live PR head through the authenticated GitHub API before publication.
- Added `createInstallationCheckRunOutbox`, composing the PostgreSQL publisher, installation-token-backed Checks API facade, GitHub Check Run HTTP transport, trusted context resolver and durable outbox consumer for one installation per process instance.
- The composition refuses records mapped to another installation; it does not derive installation identity from the outbox row.
- Added tests for repository/PR identity checks, live SHA lookup, 401 token invalidation, installation scoping and empty-queue construction.
- Boundary: host still supplies token minting (private-key/secret-manager integration), trusted repository-to-installation mapping, Octokit-compatible API client factory, PostgreSQL pool and scheduler. No process deployment, Probot wiring, permission change or `Checks: write` grant was made. Tests remain unexecuted on this head.

 
## Unreleased — registro durável de instalações e repositórios

- Added migration 008 and `PostgresInstallationRepositoryStore` to persist active GitHub App installation ↔ repository links.
- The Probot runtime now updates the registry from verified `installation.created`, `installation.deleted`, `installation_repositories.added/removed`, and pull-request events.
- The lookup returns an installation only when exactly one active mapping exists; missing or ambiguous mappings fail closed.
- `createPostgresGitHubApp` now composes the registry with the existing PostgreSQL webhook ingress store.
- Added registry, migration and Probot webhook tests. This is metadata synchronization only; it does not enable Check Runs or grant permissions. Tests remain unexecuted on this head.

 
## Unreleased — runtime sequencial do Check Run outbox

- Added `runCheckRunOutboxLoop` as a host-owned sequential poll supervisor with bounded interval, no overlapping batches, graceful stop after the in-flight batch and aggregated batch counters.
- Transient batch failures are surfaced through an optional host callback and do not silently terminate polling; callback failures remain visible to the host.
- Added deterministic tests for sequential execution, metrics, transient errors and abort behavior.
- This is a runtime primitive only; it is not started by Probot or deployed by the repository. Host process supervision and migration rollout remain required.

 
## Unreleased — teste integrado da entrega operacional

- Added a composed test that drives a claimed `lease_expired` outbox event through installation lookup, live repository/PR API reads, durable publication authorization, PostgreSQL publication lock, GitHub Check Run create/update and outbox acknowledgement using deterministic fakes.
- This validates the in-process contract wiring only; it is not a real PostgreSQL concurrency test or GitHub API E2E.

## Unreleased — relógio PostgreSQL em todo o ciclo de lease
- Aquisição de lease, detecção de expiração, terminalização por limite de tentativas e consulta de lease ativa agora usam `clock_timestamp()` do PostgreSQL. A validade, renovação e conclusão deixam de depender do relógio informado pelo worker.
- A persistência do artefato Quality Gate e a validade/registro do nonce também usam o relógio do banco para as decisões de expiração e os timestamps de recebimento/conclusão.
- Adicionado teste de contrato SQL com relógio do worker deliberadamente divergente para aquisição e esgotamento de tentativas.
- Testes adicionados, ainda não executados; nenhuma Actions foi iniciada manualmente.

## Unreleased — Execution Grant vinculado ao tempo restante da lease
- `PostgresWorkerDispatcher` agora usa `clock_timestamp()` retornado pela própria operação de claim como origem de `issuedAt`; o relógio opcional do host foi mantido apenas por compatibilidade e não controla mais a validade do grant.
- O TTL assinado é limitado ao tempo restante real entre `database_now` e `lease_expires_at`. Se restarem menos de 30 segundos, a transação é revertida e nenhum grant é persistido.
- O limite mínimo de lease foi elevado para 60 segundos para preservar margem operacional para grants assinados.
- Testes existentes do dispatcher atualizados para simular relógio do host divergente e lease com tempo restante limitado, incluindo rollback quando a margem é insuficiente. Testes ainda não executados.

## Unreleased — emissão e consumo do grant durável pelo relógio do banco
- O caminho alternativo `issueDurableExecutionGrant` agora consulta a janela ativa da lease no PostgreSQL antes de assinar o token. `issuedAt` usa `clock_timestamp()` e o TTL efetivo nunca ultrapassa `lease_expires_at`; grants com menos de 30 segundos restantes não são emitidos.
- A persistência revalida atomicamente a lease, exige que a expiração assinada não ultrapasse a lease e rejeita um `issuedAt` futuro em relação ao banco.
- A verificação/consumo do grant durável também obtém o horário autoritativo do PostgreSQL, evitando rejeições/aceitações indevidas por clock skew do processo. Revogação e consumo gravam timestamps com `clock_timestamp()`.
- Testes de serviço simulam relógio local em 1999 e relógio do banco em 2026; integração PostgreSQL verifica que o grant não ultrapassa a lease. Ainda não executados.


## Unreleased — auditoria temporal do worker heartbeat

- Identificada lacuna entre o relógio autoritativo do PostgreSQL e o runtime: o dispatcher não propaga `database_now` como âncora temporal, a resposta de renovação não devolve `serverNow`, e o worker ainda usa `Date.now()` para validade da lease e timestamp HMAC.
- A correção exige âncora de horário do servidor + relógio monotônico, recalibração em cada heartbeat e falha fechada para respostas temporais inválidas; trocar apenas para `performance.now()` seria incorreto para timestamp HMAC.
- Auditoria documentada em `Docs/V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md`. Nenhuma correção parcial foi aplicada; testes e CI permanecem pendentes.
## Unreleased — âncora temporal servidor/monotônica no worker heartbeat

- O dispatcher agora associa o timestamp PostgreSQL do claim a uma âncora monotônica capturada antes do round-trip, propagada pelo worker service até o runtime.
- O heartbeat runtime calcula validade da lease e timestamp HMAC a partir do tempo monotônico decorrido, sem depender de `Date.now()` no worker.
- A renovação do PostgreSQL devolve `serverNow`; o transporte HTTP valida o timestamp canônico e o runtime recalibra conservadoramente a âncora em cada resposta válida.
- Testes atualizados para dispatch anchor, resposta do banco, alteração do relógio de parede, regressão monotônica e ausência de horário autoritativo.
- Implementação ainda não validada por execução local/CI; PostgreSQL real e revisão do relógio usado pela autenticação HMAC do endpoint continuam pendentes.


## Unreleased — alinhamento HMAC com relógio PostgreSQL

- O endpoint de heartbeat usa clock_timestamp() do PostgreSQL como relógio padrão para validar a janela do timestamp HMAC.
- A verificação criptográfica ocorre antes da consulta assíncrona ao relógio do banco, evitando consultas PostgreSQL por requisições com HMAC inválido; conexões são liberadas mesmo em falhas.
- verifyWorkerRequest aceita relógio assíncrono; testes cobrem skew nos dois sentidos, limite, timestamp inválido e ausência de consulta ao banco para assinatura inválida. Execução dos testes e integração PostgreSQL real continuam pendentes.

## Unreleased — tipagem explícita dos resultados de leased worker task

- Tipar explicitamente a união discriminada do resultado do executor e de `Promise.race`, evitando inferência que exclua `cancelled` e mantendo os ramos de heartbeat, cancelamento externo, conclusão e falha.
- A correção está commitada; typecheck e testes ainda não foram executados. Nenhum workflow foi encontrado associado ao commit nas consultas passivas.

## Unreleased — fail-closed em falha inesperada do heartbeat

- Se o loop de heartbeat rejeitar inesperadamente, a tarefa agora é abortada e tratada como lease perdida (`lease-expired`); o host recebe o hook de terminação antes do retorno.
- Callback de observabilidade isolado e teste de regressão para exceção do relógio monotônico.
- Testes e typecheck ainda não executados.

## Unreleased — prioridade de lease loss no Promise.race

- Evitar que o cancelamento da tarefa provocado pelo próprio heartbeat masque uma perda de lease já registrada; a saída e o hook de terminação preservam a razão `lease-lost`.
- O teste existente de lease stale cobre a interrupção cooperativa; execução local/CI ainda pendente.

## Unreleased — preservação da razão de perda de lease

- A perda de lease já registrada prevalece sobre o resultado cooperativo `cancelled` da tarefa, preservando o motivo de fencing e a classificação correta do worker.
- Testes ainda não executados.
## Unreleased — classificação explícita de falhas do heartbeat

- O loop do worker agora tenta novamente apenas erros WorkerHeartbeatTransportError; falhas locais de relógio, erros de programação e violações de protocolo não são mascarados como falhas transitórias.
- O transporte HTTP classifica falhas de rede e respostas HTTP 408, 429 e 5xx como retryáveis dentro da janela segura da lease; status inesperados e payloads malformados permanecem não retryáveis.
- Exportado WorkerHeartbeatTransportError para implementações de transporte customizadas.
- Testes de regressão cobrem erro do relógio após resposta, estado de protocolo desconhecido, erro não classificado, falha de rede e HTTP 503.


### Least-privilege hosted outbox configuration
- Restricted `GITHUB_WEBHOOK_SECRET` validation to the webhook API role. The outbox process still requires the GitHub App ID/private key to mint installation-scoped tokens, but it does not receive webhook traffic and must not require the webhook signing secret.
- Added regression tests proving outbox startup validation succeeds without the webhook secret while webhook API validation fails closed when it is absent.
- Updated the hosted deployment runbook to distinguish role-specific secret requirements. Tests are committed; no local execution or CI result is claimed here.


### GitHub App private-key startup validation
- Hosted webhook/outbox configuration now parses the supplied PEM key and rejects non-RSA keys or RSA keys below 2048 bits before startup.
- Replaced the placeholder key fixture with a generated RSA key and added a regression test rejecting Ed25519 App keys.
- The validator still never copies the private key into the returned runtime configuration.


## Unreleased — bounded worker health-listener shutdown

- Added a configurable 10-second default drain bound to the optional worker health/readiness HTTP listener. After the bound, remaining accepted connections are force-closed so stalled probe clients cannot indefinitely delay worker-loop shutdown and PostgreSQL pool closure.
- Exposed `shutdownTimeoutMs` through the hosted worker process, validated to 1–300000 ms, and added regression coverage for an idle TCP connection and invalid timeout values.
- This is a bounded probe-server shutdown only; it does not impose an overall deadline on worker execution, GitHub API calls or database queries.
