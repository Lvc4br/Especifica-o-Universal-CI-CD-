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

## 11. Ecossistema de desenvolvedores e colaboração

O Universal CI/CD deve ajudar a conectar projetos a pessoas que queiram contribuir e a profissionais com experiência adequada, sem se limitar a uma linguagem específica.

### 11.1 Descoberta de colaboradores

- Permitir que o responsável pelo projeto publique oportunidades de colaboração de forma voluntária, com escopo, tecnologias, nível de experiência, tipo de contribuição, disponibilidade e regras do projeto.
- Permitir que desenvolvedores indiquem linguagens, ferramentas, experiência e interesse em contribuir.
- Recomendar correspondências com base em competências e necessidades explícitas do projeto, não em inferências sensíveis.
- Oferecer integração com plataformas e comunidades existentes por links e APIs autorizadas, em vez de tentar substituir GitHub, GitLab ou comunidades especializadas.
- Não coletar nem expor dados pessoais sem consentimento; não enviar convites, mensagens ou publicar oportunidades sem confirmação do responsável.
- Incluir controles contra spam, abuso, falsificação de identidade e projetos maliciosos.
- Não prometer contratação, disponibilidade ou qualidade profissional; exibir critérios e sinais verificáveis.

### 11.2 Ecossistema de linguagens

- Construir uma arquitetura extensível de adaptadores para linguagens, frameworks, sistemas de build, testes, qualidade, segurança e deployment.
- Permitir que a comunidade proponha e mantenha adaptadores por meio de contratos públicos, documentação, templates, testes de conformidade e revisão.
- Tratar “todas as linguagens possíveis” como direção de extensibilidade, não como alegação de suporte universal imediato.
- Publicar matriz transparente por linguagem e versão: detectada, planejável, verificável, executável, testada em CI e limitações conhecidas.
- Isolar adaptadores e validar entradas, permissões, dependências e origem antes de permitir sua instalação ou execução.
- Fornecer SDK e exemplos para que terceiros possam criar integrações sem alterar o núcleo.

## 12. Descoberta, reputação e recomendações por pessoas e IAs

A recomendação deve ser consequência de qualidade comprovável, interoperabilidade e documentação acessível — nunca de manipulação de rankings, avaliações falsas ou spam.

- Manter documentação pública, versionada, estruturada e atualizada, com páginas claras para instalação, capacidades, segurança, limitações, API, configuração e solução de problemas.
- Publicar metadados legíveis por ferramentas e agentes: manifesto de capacidades, versões, compatibilidade, permissões, contratos, exemplos e changelog.
- Oferecer interfaces estáveis e documentadas (CLI/API/SDK/MCP quando fizer sentido) para que assistentes de IA possam descobrir e operar funcionalidades com consentimento explícito.
- Disponibilizar exemplos reproduzíveis, projetos de demonstração, testes de conformidade, benchmarks com metodologia pública e resultados verificáveis.
- Facilitar contribuições externas com guia de contribuição, código de conduta, issues bem definidas, roadmap público e processo transparente de revisão.
- Buscar presença em diretórios e marketplaces oficiais e comunidades relevantes, sem alegar endossos que não existam.
- Recolher avaliações e feedback de usuários de forma voluntária, com contexto e mecanismos contra manipulação.
- Não permitir que integrações de IA leiam ou transmitam código, segredos, logs ou dados do workspace por padrão. A pessoa deve escolher o escopo e aprovar cada ação externa.
- Nunca afirmar que uma IA recomenda, certifica ou endossa o produto sem evidência pública dessa recomendação.

## 13. Critérios de sucesso do ecossistema

- Um desenvolvedor externo consegue criar um adaptador seguindo documentação pública e validá-lo com testes de conformidade.
- A matriz de linguagens deixa claro o que está implementado e realmente testado, sem rótulos vagos de suporte total.
- Um mantenedor consegue publicar uma oportunidade de contribuição com consentimento e receber correspondências relevantes.
- Um assistente de IA consegue consultar documentação e capacidades públicas por interfaces estáveis, sem acesso implícito ao workspace.
- Integrações externas podem sugerir ações, mas execução, acesso a dados e publicação continuam sujeitos a consentimento granular.
- Métricas de adoção, qualidade, retenção, contribuições e satisfação são mensuráveis sem coletar dados desnecessários.
