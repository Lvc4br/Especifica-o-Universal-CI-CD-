# Zero Configuration — Especificação de produto e arquitetura

**Status:** requisito central do produto; implementação incremental obrigatória  
**Escopo:** extensão VS Code, motor local, adaptadores, distribuição e experiência de primeira execução

## 1. Princípio inegociável

> O Universal CI/CD deve funcionar desde a primeira instalação, sem exigir que o consumidor instale runtimes auxiliares, shells, CLIs do próprio produto ou ferramentas de desenvolvimento apenas para iniciar uma análise.

A instalação da extensão deve entregar o núcleo funcional completo. Dependências internas do Universal CI/CD devem vir empacotadas com a extensão ou ser executadas pelo próprio host do VS Code. O consumidor não deve ser instruído a instalar PowerShell, Python, Node.js, GitHub CLI ou outro runtime para habilitar o produto.

Configurações avançadas ampliam ou personalizam o produto; não desbloqueiam sua funcionalidade básica.

## 2. Experiência esperada

1. A pessoa instala e habilita a extensão.
2. Ao abrir uma pasta, a extensão inicia uma análise leve, local e somente leitura.
3. O produto identifica manifestos, linguagens, frameworks, workspaces, gerenciadores e ferramentas disponíveis.
4. A interface explica o que foi detectado e quais verificações são possíveis.
5. O Universal CI/CD gera uma proposta de pipeline sem exigir YAML, JSON, UPS ou comandos manuais.
6. A pessoa pode executar verificações seguras e não destrutivas diretamente pela interface.
7. Ações que executam código do projeto, instalam dependências, alteram arquivos, publicam artefatos ou fazem deploy exigem consentimento contextual e explícito.
8. Resultados, logs, problemas e próximos passos aparecem em linguagem clara, com detalhes técnicos opcionais.

A extensão não deve abrir um terminal ou pedir instalação de dependência para concluir a análise inicial.

## 3. Runtime do produto: embutido, não solicitado

### 3.1 Núcleo

- A extensão usa o runtime Node.js disponibilizado pelo Extension Host do VS Code para o núcleo local.
- Lógica de detecção, normalização, planejamento, validação e relatórios deve ser executável sem subprocesso PowerShell.
- O pacote publicado deve conter todo código e contrato interno necessário para o primeiro uso offline.
- O núcleo não pode depender de pwsh, python, node externo, gh ou executáveis globais para iniciar, detectar ou gerar um plano.
- Não baixar binários na ativação da extensão como pré-condição para abrir o painel.

### 3.2 Ferramentas específicas de ecossistema

Nem toda ferramenta de compilação pode ou deve ser incorporada à extensão. A política é:

- Preferir wrappers e toolchains já presentes no projeto (por exemplo, npm, pnpm, yarn, gradlew, mvnw, dotnet, cargo) quando reconhecidos e seguros para a operação solicitada.
- Separar análise estática nativa do produto de build/test que exige toolchain externa.
- Quando uma capacidade realmente depender de ferramenta ausente, o produto deve continuar funcionando nas demais capacidades e explicar precisamente o que ficou indisponível.
- Não apresentar erro genérico de instalação nem bloquear toda a extensão por falta de uma ferramenta opcional.
- Se futuramente houver provisionamento gerenciado, ele deve ocorrer em armazenamento próprio da extensão, usar fontes oficiais ou verificadas, validar checksum/assinatura, fixar versões, registrar tamanho e origem e oferecer remoção/atualização. Nunca executar download silencioso de binário não verificado.
- A experiência não deve mandar a pessoa procurar sites, baixar ZIPs ou configurar PATH manualmente. O provisionamento gerenciado deve ser a via padrão quando tecnicamente e legalmente viável; nos demais casos, oferecer alternativa funcional e explicar o limite.

### 3.3 Compatibilidade e migração

- PowerShell permanece compatível com a CLI existente durante a migração, mas não pode ser requisito da extensão para o fluxo padrão.
- Não duplicar regras de negócio em PowerShell e TypeScript. Contratos e comportamento compartilhado devem ter uma única fonte de verdade.
- A extensão deve conseguir operar em Windows, Linux e macOS dentro da matriz declarada do VS Code, sem presumir shell ou caminho específico.
- A ausência de PowerShell nunca deve impedir ativação, detecção, inspeção UPS, planejamento local ou visualização de relatórios que o núcleo embarcado suporte.

## 4. Segurança e confiança

- A primeira análise é somente leitura e limitada ao workspace aberto.
- Não executar scripts, lifecycle hooks, plugins, builds, testes ou dependências apenas porque um manifesto foi encontrado.
- Não instalar pacotes nem modificar arquivos sem consentimento informado.
- Antes de executar código do projeto, apresentar comandos/ferramentas, diretório-alvo, origem da configuração e efeitos esperados.
- Separar aprovações por ação: instalar dependências, executar pipeline, escrever arquivos, publicar e fazer deploy.
- Nunca interpolar comandos em shell. Usar argumentos estruturados, allowlists, limites de tempo/saída e cancelamento.
- Tratar workspaces e repositórios desconhecidos como não confiáveis. A aprovação do usuário não deve ser apresentada como sandbox.
- Não enviar código, manifestos, logs ou segredos para serviços externos sem ação explícita e informação clara.
- Não alterar workflows existentes; oferecer diff/preview e preservar arquivos do usuário.

