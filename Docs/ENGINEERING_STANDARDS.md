# Padrão de engenharia de software — Universal CI/CD

**Status:** baseline obrigatório do repositório; implementação gradual.  
**Escopo:** extensão VS Code/VSIX, engine PowerShell, contratos compartilhados e, quando habilitados, GitHub App, worker e runner remoto. Componentes hosted são condicionais e não transformam a extensão local em SaaS.

Este documento define como o produto deve ser especificado, construído, revisado, testado, versionado, distribuído e mantido. É uma política interna de engenharia; não declara certificação, conformidade integral ou equivalência formal a uma norma.

## 1. Princípios não negociáveis

1. Requisitos e critérios de aceite verificáveis.
2. Rastreabilidade entre requisito, risco, PR, commit, testes, evidências e versão.
3. Segurança, privacidade, confiabilidade, acessibilidade e manutenção como requisitos de produto.
4. Mudanças pequenas, revisáveis e reversíveis.
5. Falha de ferramenta ausente, teste não executado ou evidência inconclusiva nunca é aprovação.
6. Compatibilidade anunciada exige matriz de testes por versão.
7. Agentes automatizados obedecem às mesmas regras de branch, revisão, segurança e autorização.
8. Não chamar execução local de sandbox sem isolamento efetivamente imposto e testado.

## 2. Referências técnicas

| Referência | Aplicação | Limite |
|---|---|---|
| ABNT NBR ISO 9001:2026 | gestão de requisitos, processos, responsabilidades, informação documentada, avaliação e melhoria | sistema de gestão da qualidade; não é padrão técnico de segurança de software nem certificação automática |
| NIST SP 800-218 SSDF v1.1 | preparação organizacional, proteção do software, produção segura e resposta a vulnerabilidades | práticas recomendadas a integrar ao SDLC; não é selo de segurança |
| OWASP ASVS 5.0.0 | requisitos verificáveis para WebView/React, APIs e serviços HTTP | aplicar aos componentes Web/API pertinentes, não como checklist genérico de toda extensão desktop |
| Conventional Commits 1.0.0 | mensagens de commit padronizadas | convenção de equipe; não substitui revisão |
| Semantic Versioning 2.0.0 | compatibilidade e significado de versões públicas | requer política por artefato e contrato |
| CycloneDX / SPDX | inventário de componentes e dependências | SBOM não prova ausência de vulnerabilidades ou licenças incompatíveis |
| LGPD Skills baseline do repositório | privacy-by-design, minimização, redaction e checkpoints humanos | orientação interna, não parecer jurídico ou certificação |

A ABNT informa que a ABNT NBR ISO 9001:2026 foi publicada em 13/10/2026 e está em vigor, substituindo a edição 2015. Obter e controlar cópia oficial, mapear requisitos aplicáveis e planejar a transição com o responsável pelo SGQ. Não reproduzir texto protegido da norma. Revalidar edição e aplicabilidade em revisões futuras.

Fontes oficiais:
- ABNT: https://www.abntcatalogo.com.br/pnm.aspx
- NIST SP 800-218: https://csrc.nist.gov/pubs/sp/800/218/final
- OWASP ASVS: https://asvs.owasp.org/
- Conventional Commits: https://www.conventionalcommits.org/
- Semantic Versioning: https://semver.org/

## 3. Ciclo de vida obrigatório (SDLC)

### Descoberta e requisitos
- Registrar problema, ator, objetivo, escopo e fora de escopo.
- Definir requisitos funcionais e não funcionais: segurança, privacidade, disponibilidade, desempenho, compatibilidade, acessibilidade e manutenção.
- Escrever critérios de aceite objetivos.
- Identificar dependências, riscos, pressupostos e decisões que exigem aprovação humana.
- Para mudanças de alto risco, criar threat model e diagrama de fluxo de dados antes da implementação.

### Arquitetura e design
- Definir limites de confiança, entradas não confiáveis, permissões e fronteiras de processo.
- Preferir contratos explícitos, schemas versionados, validação fail-closed e menor privilégio.
- Documentar ADR para decisões que afetem arquitetura, compatibilidade, segurança, dados ou operação.
- Avaliar licença, manutenção e superfície de ataque de dependências novas.
- Planejar migração, compatibilidade retroativa, rollback e comportamento degradado.

### Implementação e revisão
- Código coeso, tratamento explícito de erros e validação nas fronteiras.
- Não construir comandos shell por concatenação; usar argumentos separados.
- Não incluir credenciais, dados pessoais, conteúdo de workspace ou caminhos sensíveis em logs.
- Não desabilitar TLS, assinatura, integridade ou autorização para fazer testes passarem.
- Toda mudança passa por PR. O PR informa contexto, requisito, riscos, testes, migrações, compatibilidade, rollback e limitações.
- Mudanças em autenticação, autorização, execução de código, criptografia, segredos, IPC, isolamento, serialização, atualizações e distribuição exigem revisão especializada ou segunda revisão independente sempre que possível.

## 4. Controle de versão e configuração

### Git e branches
- Nunca desenvolver diretamente em main.
- Usar branches curtas: feat/, fix/, docs/, test/, security/ ou chore/.
- Abrir PRs pequenos; não misturar refatorações amplas com mudanças funcionais sem necessidade.
- Proteger branches principais, exigir CI aplicável e revisão antes do merge.
- Não fazer force-push em branch compartilhada nem alterar proteção/workflow de release sem autorização.
- Associar commits ao PR/issue e preservar histórico.

