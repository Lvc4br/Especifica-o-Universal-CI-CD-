# Universal CI/CD — Modelo de Negócio e Monetização (v1)

**Status:** proposta estratégica aprovada para orientar planejamento; preços e limites ainda não validados.  
**Data:** 2026-11-29  
**Proprietário do produto:** fundador do Universal CI/CD.

## 1. Direção estratégica

O Universal CI/CD será desenvolvido como um **Engineering Workspace**: uma plataforma que conecta análise de projetos, planejamento, versionamento, qualidade, segurança, IA assistiva e entrega, começando pela experiência individual no VS Code.

Decisões estratégicas:
- **Propriedade:** híbrida, com separação explícita entre componentes comunitários/abertos e módulos comerciais.
- **Mercado inicial:** desenvolvedores individuais.
- **Objetivo financeiro:** receita recorrente sustentável, com potencial de se tornar a principal fonte de renda do fundador.
- **Infraestrutura:** híbrida — local-first, cloud opcional e possibilidade de self-hosted para organizações.

A arquitetura deve permitir evolução para equipes e empresas desde o início, mas o produto não deve assumir os custos e a complexidade operacional desses segmentos antes de validar a adoção individual.

## 2. Princípios comerciais

1. **Valor antes de cobrança:** a edição gratuita deve resolver tarefas reais e recorrentes.
2. **Local-first:** análise, planejamento, Git local e verificações suportadas devem funcionar sem conta ou backend obrigatório.
3. **Cloud opcional:** funcionalidades que geram custo variável devem ser transparentes, limitáveis e desligáveis.
4. **BYOK:** permitir que usuários conectem suas próprias credenciais de provedores de IA, sem obrigá-los a comprar créditos do Universal CI/CD.
5. **Sem monetização de dados:** não vender código, telemetria identificável, conteúdo de workspace ou segredos dos usuários.
6. **Consentimento explícito:** não enviar código, logs, manifestos privados ou artefatos para serviços externos sem autorização contextual.
7. **Sem paywall artificial:** não bloquear visualização básica de resultados, detecção de tecnologias ou acesso ao Git local para forçar upgrade.
8. **Extensibilidade:** adaptadores e integrações devem ter contratos documentados; a política de publicação e revisão será definida separadamente.
9. **Custos previsíveis:** cotas, limites e consumo de IA/execução remota devem ser visíveis antes e depois do uso.
10. **Sem promessas absolutas:** avaliações e relatórios demonstram evidências e limites; não garantem ausência de falhas ou vulnerabilidades.

## 3. Segmentos e sequência de entrada

### Fase A — Desenvolvedor individual
Público inicial: pessoas que trabalham em projetos próprios, acadêmicos, open source ou profissionais e precisam entender, validar e evoluir projetos sem montar uma cadeia de ferramentas manualmente.

Objetivo: validar ativação, retenção, confiança, utilidade e disposição a pagar.

### Fase B — Profissionais avançados e pequenos times
Adicionar colaboração, políticas compartilhadas, histórico sincronizado, revisão e visibilidade entre projetos. A cobrança por assento só deve ocorrer quando houver valor colaborativo real.

### Fase C — Organizações
Atender necessidades de governança, auditoria, identidade corporativa, políticas, implantação controlada e suporte. Self-hosted e contratos enterprise entram após maturidade operacional e demanda comprovada.

## 4. Arquitetura de ofertas proposta

Os nomes e limites abaixo são uma hipótese de produto, não uma tabela comercial definitiva.

### Community — R$ 0
Objetivo: adoção, confiança e distribuição.

Inclui, como linha de base:
- Extensão VS Code e experiência local.
- Detecção de tecnologias e estrutura do workspace.
- Planejamento local e revisão das ações propostas.
- Integração Git local e visualização de estado/histórico suportados.
- Execução local de ferramentas instaladas, sempre sujeita a consentimento.
- Resultados, relatórios locais e exportação básica.
- Project Passport local e histórico essencial.
- Adaptadores comunitários compatíveis.
- Uso de provedores de IA externos via BYOK, quando habilitado.

