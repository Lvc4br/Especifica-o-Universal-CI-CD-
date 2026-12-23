# Gate de prontidão comercial — extensão VS Code Universal CI/CD

**Status: BLOQUEADO / NÃO APROVADO PARA VENDA OU PUBLICAÇÃO COMERCIAL (avaliação inicial em 17/12/2026).** Checklist de evidências, não certificação, parecer jurídico ou garantia de ausência de problemas.

## Escopo do produto

O produto principal aqui avaliado é a **extensão para Visual Studio Code** (manifesto em `integrations/vscode/package.json`, versão observada 0.9.2, engine declarada VS Code `^1.90.0`) e os arquivos efetivamente incluídos no VSIX. O motor PowerShell local e outros componentes só entram no gate conforme forem distribuídos, invocados ou anunciados junto da extensão.

O GitHub App, PostgreSQL, worker, sandbox Docker/Vercel e execução remota são **componentes auxiliares condicionais**: aplicar os gates específicos somente se forem ativados, vendidos, hospedados ou incluídos no pacote/oferta. Não presumir que a extensão seja SaaS. A avaliação por extensão local/VSIX não autoriza a oferta de serviço remoto.

## Critério de decisão

A venda/publicação comercial requer evidência para cada item aplicável, associada ao commit/tag, versão do VSIX, responsável e data. Status permitidos: **PASS (evidência revisada), BLOCKED, NOT APPLICABLE (com justificativa), NOT VERIFIED**. Não basta marcar checkbox. Aprovação final exige mantenedor e revisão humana qualificada onde há interpretação jurídica.

## E0 — Titularidade, licença e direitos de distribuição (BLOCKER)
- [ ] Confirmar autoria e direitos de cada arquivo do código da extensão, engine incluída/distribuída, assets, ícones, screenshots, documentação, snippets e templates.
- [ ] Revisar contribuições e contratos de trabalho/aprendizagem, estágio, consultoria, NDA, cessão de IP e possíveis obras produzidas para empregadores/clientes ou em contexto de terceiros. Obter autorização escrita ou excluir material não autorizado.
- [ ] Verificar licença do repo e pacote VSIX; conferir texto MIT, notices e se cada dependência distribuída permite a forma comercial planejada.
- [ ] Gerar SBOM (SPDX/CycloneDX) do pacote efetivo, incluindo dependências transitivas e itens bundled; analisar licenças, vulnerabilidades, avisos, copyleft, patentes e atribuições. Produzir THIRD_PARTY_NOTICES quando requerido.

**Evidência automatizada:** a CI executou `npm audit --omit=dev --workspace=universal-cicd-vscode --audit-level=low` no run `50323816428` (commit `3fe5347`) e reteve o relatório JSON. O resultado registrou zero advisories conhecidos (0 low/moderate/high/critical), com metadados de 89 dependências prod e 4 dev no contexto do lockfile avaliado. Como essa contagem não está isolada no VSIX e reflete o contexto do lockfile monorepo, trate-a como verificação conservadora de dependências npm, não como prova restrita ao runtime da extensão. Não cobre código próprio, dependências não npm, binários ou falhas ainda não catalogadas.

A CI também gera CycloneDX diretamente do VSIX final, após empacotamento e verificação de integridade. O gerador valida o manifesto, confirma a versão do contrato compartilhado bundled e registra hashes SHA-256 de todos os arquivos sob `extension/`, além de modelar o contrato como dependência runtime. O artefato foi gerado e inspecionado no run `50323715492`; a revisão de licenças e titularidade permanece pendente. O inventário não substitui análise de vulnerabilidades de código próprio ou componentes não npm: a embalagem usa `vsce package --no-dependencies` e inclui contratos compartilhados staged. A reconciliação do conteúdo efetivo do VSIX, licenças/notices e dependências não npm continua pendente; este item permanece BLOCKED.
- [ ] Validar direitos sobre marca/nome “Universal CI/CD”, publisher ID, logos e assets; checar colisões e não insinuar afiliação oficial Microsoft.
- [ ] Revisão jurídica qualificada para dúvidas de titularidade, licença ou contratos. Arquivar evidências fora do repositório público quando houver documentos pessoais/contratuais.

