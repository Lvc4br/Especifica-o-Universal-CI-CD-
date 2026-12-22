# Contribuindo

## Diretrizes

- Leia Docs/ARCHITECTURE.md e Docs/SECURITY.md antes de alterar o núcleo.
- Mantenha módulos independentes e adaptadores pequenos.
- Não marque funcionalidades como concluídas sem testes reproduzíveis.
- Não introduza dependências obrigatórias sem justificar o impacto.
- Preserve compatibilidade com PowerShell 7.2+.
- Documente limitações, pré-requisitos e códigos de saída.
- Siga Docs/ENGINEERING_STANDARDS.md e Docs/QUALITY_GATE_POLICY.md.

## Fluxo recomendado

1. Abra issue descrevendo problema ou proposta.
2. Faça alterações pequenas e focadas em branch própria.
3. Adicione testes para comportamentos novos e corrigidos.
4. Execute a suíte de testes localmente e registre o resultado.
5. Atualize README, documentação e CHANGELOG quando aplicável.
6. Abra PR com resumo, testes, riscos, limitações e evidências.

## Padrão de commits

Preferir Conventional Commits: feat, fix, docs, test, refactor, perf, build, ci e chore. Use BREAKING CHANGE para incompatibilidade.

## Regra obrigatória de branches

Não faça alterações diretamente em main. Toda contribuição deve ocorrer em branch própria e ser integrada somente por PR revisado e aprovado. Isso vale para colaboradores e agentes automatizados. Consulte AGENTS.md e .github/PULL_REQUEST_TEMPLATE.md.

## Privacidade e LGPD

Toda contribuição segue AGENTS.md e Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md, inspirado em https://github.com/goul4rt/lgpd-skills. Mudanças envolvendo dados pessoais, logs, telemetria, webhooks, autenticação, relatórios ou artefatos devem explicitar dados/finalidade, minimização/redaction, acesso/retenção, riscos/controles e testes. Não declarar conformidade jurídica sem revisão qualificada.

## Padrão de qualidade e segurança

O SDLC, controle Git, Conventional Commits, SemVer, testes, SBOM, NIST SSDF e OWASP ASVS aplicável são definidos em Docs/ENGINEERING_STANDARDS.md. Os estados do Quality Gate estão em Docs/QUALITY_GATE_POLICY.md. Falta de ferramenta ou evidência não pode virar PASS.

## Diagnostics

Qualquer integração com https://github.com/Lvc4br/Diagnostics deve seguir Docs/DIAGNOSTICS_INTEGRATION.md. O SDK é opcional, opt-in e experimental no estado observado. Não distribuir seus binários sem licença e autorização confirmadas.

## Prontidão comercial

Para distribuição/venda, consulte Docs/COMMERCIAL_RELEASE_GATE.md e Docs/SOFTWARE_LICENSE_AND_IP_AUDIT.md. O escopo central é extensão + VSIX; SaaS, worker e runner remoto são gates condicionais. Não declarar certificação ou prontidão sem evidência.
