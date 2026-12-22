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

A pipeline executou `npm audit --omit=dev --workspace=universal-cicd-vscode --audit-level=low` no run `50323816428` (commit `3fe5347`) e reteve o relatório JSON. O resultado registrou zero advisories conhecidos; os metadados indicaram 89 dependências prod e 4 dev no contexto do lockfile avaliado. A contagem não está isolada no VSIX e deve ser interpretada como verificação conservadora do contexto npm do monorepo. Não substitui análise de código próprio, binários, componentes não npm ou revisão manual.

A pipeline gera `universal-cicd-vscode.vsix.cdx.json` diretamente do VSIX empacotado. O gerador valida o manifesto, confirma a versão do contrato compartilhado bundled, registra hashes SHA-256 de todos os arquivos sob `extension/` e modela o contrato como dependência runtime. O artefato foi gerado e inspecionado no run `50323715492`. O inventário não substitui análise de vulnerabilidades de código próprio ou componentes não npm.

Status desta evidência: **SBOM DERIVADO DO VSIX GERADO E INSPECIONADO; AUDITORIA DE LICENÇAS/TITULARIDADE E REVISÃO JURÍDICA PENDENTES.** O gate comercial permanece bloqueado.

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


## Atualização de evidência CI — 22/12/2026

No commit `2b629c4a44bb81abbfb89e912e04265b1f14c3c7`, o workflow VS Code Extension CI `51111474468` concluiu com sucesso e gerou:
- VSIX `universal-cicd-vscode-0.9.2`, artifact ID `17570021074`;
- relatório npm audit, artifact ID `17569882527`;
- SBOM CycloneDX derivada do VSIX, artifact ID `17569578166`.

A existência dos artefatos não foi tratada como auditoria aprovada. O conteúdo integral da SBOM, os avisos de licenças/notices, a titularidade dos arquivos e a adequação jurídica ainda exigem revisão. O gate de licença/IP permanece **NÃO EXECUTADO — BLOQUEADOR**.


### Inspeção dos artefatos de CI — 22/12/2026

Os ZIPs dos artefatos `17569882527` (npm audit) e `17569578166` (CycloneDX SBOM) foram baixados e inspecionados:

- O relatório `npm-audit-production.json` registra **0 advisories conhecidos** (0 info/low/moderate/high/critical) e metadados de 89 dependências prod, 4 dev, 0 optional, 0 peer e 92 total. Isso representa somente a cobertura do npm audit no escopo executado; não cobre código próprio, ferramentas invocadas no host, binários externos, todas as licenças ou vulnerabilidades não conhecidas.
- A SBOM é CycloneDX 1.6, versão 1, gerada em `2026-12-22T16:37:36.330Z`, para `universal-cicd-vscode@0.9.2`. Contém 111 componentes: 110 entradas de arquivo do VSIX com hash SHA-256 e uma biblioteca runtime `@universal-cicd/contracts@0.1.0`.
- O registro SBOM da biblioteca `@universal-cicd/contracts@0.1.0` não contém campo de licença. Isso é uma lacuna de metadados a investigar; não prova, por si só, que o pacote não tenha licença. Confirmar a licença declarada na fonte e compatibilidade de redistribuição, depois regenerar a SBOM se necessário.
- O componente principal do produto declara MIT e o VSIX inclui `extension/LICENSE.txt`; isso não demonstra que todos os arquivos, contribuições e componentes de terceiros estejam cobertos por MIT.

**Conclusão:** evidência de SCA npm sem advisories conhecidos e SBOM do conteúdo do VSIX com hashes; auditoria de licenças, titularidade e notices continua **PENDENTE / BLOQUEADORA**.


#### Verificação da origem do componente sem licença na SBOM

A inspeção de `shared/contracts/package.json` na branch de trabalho confirmou `name: @universal-cicd/contracts`, `version: 0.1.0` e `private: true`, sem campo `license`. Não há arquivo LICENSE dentro de `shared/contracts`, mas existe um `LICENSE` MIT na raiz do repositório, com copyright 2026. O SBOM não inferiu essa licença para o componente bundled. Portanto, a lacuna observada é de metadados/atribuição explícita no SBOM e de rastreabilidade da titularidade das contribuições, não prova de ausência de licença. Como os arquivos são compilados/bundled no VSIX, confirmar formalmente que a licença MIT raiz se aplica ao pacote e a todas as contribuições, e registrar essa relação na SBOM/notices. **Permanece bloqueador E0 até a revisão de titularidade e confirmação documentada.**



### Atualização da CI e inventário de metadados npm — 22/12/2026