## E1 — Requisitos de distribuição VS Code / Marketplace
- [ ] Manifesto completo e correto: name, publisher, version SemVer, engines.vscode não wildcard, comandos/activation events e licença coerentes; versão mínima declarada testada.
- [ ] VSIX limpo: inspecionar conteúdo final, arquivos excluídos/incluídos, ausência de secrets, .env, tokens, dumps, dados pessoais e artefatos de desenvolvimento.
- [ ] Validar `vsce package`, instalação limpa via VSIX, atualização de versão, desinstalação e comportamento pós-reinstalação.
- [ ] README, CHANGELOG, LICENSE e SUPPORT (ou canal claro de suporte) preparados para o pacote e Marketplace; instruções, limitações, compatibilidade e screenshots são verdadeiros.
- [ ] Conferir requisitos atuais do Marketplace, imagens/ícones/badges, publisher identity e políticas aplicáveis. Publicação não deve ser automatizada sem autorização expressa.
- [ ] Credenciais de publicação: preferir Trusted Publishing/federação quando suportada; não armazenar PAT/token de longa duração no repo, logs ou workflows. Restrição de acesso, rotação/revogação e processo de incidente documentados.
- [ ] Definir processo de lançamento, versionamento, rollback/unpublish, correção de vulnerabilidades e resposta a remoção do Marketplace.

## E2 — Segurança e permissões da extensão (BLOCKER)
- [ ] Threat model da extensão-host VS Code: filesystem (workspace e fora dele), processos externos, shell/PowerShell, rede, webviews, configurações, relatórios e arquivos gerados.
- [ ] Auditar cada comando, activation event, configuração e chamada VS Code API; documentar finalidade e confirmar que não há privilégio/side effect não anunciado.
- [ ] Execução: default seguro, aprovação explícita para ações mutáveis/execução, apresentação do plano, prevenção de command injection, caminhos traversal, symlink/junction, workspace não confiável e cancelamento/timeouts. Confirmar quais controles são reais versus apenas UX.
- [ ] Extensão não pode ser descrita como sandbox por si só: extensão host tem permissões similares ao VS Code. Código de projeto executado deve ser tratado como não confiável; limites/isolamento precisam ser comprovados separadamente.
- [ ] Revisar webviews (CSP, escaping, textContent, fontes locais, links externos), mensagens entre host e webview e caminhos de artefatos.
- [ ] Auditar dependências e cadeia de build; scan de secrets, SCA, malware e integridade; remover dependências não necessárias.
- [ ] Testes adversariais para secrets em output/report, arquivos grandes/malformados, symlinks, path traversal, processos interrompidos, concorrência, execução sem aprovação, workspace com dados sensíveis e permissões excessivas.
- [ ] Canal de disclosure responsável, triagem e política de correção de vulnerabilidades publicados.

## E3 — Privacidade, telemetria e LGPD (BLOCKER)
- [ ] Inventariar dados processados pela extensão: nomes/caminhos de workspace, arquivos de configuração, saída de comandos, logs, relatórios, identificadores de repositório, credenciais e telemetria (se houver).
- [ ] Confirmar em código e testes se existe transmissão de dados para rede, analytics, AI providers, GitHub, Vercel, Netlify ou outros; identificar endpoints, payloads, finalidades e controle do usuário. Se não há transmissão para determinado recurso, registrar evidência.
- [ ] Definir minimização, finalidade, retenção, exclusão, consentimento/controle de opt-in e redaction; telemetria desligada por padrão ou disclosure e opt-out compatíveis com as regras aplicáveis.
- [ ] Nunca incluir tokens, secrets, código privado ou conteúdo bruto de logs em analytics/support sem necessidade e consentimento explícitos.
- [ ] Aviso de privacidade claro, canal para titulares/incidentes e revisão de papéis/controlador-operador conforme oferta. Assessoria/DPO quando aplicável.
- [ ] Não afirmar “LGPD compliant” por checklist ou apenas por testes automatizados.

