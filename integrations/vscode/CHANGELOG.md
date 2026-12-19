# Changelog — Universal CI/CD VS Code

Todas as alterações relevantes da extensão são registradas aqui. Este arquivo acompanha o pacote VSIX; não substitui as notas de release nem representa uma publicação.

## 0.9.2 — prévia de desenvolvimento

- Experiência nativa no VS Code para analisar o workspace, identificar tecnologias e preparar planos declarativos sem executar scripts, builds, testes, instalações ou deploys durante a análise inicial.
- Dashboard local com inspeção do plano gerado pelo motor, atualização quando o arquivo do plano muda e visualização somente leitura do Universal Workflow Graph.
- Comandos de Lint com prévia do plano e aprovação explícita separada para executar verificações allowlisted; auditoria estrutural somente leitura.
- Integração dos diagnósticos de qualidade com o painel Problems e apresentação do resultado mais recente do Quality Gate no dashboard.
- Integração com o motor PowerShell mantida como opcional; a experiência nativa básica não depende de conta remota ou GitHub CLI.
- Integração Docker permanece experimental e bloqueada preventivamente enquanto a materialização filtrada do workspace não garantir que arquivos sensíveis não sejam acessíveis ao código executado.

### Limites desta prévia

- Versão de desenvolvimento; não publicada no Visual Studio Marketplace e não aprovada para distribuição comercial.
- O executor local não é, por si só, um sandbox de segurança.
- A integração remota GitHub App/worker e qualquer infraestrutura hospedada não são presumidas como parte do produto local.
- Compatibilidade anunciada deve permanecer limitada às plataformas e versões efetivamente testadas.
