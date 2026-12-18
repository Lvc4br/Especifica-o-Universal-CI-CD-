# Auditoria de licença e titularidade (IP) — extensão VS Code

**Status: NÃO EXECUTADA — BLOQUEADOR para venda ou distribuição comercial.** Documento de processo, não parecer jurídico nem certificação.

## Escopo e item comercial

A unidade principal a auditar é o VSIX produzido a partir de `integrations/vscode`, incluindo código compilado, recursos, arquivos de documentação e dependências que o pacote contém. Incluir o motor PowerShell e quaisquer binários, templates, workflows ou componentes externos quando forem distribuídos, bundled ou entregues como parte da oferta. Componentes GitHub App/worker/cloud entram apenas se comercializados, hospedados ou empacotados no escopo do contrato.

A licença MIT exibida pelo repositório e no manifesto da extensão não prova, por si só, titularidade de todas as contribuições, dependências, marca ou assets.

## Lista de auditoria
- [ ] Congelar commit/tag, versão VS Code extension e VSIX exato; registrar hashes e arquivo `vsix` inspecionado.
- [ ] Inventariar autoria, commits/contributors, arquivos originais, código copiado/adaptado, snippets, assets, logos, fontes, screenshots, templates e documentação do pacote.
- [ ] Validar direitos/cessões/licenças de todos os contribuidores; verificar contratos de emprego/aprendizagem, estágio, consultoria, NDA, cessão de IP e trabalho para clientes/empregadores/terceiros. Excluir ou obter autorização escrita para qualquer item cuja titularidade esteja em dúvida.
- [ ] Revisar licença do produto (MIT atual), cópia de LICENSE no pacote e consistência com `package.json` (`license` e engines); determinar se modelo de venda será distribuição MIT, serviços, suporte, dual licensing ou outro, sem supor que MIT impeça comercialização.
- [ ] Gerar SBOM SPDX/CycloneDX para as dependências realmente contidas no VSIX (direct/transitive); diferenciar dependências de desenvolvimento que não são embarcadas e ferramentas invocadas no host.
- [ ] Identificar licença/versão e condições de cada dependency; revisar copyleft, source-offer, notices, attribution, patent, marca, redistribuição e compatibilidade comercial. Gerar `THIRD_PARTY_NOTICES` quando aplicável.
- [ ] Revisar lockfiles, bundled JS, assets, icons, fonts, PowerShell modules, executáveis e optional dependencies. Conferir vulnerabilidades conhecidas e manutenção/EOL.
- [ ] Verificar permissões de uso do nome/publisher/branding “Universal CI/CD” e ausência de material que sugira endosso Microsoft.
- [ ] Revisão profissional qualificada em dúvidas jurídicas ou conflitos de licença; armazenar contratos e dados pessoais em local privado, nunca em repo público.
- [ ] Arquivar aprovação do mantenedor com pessoa responsável, data, commit e escopo do pacote.

## Evidência automatizada parcial

A pipeline VS Code gera `universal-cicd-vscode-workspace.cdx.json` em CycloneDX, selecionando dependências npm associadas ao workspace da extensão e publicando-o como artefato separado do VSIX. O artefato efetivamente inspecionado registra o monorepo como componente raiz e inclui o contrato compartilhado e ferramentas de desenvolvimento selecionadas; não deve ser apresentado como SBOM autônomo da extensão nem como SBOM definitivo do conteúdo binário final. O VSIX é empacotado com `--no-dependencies` e recebe contratos compartilhados staged; portanto, ainda é necessário reconciliar a lista efetiva do arquivo VSIX com o SBOM, incluir componentes não npm quando aplicável e revisar licenças/atribuições manualmente.

Status desta evidência: **GERAÇÃO AUTOMATIZADA IMPLEMENTADA; RECONCILIAÇÃO E REVISÃO DE LICENÇAS NÃO EXECUTADAS.** Não altera o status geral bloqueado.

## Evidências
1. Hash do VSIX, commit/tag e versão.
2. SBOM e relatório de dependências/licenças.
3. `THIRD_PARTY_NOTICES`/attributions conforme exigidos.
4. Inventário de autoria e autorizações, mantido privadamente.
5. Relatório de vulnerability/SCA scans e exceções aprovadas.
6. Decisão humana, qualificada quando necessário, associada à release.

## Regras de status
- **PASS:** evidências revisadas e autorizadas por responsáveis.
- **NOT VERIFIED:** não há evidência suficiente.
- **BLOCKED:** risco ou pendência impede distribuição.
- **N/A:** somente com justificativa explícita de escopo.

Auditar novamente a cada release e após alterações relevantes em código, assets, publisher, dependências ou formato de distribuição. Até o encerramento, a comercialização permanece bloqueada por este gate.