## E4 — Qualidade, compatibilidade e experiência
- [ ] CI requerida verde para o commit exato; testes extension host, unitários, integração, PowerShell engine e pacote VSIX repetíveis.
- [ ] Matriz real de OS (Windows/Linux/macOS se anunciado), versões VS Code (incluindo mínimo `^1.90.0`), PowerShell 7.2+, Node/runtime e ferramentas de projeto suportadas. Não declarar plataformas sem testes.
- [ ] Instalação/upgrade/uninstall, settings migration, workspace vazio, monorepo, erros de ferramenta ausente, timeout, cancelamento e recovery testados.
- [ ] Matriz de adapters/linguagens indica nível de maturidade e limites; “universal” não deve prometer compatibilidade integral sem comprovação.
- [ ] Sem bugs críticos/altos abertos não aceitos; performance e limites de output/path são testados e documentados.
- [ ] Teste manual de UX para comandos, aprovações, dashboards, Problems panel, mensagens e acessibilidade básica.

## E5 — Informações comerciais e suporte
- [ ] Decidir modelo (gratuito, pago, dual license ou venda de serviços) e esclarecer exatamente o que o comprador recebe: extensão, engine, updates, suporte, integrações e/ou serviços.
- [ ] Termos/licença comercial, política de suporte, atualização, reembolso/cancelamento se houver, garantia/disclaimer e limites revisados juridicamente.
- [ ] Página de produto descreve preço, versão, compatibilidade, dependências, limitações, coleta de dados e suporte com claims verificáveis.
- [ ] Canal de suporte e SLA apenas se operacional e mensurável; política de segurança e disclosure vulnerabilidades acessíveis.
- [ ] Não anunciar “100% seguro”, “sem risco”, “certificado”, “sandbox” ou conformidade legal sem evidência adequada.

## E6 — Componentes remotos/hosted (CONDICIONAL)
Aplicável apenas se a oferta comercial habilitar GitHub App, PostgreSQL hospedado, worker, Docker/Vercel sandbox, runner remoto, armazenamento de artifacts ou SaaS:
- [ ] Threat model e isolamento de tenant/installation, secrets, grant/leases, webhooks, tokens e artifacts; validação independente proporcional ao risco.
- [ ] Provisionamento real, TLS, secret manager, mínimos privilégios, backup/restore drill, monitoramento, quotas, limites, retenção e runbooks demonstrados.
- [ ] DPA, subprocessadores, transferências, termos, SLA/SLO, incidentes, faturamento e localização dos dados definidos/revisados conforme aplicabilidade.
- [ ] E2E real com PR/fork e ambiente de sandbox; build e imagem verificáveis; egress/CPU/memória/tempo/cancelamento/cleanup comprovados.
- [ ] Permissões GitHub App (incluindo Checks: write quando aplicável) justificadas, revisadas e aprovadas pelo mantenedor; não habilitar sem autorização.
Se remoto não fizer parte da oferta inicial, marcar N/A com escopo explicitamente local/VSIX, sem transferir a aprovação para release hosted futura.

## E7 — Release control
- [ ] Tag/versão e commit congelados; release notes e known issues.
- [ ] Hash do VSIX, SBOM, notices e relatório de scanners anexados ao registro de release.
- [ ] Pipeline de build/publicação protegido, credenciais isoladas, aprovação humana e proveniência verificável.
- [ ] Revisão de Marketplace e checklist pós-publicação, monitoramento de feedback e rollback/unpublish prontos.
- [ ] Decisão final (PASS/BLOCKED) registrada; nenhuma publicação comercial automática ou merge decorre deste documento.