## 5. Detecção e planejamento automáticos

A detecção deve reconhecer, com evidência e nível de confiança:

- linguagens e manifestos;
- frameworks e ferramentas declaradas;
- gerenciadores e lockfiles;
- wrappers locais;
- monorepos, workspaces e múltiplos projetos;
- CI existente (GitHub Actions, GitLab CI, Jenkins e outros suportados);
- comandos de teste, lint, build e empacotamento declarados;
- requisitos ausentes e capacidades não suportadas.

O detector deve limitar profundidade, quantidade de arquivos, tamanho de leitura e tempo. Deve respeitar exclusões comuns (dependências, builds, caches, diretórios VCS) e não seguir symlinks/junctions fora da raiz sem política explícita.

O plano deve distinguir:
- **Disponível agora:** pode ser executado com o núcleo e capacidades já disponíveis.
- **Requer ferramenta do projeto:** há uma toolchain externa necessária.
- **Requer configuração:** falta informação que não pode ser inferida com segurança.
- **Não suportado:** ainda não há adaptador confiável.

A interface deve explicar a evidência usada e nunca inventar suporte.

## 6. Experiência de primeira execução

A extensão deve fornecer uma tela inicial única com:
- estado do workspace e progresso da análise;
- tecnologias detectadas e nível de confiança;
- resumo de capacidades prontas;
- recomendações de pipeline;
- botão para visualizar o plano;
- execução de verificações seguras;
- aprovação contextual para operações com efeitos;
- histórico e relatório legível;
- opção para desativar a análise automática por workspace.

Estados vazios devem ser úteis: projeto desconhecido, pasta vazia, manifesto inválido, workspace grande, ferramenta ausente, projeto misto ou rede indisponível não podem resultar em painel quebrado.

Mensagens devem dizer o que ocorreu, impacto, o que o produto ainda pode fazer e o próximo passo. Evitar expor nomes internos como UPS, adapter registry ou engine bridge ao consumidor comum.

## 7. Requisitos de desempenho e resiliência

- Ativação leve e sem bloqueio da interface.
- Detecção incremental, cancelável e com cache invalidado por mudanças relevantes.
- Não varrer recursivamente dependências, builds, caches ou diretórios VCS.
- Limites explícitos para arquivos, bytes, profundidade, processos e logs.
- Falhas isoladas por adaptador: um detector/adaptador com erro não pode derrubar o painel ou as outras capacidades.
- Funcionalidades centrais de leitura e planejamento devem funcionar offline.
- Atualização do produto não deve modificar o workspace.

## 8. Critérios de aceitação (Definition of Done)

A experiência Zero Configuration só pode ser considerada entregue quando os testes automatizados e manuais comprovarem:

1. Instalação limpa da VSIX em uma máquina sem PowerShell instalado.
2. Ativação, abertura do painel, detecção e geração de plano sem PowerShell, Python, Node.js externo ou GitHub CLI.
3. Análise inicial de projetos JavaScript/TypeScript, Python, Go, Rust, .NET e Java com fixtures reproduzíveis.
4. Ausência de alterações no workspace durante detecção e planejamento.
5. Execução segura de uma verificação nativa/embarcada sem instalar ferramentas externas.
6. Ferramenta ausente não bloqueia a extensão nem oculta capacidades independentes.
7. Ações que executam código do projeto ou alteram/publicam dados exigem aprovação específica.
8. Interface informa claramente o que foi detectado, o que é suportado e o que não pôde ser executado.
9. Testes em Windows, Linux e macOS conforme matriz de suporte anunciada.
10. Verificação do pacote VSIX confirma que os artefatos internos estão presentes e que nenhum caminho absoluto da máquina do desenvolvedor é necessário.

Não declarar o requisito concluído com base apenas em testes unitários, compilação ou presença de adaptadores.

## 9. Fases de implementação

1. **Núcleo embarcado:** contratos compartilhados e detector/planejador TypeScript independentes do PowerShell.
2. **First-run UX:** ativação, painel, estados, análise automática e plano sem configuração manual.
3. **Adaptadores nativos:** verificações locais que não dependam de toolchain externa.
4. **Toolchain management:** wrappers, descoberta de ferramentas, provisionamento gerenciado verificado quando viável e degradação elegante.
5. **Execução segura:** consentimentos granulares, isolamento progressivo, limites e cancelamento.
6. **Compatibilidade:** matriz Windows/Linux/macOS, testes de instalação limpa e verificação do pacote.
7. **Paridade e migração:** CLI Node.js multiplataforma e transição gradual do motor PowerShell legado.

## 10. Regra de produto

Se a primeira experiência exigir que o consumidor abra um terminal, instale um runtime ou procure uma dependência para conseguir usar a funcionalidade básica, o requisito Zero Configuration falhou. A solução deve ser incorporada ao produto, ou a capacidade deve ser degradada com transparência sem impedir o restante da experiência.
