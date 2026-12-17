# Deploy de projetos na Vercel

Use **Universal CI/CD: Configurar deploy na Vercel** na Command Palette ou no grupo Análise do Dashboard.

O assistente pergunta a branch de produção e o diretório relativo do projeto, valida que o diretório existe dentro do workspace e cria:

`.github/workflows/universal-cicd-vercel.yml`

## Configuração necessária no GitHub

No repositório, abra **Settings → Secrets and variables → Actions** e cadastre:

| Secret | Conteúdo |
|---|---|
| `VERCEL_TOKEN` | Token pessoal de acesso à Vercel |
| `VERCEL_ORG_ID` | ID da equipe/conta Vercel |
| `VERCEL_PROJECT_ID` | ID do projeto Vercel |

Obtenha os IDs nas configurações do projeto/equipe Vercel ou no arquivo local `.vercel/project.json`. Nunca coloque tokens no YAML, no repositório ou no chat.

## Comportamento

- Pull requests executam apenas a verificação de diretório.
- Push na branch selecionada executa deploy de produção após a validação.
- Execução manual também respeita a condição da branch de produção.
- O diretório do projeto é passado à action como `working-directory`, sem interpolação em comandos shell locais.
- A extensão apenas gera o workflow. Não acessa a conta Vercel, não cria projetos, não lê secrets e não publica durante a configuração.

## Limites

- O projeto Vercel precisa existir e estar associado ao repositório/IDs fornecidos.
- Build e output seguem as configurações do projeto na Vercel; este assistente não inventa comandos de build.
- A action de deploy é uma dependência externa versionada por tag principal. Organizações com política de SHA pinning devem revisar e fixar a referência antes de uso.
- O job de validação inicial confirma apenas a existência do diretório; não substitui os testes/build específicos da aplicação.
- O deploy de produção exige os três secrets e permissões adequadas na conta Vercel.
