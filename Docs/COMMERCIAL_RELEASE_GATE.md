# Gate obrigatório de prontidão comercial

**Status atual: BLOQUEADO — avaliação inicial em 2026-12-17.** Este documento define critérios para uma versão comercial. Não representa certificação, parecer jurídico, auditoria externa nem afirma que os critérios já foram satisfeitos.

## Regra permanente

Nenhuma versão pode ser anunciada, marcada ou distribuída como **commercial-ready**, produção estável, serviço gerenciado ou SaaS antes de todos os gates aplicáveis serem fechados com evidências atuais, revisões humanas identificadas e aprovação do mantenedor. Um checklist preenchido sem evidência não é aprovação.

A decisão de lançamento deve estar registrada em uma issue/PR/release checklist com versão, escopo (self-hosted, desktop/local, hosted/SaaS), commit/tag, responsáveis, datas, links de evidência, riscos aceitos e decisão final. Um escopo de distribuição não pode herdar aprovação de outro.

## Gates e critérios

### G0 — Titularidade, licenças e direitos
- [ ] Inventário de código próprio, contributors, commits e acordos de contribuição; confirmar direito de licenciar comercialmente cada componente.
- [ ] Revisar contratos de emprego, estágio, consultoria, cessão de IP e contribuições realizadas no contexto de terceiros; excluir trabalho que não esteja autorizado.
- [ ] Gerar SBOM (formatos SPDX ou CycloneDX) para cada artefato distribuído e inventariar dependências diretas/transitivas, extensões, imagens de runner e toolchains.
- [ ] Analisar licenças, avisos, NOTICE/attribution, obrigações de distribuição de fonte, copyleft, patentes e marcas; aprovar exceções.
- [ ] Confirmar a licença do produto e dos componentes distribuídos, incluindo conteúdos, modelos e imagens. Não inferir titularidade pelo fato de o código estar no GitHub.
- [ ] Revisão por profissional qualificado quando houver ambiguidade ou material de terceiros.

### G1 — Segurança do produto e execução não confiável
- [ ] Threat model atualizado para control plane, GitHub App, webhooks, tokens, outbox, banco, worker, artifacts, tenants e fornecedores.
- [ ] Runner não confiável isolado em ambiente efêmero comprovado por testes adversariais; deny-by-default de rede, filesystem e credenciais; não confiar em controles apenas declarativos.
- [ ] Checkout exato do SHA aprovado; prevenir troca de head/TOCTOU; proteger forks e submodules/symlinks.
- [ ] Limites enforceados de CPU, memória, tempo, processos, armazenamento, output, concorrência, fila e custo; cancellation e limpeza de recursos órfãos testadas.
- [ ] Segredos de control plane nunca acessíveis ao código do PR; tokens curtos, escopados, rotação/revogação e logs redigidos.
- [ ] Testes de abuso, SSRF/egress, escape de sandbox, cross-installation/tenant, replay, privilege escalation e injection; revisão independente/penetration test proporcional antes do SaaS/execução remota pública.
- [ ] Permissões GitHub App mínimas e justificadas; revisar permissões de escrita antes da ativação, com aprovação expressa.

### G2 — Privacidade e LGPD
- [ ] Mapa de dados e finalidades, categorias de titulares, papéis (controlador/operador conforme contexto), subprocessadores e transferências internacionais, validados por responsáveis.
- [ ] Minimização, base legal e transparência definidas por responsável e assessoria; aviso de privacidade e contratos pertinentes.
- [ ] Política de retenção e descarte para banco, logs, reports, artifacts, backups e telemetria; fluxo de solicitações de titulares e resposta a incidentes definido conforme aplicabilidade.
- [ ] Testes de redaction e controle de acesso; sem tokens/segredos/dados pessoais excessivos em logs ou artefatos.
- [ ] DPA/contrato de tratamento e avaliação de fornecedores, se aplicável.
- [ ] Revisão do Encarregado/DPO e assessoria jurídica. Não declarar “LGPD compliant” somente por checklist.

### G3 — Qualidade, confiabilidade e compatibilidade
- [ ] Campanha completa e reproduzível de testes unitários, integração, E2E e adversariais na versão exata.
- [ ] CI requerida está verde; typecheck, lint, builds e testes em matriz de OS/versões suportadas com evidências arquivadas.
- [ ] Instalação limpa, upgrade, downgrade/rollback, migration, uninstall e recovery verificados nos modelos de distribuição anunciados.
- [ ] Compatibilidade de ecossistemas anunciada apenas para fixtures reais aprovadas; limitações conhecidas publicadas.
- [ ] Sem defeitos críticos/altos abertos; exceções documentadas, mitigadas e aceitas pelo responsável.
- [ ] Testes de performance, capacidade, concorrência, timeouts, backpressure e failover apropriados ao escopo.

### G4 — Operação e SaaS (quando aplicável)
- [ ] Infraestrutura provisionada e observável; ambientes separados; configuração segura; gestão de secrets por secret manager.
- [ ] Backups criptografados e restore drill demonstrado; RPO/RTO definidos sem promessas não comprovadas.
- [ ] SLO/SLA, disponibilidade, suporte, manutenção, limites, pricing, faturamento, cancelamento e política de mudanças definidos.
- [ ] Runbooks para incidentes, vulnerabilidades, indisponibilidade, perda de dados, rotação de credenciais e recuperação.
- [ ] Monitoramento sem coleta excessiva, alertas, rate limits, quotas e prevenção de abuso/custos.
- [ ] Fornecedores/subprocessadores, termos, localização dos dados e responsabilidade operacional revisados.

### G5 — Contratos e comunicação comercial
- [ ] Termos de serviço/licença, EULA (se pertinente), política de privacidade, política de suporte e política de segurança divulgadas.
- [ ] Limites e responsabilidades, garantia/disclaimer, propriedade intelectual, uso aceitável, suspensão, cancelamento e tratamento de dados revisados juridicamente.
- [ ] Claims de marketing, benchmarks, compatibilidade, segurança, sandbox, disponibilidade e conformidade são verdadeiros, atuais e vinculados a evidências.
- [ ] Não prometer “sem risco”, “100% seguro”, “certificado” ou conformidade legal sem prova adequada.
- [ ] Canal de suporte e divulgação responsável de vulnerabilidades operacional.

### G6 — Release control
- [ ] Release notes, versão, artefatos hashados, assinatura/proveniência (quando implementada), SBOM e avisos de licença anexados.
- [ ] Proveniência do build e workflow de publicação protegidos; credenciais de release separadas; artefato reproduzível/verificado quando possível.
- [ ] Aprovação de mantenedor e revisores responsáveis registrada; critérios de rollback e comunicação prontos.
- [ ] Gate apropriado ao escopo marcado PASS somente com evidências; não aplicável (N/A) exige justificativa e aprovação.

## Resultado
- **BLOCKED:** qualquer gate crítico sem evidência ou aprovação.
- **CONDITIONAL:** apenas distribuição limitada e não produtiva, com escopo, riscos e destinatários explicitados; não deve ser apresentada como comercial estável.
- **PASS:** todos os gates aplicáveis fechados, evidências verificadas e aprovação humana registrada.

## Limites e responsabilidades
Este checklist é controle de engenharia/governança, não aconselhamento jurídico. Requisitos legais dependem de modelo de negócio, jurisdição, dados, contratos, fornecedores e operações reais. Consultar assessoria jurídica e Encarregado/DPO antes da venda/serviço. Nenhum documento elimina a possibilidade de incidentes ou disputas.