### Commits
Preferir Conventional Commits: feat, fix, docs, test, refactor, perf, build, ci e chore. Usar ! e BREAKING CHANGE quando houver quebra incompatível.

### SemVer
- MAJOR: quebra incompatível de API, contrato, configuração ou comportamento público.
- MINOR: funcionalidade compatível.
- PATCH: correção compatível.
- Pré-lançamentos usam identificadores explícitos, por exemplo 0.9.0-beta.1.
- Definir política por artefato (extensão, engine, contratos e serviços) e matriz de compatibilidade.
- Contratos, schemas e ABI podem ter versão própria quando sua evolução for independente.

### Rastreabilidade e release
Cada release aponta para commit/tag imutável, versão, changelog, artefatos, hashes, SBOM, resultados de CI, dependências e known issues. Builds publicados devem ter proveniência documentada. Rollback deve ser possível sem sobrescrever dados incompatíveis.

## 5. Estratégia mínima de qualidade e testes

Aplicar conforme a arquitetura:
- Unitários: lógica isolada, validação, normalização, políticas, classificação e limites.
- Contrato/schema: compatibilidade de JSON, API, IPC, ABI, eventos e migrações.
- Integração: filesystem, processos, banco, APIs e adaptadores reais em ambiente controlado.
- Sistema/E2E: fluxos completos, falhas, cancelamento, retry e recuperação.
- Compatibilidade: SO, arquitetura, versões mínimas, VS Code engine e PowerShell suportados.
- Segurança: testes negativos, abuso, permissões, traversal, injection, replay e vazamento.
- Performance/resiliência: limites de memória/saída, timeout, concorrência, backpressure, carga e recuperação.

Todo bug corrigido deve ganhar teste de regressão quando viável. Distinguir teste com mock, integração local, CI e E2E externo real.

Critérios mínimos:
- Build e typecheck sem erros nos componentes alterados.
- Testes relevantes aprovados; falhas conhecidas justificadas e aceitas explicitamente.
- Nenhum finding crítico/alto novo sem correção ou exceção documentada e aprovada.
- Dependências diretas/transitivas inventariadas e avaliadas.
- Documentação, changelog, schemas e exemplos atualizados.
- Logs e mensagens sem vazamento de segredos ou conteúdo sensível.
- Artefato final inspecionado; CI verde no commit exato da release.

Cobertura percentual é indicador, não prova de qualidade. Não definir limiar universal sem baseline por pacote e análise do código não coberto.

## 6. Segurança do ciclo de desenvolvimento — NIST SSDF

Integrar as quatro famílias:
- PO — Prepare the Organization: papéis, políticas, requisitos, treinamento, critérios de release e fornecedores.
- PS — Protect the Software: repositórios, branches, build, credenciais, dependências, artefatos e integridade.
- PW — Produce Well-Secured Software: design seguro, revisão, testes, análise estática/dinâmica e hardening.
- RV — Respond to Vulnerabilities: reporte, triagem, severidade, correção, advisories e prevenção de recorrência.

Controles mínimos: secret scanning, SCA, SBOM, análise de licenças, SAST/configuração quando aplicável, verificação de assinatura/hash/origem, permissões mínimas de CI, tokens curtos, lockfiles, threat model e processo de divulgação coordenada.

Para WebView/React e serviços HTTP, manter perfil OWASP ASVS 5.0.0 com IDs versionados, por exemplo v5.0.0-1.2.5. Selecionar nível por risco e justificar N/A. Scanners não provam conformidade ASVS.

## 7. Qualidade de processo e evidências

Manter artefatos proporcionais ao risco: requisitos, ADRs, diagramas, matriz de rastreabilidade, registro de riscos, plano/relatório de testes, SBOM, avaliação de dependências/licenças, changelog e release record.

Para não conformidade, registrar ocorrência, impacto, contenção, causa confirmada ou hipótese, correção, ação corretiva, responsável, prazo e verificação de eficácia. Não confundir correção pontual com prevenção de recorrência.

## 8. Quality Gate — estados explícitos

Cada controle retorna:
- PASS: executado e aprovado com evidência.
- FAIL: executado e reprovado.
- BLOCKED: não executável por pré-requisito/ambiente.
- NOT_APPLICABLE: fora do escopo, com justificativa.
- NOT_VERIFIED: evidência insuficiente.

Somente PASS satisfaz controle obrigatório. BLOCKED, NOT_VERIFIED e NOT_APPLICABLE nunca viram sucesso silencioso. Exceções precisam de responsável, justificativa, escopo, prazo e aprovação registrada. Ver também QUALITY_GATE_POLICY.md.

## 9. Observabilidade e Diagnostics

A integração com Diagnostics é opcional e desacoplada. O Universal CI/CD mantém logging próprio e funciona sem o SDK. Ver DIAGNOSTICS_INTEGRATION.md.

## 10. Exceções e manutenção

Revisar este padrão a cada release major ou mudança relevante em normas, arquitetura, ameaças ou oferta. Não alegar 100% seguro, certificado ISO, conforme NIST/OWASP ou sem vulnerabilidades sem avaliação apropriada, escopo e evidência.
