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
- [x] Auditor estrutural inicial somente leitura, com regras declarativas de arquivos/diretórios obrigatórios e caminhos proibidos, limite de varredura e rejeição de traversal.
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
- [x] Documentar a fronteira de confiança, autenticação HMAC, replay protection, fencing de leases e sequência de integração do worker GitHub App (ADR; implementação ainda pendente).
- [x] Implementar o primeiro núcleo de autenticação HMAC de workers, com assinatura do corpo bruto, janela temporal, limite de payload e interface de consumo atômico de nonce (persistência PostgreSQL ainda pendente).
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
- A campanha formal de testes abrangentes será executada após o congelamento das funcionalidades.
- O workflow principal está temporariamente em execução manual (`workflow_dispatch`) para evitar rodar a matriz completa a cada commit durante a implementação.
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

- [x] Criar persistência PostgreSQL para nonces de workers com chave única composta e testes de duplicidade/rollback; endpoint HTTP e aceitação transacional de artefatos seguem pendentes.
