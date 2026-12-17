# Auditoria de licenças, cadeia de suprimentos e titularidade (IP)

**Status: NÃO EXECUTADA / BLOQUEADOR PARA DISTRIBUIÇÃO COMERCIAL.**
Este arquivo define a auditoria requerida; não declara que a auditoria já foi feita.

## Objetivo e escopo
Antes de vender, empacotar, hospedar ou sublicenciar Universal CI/CD, determinar o direito de distribuição comercial de cada componente do commit e artefato de release. A presença de arquivo LICENSE (atualmente MIT no repositório) não comprova direitos sobre cada contribuição, dependência, ferramenta, marca ou trabalho criado em contexto de terceiros.

## Auditoria requerida
- [ ] Registrar commit/tag e artefatos exatos sob avaliação.
- [ ] Inventariar fontes, contributors, autoria, forks, código copiado/adaptado, snippets, templates, workflows, docs, imagens, ícones, modelos e dados.
- [ ] Confirmar titularidade/cessão/licença de cada contribuição e verificar contratos aplicáveis (emprego, aprendizagem, estágio, consultoria, NDA, cessão de IP e projetos de clientes).
- [ ] Identificar material criado para empregadores/clientes ou sob recursos/tempo de terceiros e obter autorização escrita ou remover antes de qualquer uso comercial.
- [ ] Gerar SBOM de dependências diretas e transitivas por pacote/artefato (SPDX ou CycloneDX); incluir npm/pnpm, PowerShell modules, imagens OCI/Docker, runner toolchains e ferramentas distribuídas.
- [ ] Identificar licença e versão de cada dependência; revisar incompatibilidades, copyleft, obrigações de oferta de fonte, avisos, attribution, patentes, marcas e restrições de redistribuição.
- [ ] Revisar dependências vendorizadas, lockfiles, binários, plugins, extensões e optional/peer dependencies; distinguir ferramentas que só são invocadas no host das que são empacotadas.
- [ ] Verificar vulnerabilidades conhecidas (OSV/Dependabot ou ferramentas equivalentes), end-of-life e política de atualização.
- [ ] Produzir notices/THIRD_PARTY_NOTICES e preservar avisos exigidos; validar conteúdo da distribuição.
- [ ] Documentar exceções com componente, licença, análise, responsável, mitigação e aprovação jurídica quando necessário.
- [ ] Revisar licença do projeto, marcas e nome comercial; não confundir MIT com autorização de uso de marcas de terceiros.
- [ ] Repetir auditoria por release e após mudanças de dependências relevantes.

## Evidências a arquivar
1. SBOM versionado/associado ao release.
2. Relatório de licenças e exceções aprovado.
3. Inventário de autoria/contribuições e documentos de cessão/autorização em local privado apropriado (não inserir contratos ou dados pessoais no repositório público).
4. THIRD_PARTY_NOTICES correspondente ao pacote distribuído.
5. Registro de revisão e decisão do mantenedor/assessoria.

## Decisão
A auditoria só pode ser marcada como PASS quando os documentos/evidências foram analisados por responsável autorizado. Até lá, status é **não verificado** e comercialização permanece bloqueada por este gate.
