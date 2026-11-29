# Universal CI/CD — Matriz de Edições e Fronteiras Comerciais (v1)

**Status:** proposta funcional; nenhuma cobrança ou restrição foi implementada por este documento.  
**Data:** 2026-11-29

## 1. Objetivo

Definir uma fronteira comercial compreensível entre Community, Professional, Team e Enterprise sem fragmentar o produto, degradar a experiência gratuita ou criar dependências artificiais de cloud.

A matriz é uma hipótese de produto. A disponibilidade de cada recurso depende de maturidade, custo, segurança e validação com usuários.

## 2. Princípios de entitlement

- A edição Community deve ser útil sem cadastro.
- Recursos locais básicos não devem depender de autenticação ou conexão com a internet.
- Um entitlement determina acesso a um recurso comercial; não deve alterar silenciosamente o comportamento de segurança.
- Recursos cloud devem verificar cotas no serviço, não confiar somente em controles de interface.
- Perda de assinatura não pode apagar dados locais ou bloquear exportação dos dados do usuário.
- BYOK deve ser separado de créditos de IA hospedada.
- O sistema deve explicar por que um recurso não está disponível e oferecer alternativa local quando existir.
- Nenhuma ação que altere arquivos, execute código, publique ou faça deploy deve ser autorizada apenas por um plano pago.

## 3. Matriz proposta

| Capacidade | Community | Professional | Team | Enterprise |
|---|---|---|---|---|
| Detecção local de projeto | Incluída | Incluída | Incluída | Incluída |
| Planejamento local read-only | Incluído | Incluído | Incluído | Incluído |
| Git local | Incluído | Incluído | Incluído | Incluído |
| Execução local com aprovação | Incluída | Incluída | Incluída | Incluída |
| Relatórios locais/exportação básica | Incluídos | Incluídos | Incluídos | Incluídos |
| Project Passport local | Básico | Avançado | Compartilhado | Governado |
| Perfis e automações pessoais | Básicos | Avançados | Compartilhados | Organizacionais |
| Histórico e comparação avançada | Limitado/local | Avançado | Compartilhado | Retenção configurável |
| Sincronização cloud | Não incluída ou cota experimental | Cota paga | Cota compartilhada | Configurável |
| IA via BYOK | Disponível quando suportada | Disponível | Política de equipe | Política corporativa |
| IA hospedada / créditos | Cota de avaliação opcional | Cota paga | Cota por equipe | Contrato/cota |
| Execução remota | Não incluída | Cota paga opcional | Cota compartilhada | Runner privado/gerenciado |
| Colaboração em tempo real | — | — ou individual | Incluída | Incluída |
| Papéis e aprovações de equipe | — | — | Incluídos | Avançados |
| Auditoria organizacional | — | — | Básica | Avançada |
| SSO/SCIM | — | — | — | Conforme contrato |
| Self-hosted | — | — | Opcional futuro | Conforme contrato |
| SLA e suporte dedicado | Comunidade | Prioritário limitado | Suporte de equipe | Contratado |

**Observação:** células com "—" significam que o recurso não é parte da oferta planejada naquele nível, não uma limitação já implementada. Os limites numéricos (projetos, armazenamento, execuções, retenção, créditos e assentos) permanecem em aberto.

## 4. O que não deve ser pago

Não cobrar separadamente por:
- Instalar e abrir a extensão.
- Detectar linguagens e frameworks suportados.
- Visualizar o estado básico do workspace.
- Gerar um plano local de análise read-only.
- Consultar Git local e diff básico.
- Ver resultados produzidos localmente.
- Exportar dados e relatórios do usuário.
- Revisar e aprovar ações antes da execução.

Essas capacidades formam a experiência fundamental e o principal mecanismo de aquisição.

## 5. O que pode justificar pagamento

Cobrar quando existir valor adicional recorrente e custo/benefício demonstrável:
- Sincronização e colaboração hospedadas.
- Execução remota, runners e armazenamento de artefatos.
- Governança, auditoria, políticas e administração de equipes.
- Relatórios avançados e histórico compartilhado.
- Suporte, onboarding e integrações corporativas.
- Modelos de IA hospedados e gerenciados, com transparência de custo.

Não cobrar por "IA" de forma genérica. Diferenciar BYOK (custo do provedor escolhido pelo usuário) de inferência hospedada (custo do serviço).

## 6. Modelo técnico de entitlement

A implementação futura deve manter:
- Catálogo versionado de capacidades.
- Identificadores estáveis de recursos (por exemplo, `cloud.sync`, `remote.execution`, `team.audit`).
- Política de plano separada do código de domínio.
- Verificação local para UX e verificação server-side para recursos hospedados.
- Cache de entitlement com validade limitada e comportamento offline definido.
- Tolerância a falha: recursos locais continuam disponíveis se o serviço de licenças/cloud estiver indisponível.
- Auditoria de alterações de plano e permissões administrativas.
- Testes para downgrade, expiração, cancelamento, modo offline e migração de plano.

Não espalhar verificações como `if (plan === "pro")` em toda a aplicação. Usar políticas/capabilities centralizadas e contratos tipados.

## 7. Segurança e cobrança

- Não aceitar preço, limite ou papel informado pelo cliente como fonte de verdade.
- Nunca armazenar dados completos de cartão; usar provedor de pagamentos adequado.
- Webhooks de pagamento devem ser autenticados, idempotentes e auditáveis.
- Aplicar limites também no backend/runner.
- Não iniciar execução remota se assinatura/cota estiver incerta.
- Informar consumo antes de operações potencialmente caras.
- Permitir cancelamento e acesso aos dados exportáveis após cancelamento.
- Tratar reembolso, falha de pagamento, chargeback e período de tolerância em política explícita.

## 8. Critérios para habilitar cada edição

### Professional
- Evidência de uso recorrente individual.
- Recursos avançados com valor percebido em entrevistas/testes.
- Custo operacional calculado e margem sustentável.
- Fluxo de pagamento, cancelamento e exportação testado.

### Team
- Colaboração funcional, autorização e isolamento entre organizações.
- Papéis e permissões testados.
- Auditoria suficiente para operações sensíveis.
- Gestão de cotas e consumo compartilhado.

### Enterprise
- Modelo de ameaça e revisão de segurança.
- SSO/SCIM e gestão de identidade testados.
- Política de retenção, backup, restauração e exportação.
- Self-hosted com procedimento suportado de atualização.
- Suporte e SLA operacionalmente viáveis.
- Revisão jurídica/contratual e documentação de implantação.

## 9. Questões em aberto

- Limites exatos de cada plano.
- Quais capacidades avançadas terão valor pago comprovado.
- Se Professional terá sincronização cloud ou somente recursos locais avançados no lançamento.
- Estratégia de preços regional e internacional.
- Provedor de pagamentos e impostos.
- Política de trial, descontos, estudante e open source maintainers.
- Modelo de runner cloud e custo unitário.
- Política de disponibilidade offline e grace period.

## 10. Regra final

A matriz deve evoluir com evidências de uso, custo e feedback. Nenhum recurso será anunciado como disponível ou cobrado antes de estar implementado, testado e descrito de forma verificável.