## Estado observado nesta avaliação
- Manifesto da extensão visto em `integrations/vscode/package.json`: versão 0.9.2, publisher `Lvc4br`, licença MIT, VS Code engine `^1.90.0`. Isto é inspeção de configuração, não validação Marketplace.
- O repositório registra que a extensão CI tem matriz Windows/Ubuntu e VSIX packaging, mas o estado do CI deve ser consultado para o HEAD exato; não se presume sucesso.
- O README declara que o executor local não é sandbox e que mascaramento de secrets é heurístico; esse limite deve permanecer claro nas mensagens comerciais.
- Titularidade, SBOM/licenças do pacote, comportamento de transmissão/telemetria completo, instalação/update UX, avaliação jurídica e publicação Marketplace seguem **NOT VERIFIED/BLOCKED**.


## Evidência técnica preliminar — 18/12/2026

- A CI da extensão passou em Ubuntu, Windows e empacotamento/integridade VSIX no HEAD `79c67153077028f751914675f9632e9916c067d8` (workflow run `50314009966`). A CI Monorepo e a CI da extensão foram acionadas novamente após a inclusão do changelog da extensão; seus resultados para o HEAD subsequente devem ser consultados antes de atualizar o status final.
- Artefato inspecionado: `universal-cicd-vscode-0.9.2.vsix`, gerado no workflow run `50314009966`. SHA-256 do VSIX: `cd9a991c90f3425bcd753b571e24c4350c4d6fe7b791cd5e0107b425f2931ba2`. SHA-256 do ZIP de artefato: `5559ecc7d2f1d56274c56c4e6006ebd2200f47a0414c75ed3fa25dcd51b407d5`.
- A inspeção confirmou 113 entradas, manifesto `universal-cicd-vscode` versão `0.9.2`, publisher `Lvc4br`, licença declarada MIT, engine VS Code `^1.90.0`, contratos compartilhados empacotados e `LICENSE.txt` presente. Não foram encontrados nomes de arquivos sensíveis nem correspondências para padrões comuns de chaves privadas, GitHub tokens ou AWS access keys na varredura preliminar.
- A varredura foi heurística e limitada a padrões conhecidos; não substitui scanner de secrets, malware, SCA, revisão de conteúdo, instalação limpa ou auditoria de licenças.
- **E1 permanece parcialmente não verificado:** não houve instalação limpa/upgrade/uninstall manual nem revisão integral dos metadados e conteúdo para Marketplace.
- **E0 permanece BLOCKED:** titularidade/contribuições, SBOM completa, licenças transitivas/notices e revisão jurídica não foram auditadas. Nenhum PASS comercial é inferido desta evidência.


### Confirmação do changelog no VSIX — 18/12/2026

- O workflow VS Code Extension CI `50314312769` concluiu com sucesso em Ubuntu, Windows e empacotamento/integridade no commit `d339c57c6ae6a1c9002641a5d16636febeb238f6`.
- Artefato `universal-cicd-vscode-0.9.2.vsix`, artifact ID `17233547886`. SHA-256 do VSIX: `79120b72e8f4ad816042b953917e42cb00ddcb18c8726fd9ac819afa0f751738`.
- Inspeção do pacote confirmou `extension/changelog.md` (114 entradas no total), além do manifesto, licença e contratos compartilhados. Portanto, o changelog agora acompanha efetivamente o VSIX gerado.
- A Monorepo CI `50314312852` ainda estava executando no momento deste registro; consultar o resultado final antes de considerar a validação integral do commit concluída.


## Revalidação de CI e artefatos — 22/12/2026

- No commit documental `2b629c4a44bb81abbfb89e912e04265b1f14c3c7`, os workflows Monorepo CI `51111474503` e VS Code Extension CI `51111474468` concluíram com sucesso. Todos os jobs listados nesses dois runs terminaram em `success`; a evidência não inclui instalação manual limpa, upgrade/uninstall ou revisão legal.
- O run de extensão `51111474468` reteve os artefatos `universal-cicd-vscode-0.9.2` (artifact ID `17570021074`), `universal-cicd-vscode-npm-audit` (`17569882527`) e `universal-cicd-vscode-vsix-sbom` (`17569578166`). O VSIX expira em 05/01/2027; SBOM e npm audit em 22/03/2027.
- Esses artefatos são evidência reproduzível de build e geração de relatórios, não aprovação do conteúdo, da titularidade, das licenças transitivas, de notices ou da distribuição comercial.
- E0, E2 e E3 permanecem BLOCKED; E1/E4/E5 seguem parcialmente não verificados. E6 é condicional ao escopo hosted. Nenhuma release ou publicação foi autorizada.