Não inclui execução cloud subsidiada ilimitada, armazenamento cloud ilimitado ou suporte empresarial.

### Professional — preço a validar
Público: desenvolvedores individuais que usam o produto de forma recorrente.

Possíveis diferenciais:
- Gestão avançada de múltiplos projetos e perfis de validação.
- Histórico e comparação avançada de avaliações.
- Relatórios avançados e exportáveis.
- Automação e políticas pessoais reutilizáveis.
- Sincronização/cloud opcional com cotas transparentes.
- Recursos de IA hospedados, caso oferecidos, com limites e cobrança claros.
- Suporte prioritário em relação à Community.

Hipótese inicial de pesquisa de preço: **R$ 29–49/mês**. Não anunciar como preço oficial antes de entrevistas, testes de disposição a pagar e cálculo de custos.

### Team — preço a validar por usuário/mês
Público: equipes pequenas que precisam trabalhar com contexto e regras compartilhados.

Possíveis diferenciais:
- Workspaces e projetos compartilhados.
- Papéis, permissões e aprovações.
- Políticas de qualidade e segurança compartilhadas.
- Histórico de decisões e auditoria de atividades relevantes.
- Painéis de equipe e gestão de custos de IA/cloud.
- Integrações colaborativas e suporte para onboarding.

Hipótese inicial de pesquisa de preço: **R$ 79–129/usuário/mês**. Validar disposição a pagar e custo de atendimento antes de publicar.

### Enterprise — contrato
Público: organizações com requisitos de governança, segurança, implantação e suporte.

Possíveis diferenciais, conforme demanda e capacidade:
- Self-hosted ou implantação privada suportada.
- SSO/SCIM e gestão corporativa de identidade.
- Políticas organizacionais, auditoria e retenção configurável.
- Integrações e adaptadores privados.
- Controles de dados e políticas de IA.
- SLA, suporte e onboarding contratados.
- Relatórios de avaliação e evidências com escopo e metodologia documentados.

Não prometer certificação regulatória ou conformidade legal sem avaliação especializada e evidências adequadas.

## 5. Fontes de receita

1. **Assinaturas Professional:** principal hipótese inicial de receita recorrente.
2. **Assinaturas Team:** receita por assento quando recursos colaborativos estiverem maduros.
3. **Contratos Enterprise:** suporte, governança, self-hosted e serviços contratados.
4. **Universal Cloud:** sincronização, armazenamento e execução remota com cotas e preços transparentes.
5. **AI Credits:** somente para inferência hospedada pelo produto; BYOK deve continuar disponível quando tecnicamente viável.
6. **Marketplace:** futuramente, comissão opcional ou planos para publicação profissional de adaptadores/templates, com regras claras.
7. **Serviços profissionais:** implantação, integração e avaliações técnicas com escopo explícito, sem confundir serviço consultivo com certificação independente.

Não depender de uma única fonte de receita e não subsidiar indefinidamente workloads de alto custo.

## 6. Regras de custo e sustentabilidade

Antes de lançar qualquer serviço cloud pago, medir:
- Custo por usuário ativo e por workspace.
- Custo por execução/minuto e por tipo de runner.
- Armazenamento, tráfego e retenção de artefatos.
- Custo por chamada/modelo de IA e tokens.
- Observabilidade, pagamentos, impostos, suporte e reembolsos.
- Margem bruta por plano e risco de abuso.

Controles mínimos:
- Quotas por plano e limites configuráveis.
- Orçamento e alertas de consumo.
- Idempotência, rate limiting e proteção contra abuso.
- Expiração e política de retenção de artefatos.
- Cancelamento e exportação de dados.
- Nenhuma execução remota de código não confiável fora de ambiente isolado e controles apropriados.

