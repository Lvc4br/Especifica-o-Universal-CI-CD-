# Universal CI/CD — Roadmap de Negócio e Sustentabilidade (v1)

**Status:** roadmap estratégico proposto; datas de lançamento não comprometidas.  
**Data:** 2026-11-29

## 1. Objetivo

Evoluir o Universal CI/CD de um produto local-first para um negócio sustentável, sem antecipar custos cloud, suporte empresarial ou compromissos de disponibilidade antes de existir demanda validada.

O roadmap usa portões de saída: uma fase só avança quando os critérios de qualidade, segurança, adoção e custo forem atendidos.

## 2. Fase 0 — Fundação confiável

**Objetivo:** tornar a experiência individual compreensível e confiável.

Entregas:
- Extensão VS Code com onboarding e navegação consistentes.
- Detecção e planejamento locais read-only.
- Aprovação explícita para execução e alterações.
- Git local e resultados apresentados em linguagem clara.
- Tratamento de workspace vazio, inválido, grande, misto e sem toolchain.
- Windows, Linux e macOS com testes e limitações documentados.
- Documentação de privacidade, segurança e capacidades reais.
- Telemetria desligada por padrão ou claramente opt-in, conforme decisão de produto.

Critérios de saída:
- Fluxo de primeira análise testado por pessoas que não desenvolveram a extensão.
- Nenhuma execução ou alteração silenciosa na primeira análise.
- Falhas e limitações explicadas sem bloquear o uso local.
- CI confiável e validação manual registrada.
- Não depender de serviço cloud para funcionalidades locais.

## 3. Fase 1 — Beta individual e descoberta de mercado

**Objetivo:** descobrir quem usa o produto, com que frequência e por qual valor.

Entregas:
- Beta individual sem cobrança obrigatória.
- Canal de feedback e registro de problemas.
- Pesquisa de onboarding, retenção e funcionalidades mais usadas.
- Documentação de instalação, atualização e remoção.
- Política de suporte comunitário e segurança.
- Entrevistas com desenvolvedores de diferentes stacks.

Métricas:
- Taxa de ativação da primeira análise.
- Tempo até o primeiro resultado útil.
- Retenção semanal/mensal por coorte.
- Projetos ativos por usuário.
- Frequência de uso das capacidades centrais.
- Falhas, cancelamentos e motivos de abandono.

Critérios de saída:
- Problema e público inicial claramente identificados.
- Uso recorrente demonstrado por coortes, não apenas downloads.
- Principais fricções de UX priorizadas.
- Pelo menos um recurso pago potencial validado por entrevistas ou teste de preço.
- Custos de suporte e manutenção conhecidos.

Não lançar assinatura apenas porque a extensão alcançou determinado número de downloads.

## 4. Fase 2 — Primeiro produto pago

**Objetivo:** testar receita recorrente sem comprometer a edição gratuita.

Entregas possíveis:
- Professional com benefícios validados.
- Página de preços e comparação transparente.
- Pagamento, gestão de assinatura, cancelamento e reembolso.
- Entitlements versionados e centralizados.
- Exportação dos dados e comportamento após cancelamento.
- BYOK e créditos hospedados claramente separados, se houver IA hospedada.

Critérios de saída:
- Usuários pagam por valor recorrente comprovado.
- Custo de infraestrutura e suporte por usuário conhecido.
- Margem bruta e cenários de churn calculados.
- Cobrança, cancelamento, downgrade e reembolso testados.
- Não há perda de dados locais por expiração de assinatura.

## 5. Fase 3 — Cloud e colaboração

**Objetivo:** adicionar recursos que realmente exigem serviços compartilhados.

Entregas possíveis:
- Sincronização opcional.
- Workspaces e projetos compartilhados.
- Permissões, papéis e aprovações.
- Histórico compartilhado e auditoria.
- Execução remota em runners isolados.
- Armazenamento de artefatos com retenção e quotas.
- Gestão de custos e alertas.

Critérios de saída:
- Modelo de ameaça documentado e revisado.
- Isolamento de tenants e permissões testados.
- Runner isolado com limites, cancelamento, logs e controle de segredos.
- Custo por workload e abuso monitorados.
- Backup, recuperação, exclusão e exportação testados.
- Disponibilidade e suporte compatíveis com o que for prometido.

## 6. Fase 4 — Equipes e Enterprise

**Objetivo:** atender organizações com exigências contratuais e operacionais.

Entregas possíveis:
- SSO/SCIM.
- Políticas organizacionais.
- Auditoria e retenção configurável.
- Self-hosted e runners privados.
- Integrações corporativas.
- Suporte, onboarding e SLA contratados.
- Avaliações técnicas com metodologia, escopo e evidências.

Critérios de saída:
- Clientes e demanda comprovados.
- Segurança, identidade e governança revisadas.
- Processo de atualização e rollback suportado.
- Runbooks de incidente e continuidade.
- Contratos, privacidade e termos revisados.
- Capacidade real de entregar o suporte prometido.

## 7. Governança técnica e comercial

- Produto local-first é a prioridade até validar adoção.
- Nenhuma feature cloud deve ser construída sem hipótese de usuário, custo e manutenção.
- Não adicionar login obrigatório para funcionalidades locais.
- Não usar código de workspace em IA externa sem consentimento.
- Não anunciar certificação como garantia de segurança.
- Não lançar cobrança sem política de cancelamento e exportação.
- Não criar preço definitivo sem teste de disposição a pagar.
- Não mudar licença sem decisão formal e revisão apropriada.
- Não confundir downloads, estrelas ou instalações com usuários ativos pagantes.

## 8. Plano de execução próximo

Ordem recomendada:
1. Consolidar e revisar as decisões estratégicas e de licenciamento.
2. Finalizar a experiência local zero-configuration.
3. Validar onboarding e fluxo principal com usuários.
4. Criar instrumentação de métricas com privacidade e consentimento.
5. Priorizar correções pela frequência e severidade.
6. Entrevistar usuários sobre recursos pagos.
7. Só então definir limites e preços do Professional.
8. Planejar Team/cloud após evidência de demanda.

## 9. Revisão do roadmap

Revisar este documento quando houver:
- Mudança relevante no público ou posicionamento.
- Evidência de demanda por cloud, colaboração ou self-hosted.
- Dados reais de custo e retenção.
- Mudança no licenciamento ou distribuição.
- Incidente relevante de segurança/privacidade.
- Capacidade de equipe diferente da premissa atual.

O roadmap não é calendário de promessas. É uma sequência de decisões condicionadas a evidências.
