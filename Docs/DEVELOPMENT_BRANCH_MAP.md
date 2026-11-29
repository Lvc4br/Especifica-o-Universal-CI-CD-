# Mapa de branches e Pull Requests

Este documento registra a topologia de desenvolvimento observada em 2026-11-29. Ele existe para evitar merges fora de ordem, duplicação de funcionalidades e conflitos entre linhas de trabalho.

## Cadeia da extensão VS Code

```text
PR #29  feat/vscode-static-site-cicd
  └─ PR #30  feat/vscode-vercel-static-deploy
       └─ PR #31  feat/vscode-netlify-deploy
            └─ PR #32  feat/vscode-native-activity-bar
                 └─ PR #36  feat/vscode-ups-engine-bridge
```

Cada PR dessa cadeia usa a branch anterior como base. A revisão deve respeitar essa ordem; uma PR empilhada não deve ser avaliada como se seu diff fosse independente da base.

## Cadeia do contrato UPS v1

```text
main
  └─ PR #34  feat/ups-contract-v1
       └─ PR #35  feat/ups-readonly-inspector
```

- #34 define o contrato e o schema UPS v1.
- #35 adiciona a inspeção read-only no motor PowerShell.

## Trabalho independente

- PR #33 (`fix/powershell-plan-command-quoting`) tem como base `main` e trata quoting de comandos no planejador PowerShell.

## Atenção à integração #36

A PR #36 está atualmente baseada em #32 e carrega cópias do schema UPS e do inspetor PowerShell para manter a integração testável nessa linha da extensão. Esses arquivos também são desenvolvidos nas PRs #34 e #35.

**Não mesclar #36 diretamente após #34/#35 sem consolidar as branches.** Antes da integração final, atualizar/rebasear a linha VS Code sobre a linha UPS integrada, remover as cópias redundantes e validar novamente os diffs e workflows. O objetivo é manter uma única fonte de verdade para o contrato e para o inspetor.

## Plano concreto de consolidação

1. Integrar a cadeia da extensão na ordem #29 → #30 → #31 → #32, após revisão e aprovação de cada PR.
2. Integrar o contrato UPS na ordem #34 → #35, também após revisão e aprovação.
3. Depois que as duas linhas estiverem na branch principal, atualizar a branch de integração da #36 sobre a principal atualizada (rebase, não merge de conveniência).
4. Na atualização da #36, preservar as mudanças próprias da extensão e manter as versões já integradas de `Schemas/ups.schema.json`, `Modules/Engine/Ups.ps1`, `cicd.ps1` e dos testes do motor; esses arquivos não devem reaparecer como uma segunda implementação no diff final.
5. Confirmar que o diff final da #36 contém somente a ponte VS Code, o empacotamento dos contratos, documentação específica e testes da extensão; executar ambos os workflows e revisar o artefato VSIX.

A inspeção comparativa confirmou que `Modules/Engine/Ups.ps1` e `Schemas/ups.schema.json` atualmente têm o mesmo conteúdo (mesmos blobs) nas linhas #35 e #36. A duplicação é de histórico/linhas de trabalho, não uma divergência funcional nesses dois arquivos. A consolidação deve preservar uma única cópia na principal.

## Regras operacionais

1. Não trabalhar diretamente em `main`.
2. Não mesclar PRs draft sem revisão e autorização do mantenedor.
3. Não fechar ou apagar branches de outras pessoas como forma de “limpeza”.
4. Antes de alterar a base de uma PR empilhada, verificar a ancestralidade e comparar o diff completo.
5. Depois de cada consolidação, executar os testes da extensão e o Smoke test PowerShell; não declarar sucesso antes dos checks concluírem.
6. Preservar artefatos locais não rastreados, especialmente `.artifacts/`.

## Critério para simplificar a árvore

Quando uma cadeia estiver aprovada, integrar pela ordem das dependências e só então rebasear a PR seguinte para que seu diff contenha apenas a mudança própria. Não usar merge commits de conveniência que ocultem duplicações ou mudanças inesperadas.


## Consolidação de formatos — PR #45

A PR #45 parte da linha de dashboard VS Code (#43) e consolida contratos compartilhados. Ela também resolve uma ambiguidade histórica: o nome UPS estava sendo usado tanto para o pipeline PowerShell baseado em adaptadores quanto para o grafo TypeScript com jobs e executáveis declarados.

- **UPS Adapter Pipeline 1.0:** preservado em `Schemas/ups.schema.json` e `Modules/Engine/Ups.ps1`; não foi substituído nem teve sua allowlist alterada.
- **Universal Workflow Graph 1:** nome oficial do contrato TypeScript `version/name/jobs/run.executable`, com schema, validador, planejador e análise DAG próprios.
- Os exemplos `ups-python.json` e `workflow-graph-python.json` são distintos e validados contra seus próprios contratos.
- A extensão mantém IDs de comandos existentes por compatibilidade, mas seus títulos distinguem os formatos.
- Nenhuma conversão automática ou execução direta de executáveis declarados foi introduzida.