## Atualização de evidência — CI, lifecycle e inventário de notices — 23/12/2026

- HEAD avaliado: `e55bb422c4ffb3989ca1f91b5c89fbea6b867b38`.
- VS Code Extension CI [#1764](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51384658008): **success**. Empacotamento, audit npm de produção, typecheck, build/testes, integridade do VSIX, lifecycle install/uninstall/reinstall, SBOM e notices concluídos. O lifecycle confirmou que a extensão deixou de constar em `--list-extensions --show-versions` após a desinstalação e foi instalada novamente.
- Monorepo CI [#1923](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51384657838): **success**, com typecheck/build/testes dos workspaces e smoke tests PowerShell Ubuntu/Windows aprovados.
- O teste do gerador SBOM passou no job Ubuntu; foi ignorado no job Windows pela condição explícita `runner.os == 'Linux'`. Testes de notices passaram em Ubuntu e Windows.
- Artefatos: VSIX `17684423590`, SBOM `17684189116`, inventário notices `17685825132`, npm audit `17685495385`. O VSIX tem retenção de 14 dias; os demais artefatos de evidência têm retenção de 90 dias.
- A CI agora comprova instalação limpa em perfil isolado, desinstalação observada pelo inventário do VS Code e reinstalação. **Upgrade entre duas versões distintas e validação manual de GUI/Extension Host continuam não verificados.**
- O inventário SBOM/notices registra a extensão e os componentes distribuídos, mas não determina autoria/proveniência, titularidade, NOTICE obligations, patentes, marcas, conteúdo de terceiros manualmente incorporado ou compatibilidade comercial. A revisão humana/jurídica permanece necessária.
- **E0 permanece BLOCKED.** A ausência de licença declarada em `@universal-cicd/contracts@0.1.0` requer confirmação documentada de escopo e direitos antes de distribuir comercialmente.
- **E1 permanece parcialmente NOT VERIFIED:** instalação/desinstalação/reinstalação automatizadas passaram; upgrade, UX manual, requisitos atuais do Marketplace, suporte e release process permanecem pendentes.
- A aprovação dos workflows não altera o status geral: **BLOQUEADO / NÃO APROVADO PARA VENDA OU PUBLICAÇÃO COMERCIAL**. PR #127 permanece Draft; nenhuma publicação foi feita.


## Evidência de upgrade automatizado sintético — 23/12/2026

- VS Code Extension CI [#1774](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51392128790), commit `eb6b4720def0c98769e68120eb53fce4f3b8e8a5`: **success** nos três jobs.
- Lifecycle automatizado passou por instalação de fixture `0.9.1`, atualização para VSIX `0.9.2`, inventário de versões, uninstall, confirmação de ausência e reinstall.
- Monorepo CI [#1933](https://github.com/Lvc4br/Especifica-o-Universal-CI-CD-/actions/runs/51392129024): **success** nos três jobs.
- Artefatos gerados: VSIX `17685704585`, SBOM `17686723060`, notices `17688160893`, npm audit `17688056187`.
- Esta é evidência automatizada do mecanismo de atualização, não de migração de dados entre versões históricas reais. GUI/Extension Host manual, compatibilidade mais ampla, auditoria de titularidade/licenças e Marketplace seguem pendentes.
- **E0 permanece BLOCKED** por direitos, proveniência e escopo de licença/contribuições; **E1 permanece parcialmente NOT VERIFIED**. CI verde não é autorização comercial nem de publicação.
