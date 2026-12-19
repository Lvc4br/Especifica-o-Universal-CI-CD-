# Baseline obrigatório de engenharia de privacidade — Universal CI/CD

**Status:** regra de engenharia do repositório, aplicável a colaboradores e agentes. Esta orientação foi adaptada a partir dos princípios de governança modular, privacy engineering, evidências versionadas, checkpoints e limites transparentes do projeto [goul4rt/lgpd-skills](https://github.com/goul4rt/lgpd-skills) (licença upstream MIT). Este documento é original e não reproduz as skills upstream.

## 1. Princípios aplicáveis à construção do produto

1. **Privacy-by-design e default:** considerar privacidade no design inicial; defaults minimizam coleta, exposição e retenção.
2. **Finalidade e minimização:** cada campo, evento, log e artefato deve ter finalidade explícita; coletar apenas o necessário.
3. **Least privilege e separação de tenants/instalações:** autorizar operações no servidor, em escopo preciso; não confiar em validações apenas na UI.
4. **Segurança e redaction:** segredos, tokens, credenciais e dados pessoais não devem aparecer em logs, outputs, fixtures ou relatórios. Mascaramento deve ser testado e sua limitação declarada.
5. **Rastreabilidade com proteção:** registrar eventos de segurança e decisões importantes de forma verificável, sem persistir payloads sensíveis desnecessários.
6. **Retenção e descarte:** definir janela de retenção para logs, artefatos, dados de execução e registros; documentar exclusão e efeitos em backups quando houver.
7. **Governança modular e evidências:** manter registro versionado de status, riscos, gaps, controles e validações; evitar documentos monolíticos ou alegações sem evidência.
8. **Human checkpoints:** exigir revisão humana antes de decisões jurídicas, ativação de permissões amplas, divulgação externa, operações destrutivas ou alterações de produção.
9. **Transparência sobre limites:** distinguir controle implementado, teste executado, hipótese, pendência e validação externa. O código do repositório não prova por si só a situação operacional.

## 2. Gatilhos para revisão

Executar revisão de privacidade e threat-model proporcional quando uma mudança envolver dados de usuário/identidade, installation/repository selection, GitHub App, webhooks, eventos, tokens, grants, autenticação/autorização, logs, telemetria, relatórios, artefatos, exportação, PostgreSQL, retenção, backups, exclusão, IA/prompt context enviado a terceiros, runner/sandbox/rede/credenciais ou execução de código não confiável.

Para alteração puramente interna sem esses vetores, registrar “privacy review not triggered” no PR/relato, com justificativa concisa.

## 3. Checklist mínimo para PRs aplicáveis

- [ ] Identifique categorias de dados, finalidade e pontos de coleta/fluxo.
- [ ] Demonstrou minimização e exclusão de dados não necessários.
- [ ] Definiu acesso, escopo, retenção e descarte; verificou least privilege.
- [ ] Outputs, logs, fixtures e artefatos são redigidos; adicionou testes negativos de vazamento quando pertinente.
- [ ] Considerou inputs não confiáveis, abuso, cross-tenant access e threat model conforme vetor.
- [ ] Documentou controles, riscos residuais, gaps e evidência de testes.
- [ ] Separou conclusões técnicas de obrigações/decisões jurídicas ou organizacionais.
- [ ] Não afirmou conformidade legal/certificação sem revisão qualificada.

## 4. Artefatos vivos e checkpoints

Quando um componente tiver fluxo relevante de dados pessoais ou risco de segurança, manter ou atualizar artefatos adequados: Docs/SECURITY_RISK_REGISTER.md, documentação de arquitetura/data-flow, política de retenção/redaction e testes com evidência associada. Não criar artefatos vazios só para cumprir checklist. Se informação depender de ambiente real, fornecedor, contrato ou processo organizacional que o agente não acessa, registrar como “não verificado” e pedir revisão do responsável. Pausar antes de decisões de legal basis, comunicação a reguladores, políticas públicas ou ativação operacional que exija autoridade humana.

## 5. Escopo de conformidade e disclaimer

Este baseline é um conjunto de controles de engenharia inspirado no toolkit citado, não uma implementação integral das 19 Agent Skills, auditoria jurídica, certificação ou garantia de conformidade LGPD/ECA Digital. A aplicação da lei depende de fatos de negócio, processos, contratos e infraestrutura fora do Git. Interpretações legais e decisões de organização devem ser avaliadas por Encarregado/DPO e assessoria jurídica qualificada.

## 6. Manutenção da referência

- Fonte upstream: [goul4rt/lgpd-skills](https://github.com/goul4rt/lgpd-skills).
- Rever este baseline quando houver mudança relevante upstream, na legislação aplicável ou nos fluxos de dados do produto.
- Não copiar automaticamente todas as skills, regras normativas, templates ou dependências upstream. Avaliar relevância, compatibilidade, licenciamento e qualidade antes de adaptar.
- Registrar data/escopo de cada revisão neste arquivo ou no CHANGELOG.