No HEAD `d84e3e9225ba5a4a591b53a0b6c2876cdc867456`, os workflows Monorepo CI (`51113074282`) e VS Code Extension CI (`51113074184`) concluíram com sucesso. A execução da extensão gerou VSIX artifact ID `17569787554`, SBOM CycloneDX artifact ID `17568734627` e relatório npm audit artifact ID `17570333260`. A CI passou nos cinco jobs; isso não equivale a aprovação de licença ou titularidade.

A inspeção de metadados do `package-lock.json` encontrou 89 entradas sob `node_modules/`: 86 pacotes npm externos com campo `license` e três links simbólicos de workspaces locais (`@universal-cicd/contracts`, `@universal-cicd/github-app` e `universal-cicd-vscode`), que não representam pacotes externos. Distribuição declarada nas 86 entradas externas: 73 MIT, 10 ISC, 2 Apache-2.0 e 1 BSD-3-Clause. Nenhuma dessas 86 entradas externas estava sem metadado `license` no lockfile.

**Limite da verificação:** a distribuição acima é um inventário de metadados declarados no lockfile, não uma validação das licenças completas, obrigações de NOTICE/atribuição, exceções, conteúdo efetivamente incluído no VSIX, origem de código ou compatibilidade com o modelo comercial. A embalagem usa `vsce package --no-dependencies`; portanto, não se deve assumir que todas as dependências do monorepo sejam redistribuídas no VSIX. O contrato compartilhado é staged no pacote e seu manifesto ainda não declara `license`. O MIT da raiz e o MIT do manifesto da extensão são evidências relevantes, mas a aplicabilidade da licença raiz a cada contribuição bundled precisa ser confirmada, registrada e refletida na SBOM/notices.

**Conclusão atual:** CI verde e inventário npm preliminar; auditoria jurídica/titularidade, revisão de notices e confirmação de licença do componente compartilhado permanecem **PENDENTES / BLOQUEADORAS**.

### Revalidação do HEAD da branch — 22/12/2026

O HEAD `5147b25a76fc5c5c5d95105b7f278c39cbfc89d6` foi validado após as atualizações documentais de auditoria. Monorepo CI run `51120535212` e VS Code Extension CI run `51120535094` concluíram com sucesso, seis jobs no total. A CI de extensão gerou VSIX artifact `17571424752`, SBOM CycloneDX `17571349869` e relatório npm audit `17573766073`. Isso confirma a execução dos checks automatizados no HEAD, sem converter o inventário de licenças em parecer jurídico nem aprovar a titularidade do código.


### Alteração do gerador SBOM após o baseline — pendente de CI

O gerador `integrations/vscode/scripts/generate-vsix-sbom.cjs` foi atualizado para registrar em propriedades CycloneDX o estado `UNDECLARED_IN_PACKAGE_METADATA` quando o manifesto do contrato bundled não declara licença. A propriedade também registra que o repositório contém uma licença MIT, mas que sua aplicabilidade ao componente não foi confirmada. O gerador não infere nem atribui MIT automaticamente. A alteração foi registrada no changelog; aguarda nova execução dos workflows no commit posterior ao baseline validado `5147b25a76fc5c5c5d95105b7f278c39cbfc89d6`.


### Inventário de notices derivado do VSIX — 22/12/2026

Foi adicionado `integrations/vscode/scripts/generate-third-party-notices.cjs`, que transforma os componentes não-file da SBOM CycloneDX do VSIX em um relatório `THIRD_PARTY_NOTICES.md`. A CI executa testes do gerador e publica o relatório como artefato separado. O relatório diferencia licença declarada de metadado ausente e não tenta inferir MIT a partir do arquivo de licença raiz.

A inspeção do artefato VSIX do run `51130860010` (commit `b58d9efc8799ee8d92900c6819703d7dd19ebd80`) encontrou 112 entradas no arquivo compactado. A SBOM correspondente registrou 111 componentes: 110 entradas de arquivo com SHA-256 e um componente de biblioteca, `@universal-cicd/contracts@0.1.0`, sem licença declarada no manifesto bundled. O manifesto principal da extensão declara MIT e o pacote contém `extension/LICENSE.txt`. A classificação de procedência do componente de contratos e a aplicabilidade formal da licença raiz continuam não confirmadas.

**Limite:** o inventário automatizado não identifica código de terceiros incorporado manualmente, autoria de assets, obrigações de NOTICE, patentes, marcas, termos completos ou cessões de contribuições. Não é parecer jurídico e não libera distribuição comercial. A validação CI do novo gerador ainda deve ser confirmada no commit que o contém.