A edição local não deve depender da disponibilidade da cloud para abrir o workspace, detectar o projeto ou consultar relatórios locais.

## 7. Hipóteses financeiras — cenários ilustrativos

Os cenários abaixo demonstram aritmética de receita bruta recorrente, não previsão, promessa ou meta garantida:

| Cenário | Composição hipotética | Receita bruta mensal |
|---|---|---:|
| Validação | 50 Professional × R$ 39 | R$ 1.950 |
| Tração inicial | 200 Professional × R$ 39 + 30 Team × R$ 99 | R$ 10.770 |
| Expansão | 800 Professional × R$ 39 + 100 Team × R$ 99 + 5 contratos × R$ 2.000 | R$ 60.100 |

Esses valores não representam lucro, renda do fundador ou caixa disponível. Devem ser descontados impostos, taxas, infraestrutura, APIs, pagamentos, suporte, marketing, prestadores, contabilidade e demais despesas. O preço e a composição real podem ser diferentes.

## 8. Indicadores para decidir se avançar

### Produto
- Ativação: usuário instala e conclui a primeira análise útil.
- Time-to-value: tempo até o primeiro resultado compreensível.
- Retenção por coorte (semanal/mensal).
- Projetos ativos por usuário.
- Frequência de uso das capacidades centrais.
- Taxa de falha, cancelamento e feedback negativo.

### Negócio
- Conversão Community → Professional.
- MRR, ARR e churn, quando houver assinaturas.
- Receita média por usuário pagante.
- Margem bruta por plano.
- Custo de aquisição e tempo de retorno, quando houver aquisição paga.
- Volume e custo de suporte por usuário.

### Confiança
- Incidentes de privacidade/segurança.
- Ações externas realizadas sem consentimento (meta: zero).
- Clareza de limites e evidências dos relatórios.
- Exportação e exclusão de dados funcionando conforme política.

Não otimizar conversão sacrificando confiança, privacidade ou utilidade da edição gratuita.

## 9. Roadmap comercial por portões de validação

**Portão 1 — Produto local confiável**
- Primeira experiência intuitiva e zero-configuration.
- Análise e planejamento read-only.
- Execução aprovada e resultados claros.
- Documentação de limitações e segurança.
- Testes multiplataforma e acessibilidade.

**Portão 2 — Validação com usuários**
- Beta individual gratuita.
- Entrevistas e feedback estruturado.
- Medir ativação, retenção e funcionalidades mais usadas.
- Não lançar assinatura antes de identificar valor pago recorrente.

**Portão 3 — Primeiro produto pago**
- Definir limites Community/Professional.
- Implementar cobrança, gestão de assinatura, cancelamento e exportação.
- Oferecer recursos pagos com custos previsíveis.
- Testar preço com usuários reais.

**Portão 4 — Colaboração e cloud**
- Lançar colaboração somente após validar demanda e segurança.
- Medir custo real por workload.
- Criar Team com permissões, auditoria e controles de consumo.

**Portão 5 — Enterprise**
- Self-hosted suportado, identidade corporativa, governança, suporte e contratos.
- Só anunciar capacidades após testes operacionais e documentação.

## 10. Decisões ainda abertas

Este documento não fecha:
- A matriz jurídica de licenças por componente.
- Quais módulos existentes ou futuros serão abertos ou proprietários.
- A política de contribuição e direitos autorais de terceiros.
- Os preços finais, limites e benefícios de cada plano.
- O provedor de cobrança, cloud, runners e armazenamento.
- A forma jurídica, tributária e de remuneração do fundador.

Essas decisões exigem documentos próprios e, quando aplicável, validação jurídica/contábil.

## 11. Regra de governança

Nenhum recurso será classificado como pago apenas por existir custo de desenvolvimento. A decisão deve considerar valor percebido, custo marginal, alternativas locais e impacto na confiança. Mudanças de plano, preços ou coleta de dados devem ser documentadas e comunicadas antes de entrarem em vigor.
