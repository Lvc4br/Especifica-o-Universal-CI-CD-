## Direção central do produto: Zero Configuration

O consumidor não deve instalar runtimes auxiliares para habilitar a extensão. A primeira instalação precisa oferecer análise, detecção e planejamento pelo núcleo embarcado. Configurações avançadas ampliam o produto; não completam sua funcionalidade básica. Requisitos, critérios de aceitação e fases estão em [ZERO_CONFIGURATION_PRODUCT_SPEC.md](./ZERO_CONFIGURATION_PRODUCT_SPEC.md).

- [ ] Núcleo embarcado na extensão, independente de PowerShell para ativação, detecção e planejamento.
- [ ] Experiência First Run: análise automática, plano sugerido e painel útil sem configuração manual.
- [ ] Adaptadores nativos e execução segura com consentimentos granulares.
- [ ] Gerenciamento verificado de toolchains quando necessário, sem downloads manuais pelo consumidor.
- [ ] Instalação limpa validada em Windows, Linux e macOS sem PowerShell.
- [ ] CLI Node.js multiplataforma e migração gradual do motor PowerShell legado.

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

## Ecossistema e crescimento do produto
- [ ] Definir SDK, contratos públicos e template para adaptadores comunitários.
- [ ] Publicar matriz verificável de linguagens, versões e capacidades.
- [ ] Criar fluxo opcional de descoberta de colaboradores e oportunidades de contribuição.
- [ ] Documentar APIs e metadados para descoberta por assistentes de IA, com permissões explícitas.
- [ ] Preparar guias de contribuição, governança, segurança e moderação comunitária.
- [ ] Medir adoção e qualidade com métricas transparentes e privacidade por padrão.
