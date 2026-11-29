# Integração da inspeção UPS v1 com o motor PowerShell

A extensão mantém o inspetor visual legado para documentos do contrato compartilhado. Para o contrato UPS v1 (`schemaVersion: "1.0"`, `kind: "universal-pipeline"`), use o comando **Universal CI/CD: Inspecionar UPS v1 pelo motor PowerShell (somente leitura)**.

## Fluxo

1. Abra a pasta do projeto no VS Code.
2. Configure `universalCicd.enginePath` para a pasta que contém `cicd.ps1`, se o motor não estiver na raiz do workspace.
3. Execute o comando da Command Palette e selecione o arquivo UPS v1.
4. A extensão inicia o PowerShell sem shell intermediário e passa `-ProjectPath` e `-UpsPath` como argumentos separados.
5. O motor valida o contrato, a allowlist de adapters, IDs, dependências, ciclos, diretórios e timeouts, e imprime o resultado no canal Output.

## Segurança

- A inspeção não executa adapters, scripts, builds, testes ou deploys.
- Não instala dependências nem altera arquivos do projeto.
- O caminho do arquivo UPS é encaminhado como argumento separado, sem interpolação em shell.
- O documento deve estar dentro da raiz física do projeto e tem limite de 1 MB.
- Links simbólicos e junctions são resolvidos antes de validar a localização física do arquivo e dos diretórios de trabalho; escapes para fora da raiz são rejeitados.
- Cada pipeline aceita no máximo 500 etapas e cada etapa no máximo 500 dependências.
- Diretórios de trabalho precisam existir e permanecer dentro da raiz física do projeto.
- A inspeção é independente do fluxo de execução, que continua exigindo aprovação explícita.

## Exemplo

Consulte [ups-v1-python.json](examples/ups-v1-python.json) e o contrato em [ups.schema.json](../Schemas/ups.schema.json).

## Validação local

```powershell
pwsh -NoProfile -File .\Tests\Smoke.ps1
npm test --workspace universal-cicd-vscode
```

O primeiro comando testa o inspetor do motor PowerShell; o segundo testa a integração TypeScript e os comandos registrados no manifesto.