A PR #45 não deve ser mesclada até que ambos os workflows CI passem, os testes manuais do Extension Development Host sejam executados e o diff seja revisado. Ela permanece draft.


## Catálogo de adaptadores — PR #46

A PR #46 está empilhada sobre a PR #45 e introduz `feat/adapter-catalog-v1`.

- O catálogo versionado é a autoridade para os IDs e metadados dos adaptadores.
- `npm run adapters:generate` atualiza as projeções do JSON Schema UPS e da allowlist do motor PowerShell.
- `npm run adapters:check` verifica que as projeções continuam sincronizadas sem modificar arquivos.
- O teste de contratos também compara o catálogo com o registry de runtime; o registry continua definindo executáveis e argumentos.
- A PR não altera a política de aprovação nem executa comandos durante a análise.\n- CI verde no SHA `f1f4c542e8ea57396647d126b14d7397316ef209`: Monorepo `46279698178`, VS Code Extension `46279698207`; VSIX artifact `15317242304`.

Não mesclar #46 antes da revisão e validação da #45; preservar a dependência da cadeia. A validação automatizada desta PR passou, mas testes manuais e revisão do diff ainda são necessários.


## Project Passport — PR #47

A PR #47 está empilhada sobre #46 e implementa a primeira versão local do Project Passport.

- Contrato versionado e validador em `shared/contracts`.
- Persistência no `workspaceState` local do VS Code, sem alterar arquivos do projeto.
- Fingerprint SHA-256 do caminho canônico sem persistir o caminho original.
- Armazena metadados técnicos e histórico limitado; não armazena conteúdo-fonte nem comandos de scripts.
- Comando de leitura do Passport com validação antes de exibir os dados.

A PR não implementa exportação, backend, login, banco, cloud ou sincronização.\n- CI verde no SHA `bf3d3d3616b04c3ef05f595d6181a9dbdf66ab7c`: Monorepo `46280358995`, VS Code Extension `46280358880`; VSIX artifact `15317319106`.\n- Testes manuais no Extension Development Host ainda pendentes. Não mesclar antes da revisão e validação das PRs #45 e #46.


## Inspector nativo UPS Adapter Pipeline 1.0 — PR #48

A PR #48 está empilhada sobre #47. Ela adiciona um validador TypeScript do formato UPS Adapter Pipeline 1.0, usando a lista de IDs gerada a partir do catálogo, e um comando nativo do VS Code para inspeção local somente leitura. O inspetor não inicia PowerShell nem executa adaptadores; o motor PowerShell continua sendo o runtime de execução aprovado.\n- CI verde no SHA `83cac6f9d2199a369440f278bf2b74c049cd507a`: Monorepo `46280957904`, VS Code Extension `46280957924`; VSIX artifact `15317782273`.


## Execução UPS com aprovação explícita — PR #49

A PR #49 está empilhada sobre #48 e adiciona `run-ups` ao motor PowerShell.
- Simulação padrão sem side effects de execução.
- `-Approve` obrigatório para iniciar adaptadores locais allowlisted.
- Dependências são respeitadas; dependentes são bloqueados após falha.
- Relatórios locais em `.cicd/reports`.
- CI verde no SHA `06377655fa72baa14112598b73249777e37f3b8e`: Monorepo run `46281789142`, VS Code Extension run `46281789273`; VSIX artifact `15318167691`.
- A confirmação modal do VS Code será uma etapa seguinte; esta PR oferece aprovação via CLI.



## Aprovação contextual VS Code — PR #50

A PR #50 está empilhada sobre #49 e adiciona o fluxo de revisão e aprovação para executar UPS Adapter Pipeline 1.0:
- Prévia de etapas e ferramentas do catálogo.
- Seleção de arquivo limitada à raiz física do workspace, arquivo regular até 1 MB, sem symlink.
- Modal de aprovação explícita com aviso de que o motor não é sandbox.
- Hash SHA-256 sobre os bytes revisados, revalidado pelo PowerShell imediatamente antes da execução.
- Cancelamento não inicia o executor.


### Validação da PR #50

- CI verde no SHA `c3245a007d313afea251c31af9b21be3826bedaa`.
- Monorepo CI `46283284091`: sucesso, inclusive smoke PowerShell.
- VS Code Extension CI `46283284090`: sucesso e VSIX artifact `15319046054`.
- Mergeability reportada pelo GitHub: true; PR permanece draft e não mesclada.
- Validação manual de UX e execução controlada no VS Code ainda pendente.
