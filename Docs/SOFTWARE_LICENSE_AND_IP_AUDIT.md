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

A pipeline VS Code também executa `npm audit --omit=dev` no workspace da extensão e falha para advisories conhecidos a partir do nível `low`; o relatório JSON é retido quando gerado. Esse controle cobre apenas o grafo npm de produção e não substitui análise de código, binários, componentes não npm ou revisão manual.

A pipeline VS Code foi alterada para gerar `universal-cicd-vscode.vsix.cdx.json` diretamente do VSIX já empacotado. O gerador verifica o manifesto da extensão, confirma a identidade/versão do contrato compartilhado bundled e inclui hashes SHA-256 de todos os arquivos sob `extension/` no VSIX e modela o contrato compartilhado como dependência runtime. O VSIX é empacotado com `--no-dependencies`, por isso o SBOM inclui o contrato local que é efetivamente staged e não presume que ferramentas de desenvolvimento sejam dependências de runtime. A geração do novo formato ainda aguarda CI verde e revisão do artefato produzido. O inventário de arquivos é intencionalmente selecionado, não exaustivo; componentes nativos, módulos PowerShell ou outros recursos devem ser acrescentados caso sejam distribuídos no VSIX.

Status desta evidência: **GERADOR BASEADO NO VSIX IMPLEMENTADO; EXECUÇÃO/REVISÃO DO ARTEFATO NOVO PENDENTES; REVISÃO DE LICENÇAS NÃO EXECUTADA.** Não altera o status geral bloqueado.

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
