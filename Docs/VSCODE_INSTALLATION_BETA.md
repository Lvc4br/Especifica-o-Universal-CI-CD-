# Instalação beta no Visual Studio Code

Esta é uma instalação de avaliação por VSIX. Não é uma publicação no Marketplace e não representa estabilidade para produção.

## 1. Baixar o VSIX

1. Abra a PR [#127](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/pull/127) e entre no workflow **VS Code Extension CI** do commit que deseja avaliar.
2. Aguarde o workflow concluir com sucesso, incluindo os testes Ubuntu/Windows e a validação do pacote.
3. Na seção **Artifacts**, baixe o artefato `universal-cicd-vscode-0.9.2` produzido por essa execução.
4. Extraia o ZIP baixado. Dentro dele estará `universal-cicd-0.9.2.vsix`.

Não use um artefato de execução com checks pendentes ou falhos. A existência do VSIX não representa aprovação para produção.

O artefato fica disponível por 14 dias no GitHub Actions. Uma nova execução substitui o artefato de avaliação anterior.

## 2. Instalar no VS Code

1. Abra o Visual Studio Code.
2. Abra **Extensions** (`Ctrl+Shift+X`).
3. Abra o menu de três pontos no painel de extensões.
4. Escolha **Install from VSIX...**.
5. Selecione `universal-cicd-0.9.2.vsix`.
6. Quando solicitado, recarregue a janela.

Alternativamente, pelo terminal:

```sh
code --install-extension universal-cicd-0.9.2.vsix
```

## 3. Abrir a extensão

- Clique no ícone **Universal CI/CD** na Activity Bar.
- Expanda as seções Workspace, Análise, Execução e Relatórios.
- A view antiga no Explorer também permanece disponível.
- Use o botão de atualizar no título da view para recarregar o estado.
- A Command Palette contém os comandos com prefixo `Universal CI/CD:`.

## 4. Conectar o motor PowerShell

A extensão e o motor são componentes separados. Para usar os comandos que chamam o motor:

1. Instale PowerShell 7.2 ou superior e confirme que `pwsh` está disponível no PATH.
2. Mantenha o repositório do Universal CI/CD clonado localmente.
3. Na Command Palette, execute **Universal CI/CD: Configurar localização do motor**.
4. Selecione a pasta que contém `cicd.ps1`.
5. Execute **Universal CI/CD: Diagnosticar motor** e confira o resultado no canal Output.

Também é possível configurar `universalCicd.enginePath` nas configurações do VS Code. Informe a pasta do motor, não o caminho do arquivo `cicd.ps1`.

## 5. O que pode ser avaliado

- Activity Bar e Tree View nativas.
- Dashboard e inspeção de UPS em modo somente leitura.
- Análise de tecnologias e criação assistida de pipeline Node.js.
- Geração local de workflows GitHub Pages, Vercel e Netlify.
- Integração com o motor PowerShell quando configurado.

A geração de workflows cria arquivos localmente; não faz commit, não configura secrets, não inicia deploy e não publica por conta própria.

## Limitações conhecidas

- Esta versão não é um executor distribuído de jobs nem um runner remoto.
- A análise de workspace tem limitações documentadas e não descobre automaticamente todos os monorepos.
- A criação assistida de pipeline UPS está limitada aos scripts Node.js declarados em `package.json`.
- A execução local do motor não é um sandbox. Revise scripts e dependências antes de aprovar qualquer execução.
- CI verifica compilação, testes, estrutura do VSIX e empacotamento. O teste manual no VS Code Desktop ainda deve ser realizado no computador de avaliação.
- Nenhum deploy real ou publicação no Marketplace foi realizado.

## Relatar problemas

Ao reportar um problema, informe versão do VS Code, sistema operacional, versão do PowerShell, etapa reproduzida e mensagens relevantes do canal **Output > Universal CI/CD**. Não inclua tokens, secrets ou credenciais.
