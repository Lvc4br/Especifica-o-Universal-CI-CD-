# Guia para começar com o Universal CI/CD

Este guia explica CI/CD e orienta o primeiro uso do Universal CI/CD, inclusive para quem nunca configurou automação.

## 1. O que é CI/CD?

**CI (Continuous Integration / Integração Contínua)** é a prática de integrar mudanças de código frequentemente e validar cada mudança automaticamente. Uma rotina típica compila o projeto, executa testes e verifica padrões de qualidade.

**CD** pode significar:
- **Continuous Delivery (Entrega Contínua):** mantém uma versão validada pronta para publicação, mas uma pessoa ou regra decide quando publicar.
- **Continuous Deployment (Implantação Contínua):** publica automaticamente mudanças que passam pelas verificações e regras definidas.

CI procura problemas cedo; CD torna a entrega repetível, previsível e controlada.

## 2. Por que isso importa?

Um fluxo bem configurado pode:
- encontrar erros logo após uma alteração;
- reduzir regressões e retrabalho;
- padronizar verificações entre desenvolvedores;
- tornar releases mais frequentes e previsíveis;
- registrar evidências do que foi validado;
- reduzir tarefas manuais repetitivas;
- facilitar colaboração e revisão de código.

CI/CD não garante software sem bugs. Melhora a consistência das verificações e a rapidez com que problemas são encontrados.

## 3. Como funciona um pipeline?

1. Alguém envia um commit ou abre um Pull Request.
2. O provedor inicia um runner (máquina que executa tarefas).
3. O ambiente prepara as dependências.
4. O pipeline executa verificações, testes e build.
5. Os resultados ficam registrados como checks e logs.
6. Se tudo passar, a mudança pode ser considerada para integração. A publicação pode exigir aprovação adicional.

Um check verde significa que as tarefas configuradas passaram naquele commit; não é certificação geral do produto.

## 4. O que o Universal CI/CD faz hoje?

O núcleo atual é um orquestrador local modular. Ele identifica marcadores de tecnologias, gera um plano, valida configurações e pode executar adaptadores conhecidos com aprovação explícita. Também gera relatórios JSON.

A extensão VS Code oferece interface e inspeção. A integração GitHub está em desenvolvimento. Nem todas as integrações, linguagens ou etapas têm o mesmo nível de maturidade.

**Requisito atual:** o motor CLI exige PowerShell 7.2 ou superior. A independência desse runtime é uma evolução arquitetural planejada, com migração gradual para um runtime nativo multiplataforma e compatibilidade temporária com o motor atual. A extensão VS Code, sozinha, não substitui o motor CLI.

## 5. Requisitos atuais

- Windows ou Linux com PowerShell 7.2+; macOS ainda precisa de validação explícita na matriz de CI.
- Git para clonar o repositório.
- Ferramentas do projeto (por exemplo, Node.js/npm, Python, Go, Rust, .NET ou Java).
- VS Code compatível com a versão indicada no manifesto, para utilizar a extensão.

O Universal CI/CD não instala automaticamente todas as ferramentas de cada linguagem. O adaptador precisa encontrar o executável correspondente no PATH.

## 6. Primeiro uso — modo seguro

Comece com um projeto de teste ou uma cópia do repositório. Não use projetos desconhecidos com credenciais disponíveis.

Abra PowerShell 7 na pasta do Universal CI/CD:

~~~powershell
pwsh ./cicd.ps1 version
pwsh ./cicd.ps1 init -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 validate-config -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 detect -ProjectPath "D:\Projetos\MeuApp"
pwsh ./cicd.ps1 plan -ProjectPath "D:\Projetos\MeuApp"
~~~

Substitua o caminho de exemplo pelo diretório real do projeto.

Esses comandos inicializam a configuração, validam, detectam tecnologias e geram um plano. **Gerar o plano não executa as etapas.** Revise .cicd/config.json e .cicd/plans/latest-plan.json.

Para simular sem autorização:

~~~powershell
pwsh ./cicd.ps1 run -ProjectPath "D:\Projetos\MeuApp"
~~~

A execução real exige aprovação explícita:

~~~powershell
pwsh ./cicd.ps1 run -ProjectPath "D:\Projetos\MeuApp" -Approve
~~~

Não use -Approve sem revisar comandos, manifests, scripts e dependências. Ferramentas como npm, Maven, Gradle e Cargo podem executar código definido pelo projeto.

## 7. Onde ficam os resultados?

- Configuração: .cicd/config.json
- Plano: .cicd/plans/latest-plan.json
- Relatórios: .cicd/reports/

Remova segredos e dados pessoais antes de compartilhar logs.

## 8. Como entender os resultados?

| Estado | Significado |
|---|---|
| PASSED | A etapa executou e terminou com sucesso |
| FAILED | A etapa executou e falhou |
| BLOCKED | Faltou requisito ou condição de segurança |
| NOT_APPLICABLE | A etapa não se aplica ou não foi declarada |
| PLANNED | Etapa prevista, ainda não executada |

NOT_APPLICABLE não significa que um teste passou.

## 9. Segurança e limitações

- O executor atual não é um sandbox.
- Aprovação explícita não torna código malicioso seguro.
- Não exponha tokens, chaves SSH ou credenciais a pipelines de fontes não confiáveis.
- Use VM ou contêiner descartável e sem credenciais para testar código desconhecido.
- O mascaramento de segredos é heurístico.
- A inspeção UPS v1 atual é somente leitura; não executa etapas UPS.
- O projeto está em desenvolvimento e não deve ser usado em produção.

## 10. Próximos passos

- [Matriz de adaptadores](ADAPTERS.md)
- [Integrações CI](INTEGRATIONS.md)
- [Arquitetura](ARCHITECTURE.md)
- [Distribuição beta](../DISTRIBUTION.md)
