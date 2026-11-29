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

## Regras operacionais

1. Não trabalhar diretamente em `main`.
2. Não mesclar PRs draft sem revisão e autorização do mantenedor.
3. Não fechar ou apagar branches de outras pessoas como forma de “limpeza”.
4. Antes de alterar a base de uma PR empilhada, verificar a ancestralidade e comparar o diff completo.
5. Depois de cada consolidação, executar os testes da extensão e o Smoke test PowerShell; não declarar sucesso antes dos checks concluírem.
6. Preservar artefatos locais não rastreados, especialmente `.artifacts/`.

## Critério para simplificar a árvore

Quando uma cadeia estiver aprovada, integrar pela ordem das dependências e só então rebasear a PR seguinte para que seu diff contenha apenas a mudança própria. Não usar merge commits de conveniência que ocultem duplicações ou mudanças inesperadas.
