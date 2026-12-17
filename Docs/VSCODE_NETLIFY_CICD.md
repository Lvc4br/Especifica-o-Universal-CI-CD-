# Deploy de projetos na Netlify

Use **Universal CI/CD: Configurar deploy na Netlify** na Command Palette ou no grupo Análise do Dashboard.

O assistente solicita a branch de produção e o diretório publicado, valida o caminho real dentro do workspace e cria:

`.github/workflows/universal-cicd-netlify.yml`

## Secrets necessários

Em **Settings → Secrets and variables → Actions**, configure:

| Secret | Conteúdo |
|---|---|
| `NETLIFY_AUTH_TOKEN` | Token de acesso pessoal da Netlify |
| `NETLIFY_SITE_ID` | ID do site Netlify existente |

O token e o ID não são solicitados pela extensão nem gravados no workflow. Nunca cole tokens no chat ou no repositório.

## Comportamento

- Pull requests executam somente a verificação do diretório.
- Push na branch selecionada publica em produção após a validação.
- Execução manual respeita a mesma condição de branch.
- O diretório é fornecido como input da action, não interpolado em comando shell.
- A extensão apenas gera o arquivo; não chama APIs, não cria sites e não dispara deploy.

## Limites

- O site Netlify deve existir e o `NETLIFY_SITE_ID` deve corresponder a ele.
- O workflow publica os arquivos já existentes no diretório selecionado; não executa build. Para projetos que precisam compilar, configure uma etapa de build específica antes do deploy.
- A action externa é referenciada por tag. Organizações com política de SHA pinning devem revisar e fixar a referência.
- A verificação inicial confirma apenas a existência do diretório, não a qualidade do conteúdo.
- Configure os secrets e revise o workflow antes de permitir publicação em produção.
