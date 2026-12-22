# Regras obrigatórias para alterações no repositório

Estas instruções se aplicam a todas as pessoas colaboradoras e a qualquer agente de IA que trabalhe neste repositório, incluindo o mantenedor e o colaborador convidado **Arthur (@Chiizo-quent)**.

## Regra principal: nunca trabalhar diretamente na main

- A branch main é a linha principal e protegida de desenvolvimento.
- É proibido fazer alterações de código, documentação, configuração ou workflows diretamente na main.
- Toda alteração deve ser desenvolvida em branch separada, criada a partir da versão mais recente de main.
- Nenhuma contribuição deve ser integrada à main sem revisão e aprovação por Pull Request.
- Não faça push direto para main, não use commits diretamente nela e não contorne as revisões.

## Procedimento obrigatório

1. Atualize referências remotas: git fetch origin.
2. Parta da main atualizada: git switch main e git pull --ff-only origin main.
3. Crie branch exclusiva: git switch -c tipo/descricao-curta.
4. Faça e teste alterações somente nessa branch.
5. Revise git status, git diff --check e git diff.
6. Faça commits na branch e publique-a.
7. Abra PR para main descrevendo objetivo, arquivos, testes, riscos e limitações.
8. Aguarde revisão e aprovação; resolva comentários antes do merge.

## Regras para branches e colaboração

- Use uma branch por tarefa ou conjunto pequeno e coerente.
- Não trabalhe na branch de outra pessoa sem combinar.
- Não force push em branches compartilhadas.
- Não apague branches de outras pessoas.
- Não altere proteções, permissões, segredos ou workflows de publicação sem autorização explícita.
- Não inclua alterações alheias à tarefa no mesmo commit/PR.

## Segurança e qualidade

- Nunca adicione tokens, senhas, chaves privadas, certificados ou .env ao Git.
- Não execute pipelines, scripts de instalação, builds ou testes desconhecidos sem revisar comandos e dependências.
- Não declare funcionalidade concluída sem testes reproduzíveis.
- Atualize documentação e CHANGELOG quando comportamento, comandos ou distribuição mudarem.
- Preserve compatibilidade PowerShell 7.2+, salvo decisão aprovada em PR.

## Se você já estiver na main

Se houver alterações locais não commitadas, preserve-as e mova o trabalho para branch antes de continuar. Se houver commits locais na main, não faça push: avise o mantenedor e proponha transferência segura para branch.

## Autoridade e exceções

Somente o mantenedor pode autorizar exceção, registrada na issue ou PR. A autorização não permite sobrescrever trabalho alheio nem ignorar requisitos de segurança.

Na dúvida, pare antes de alterar main.

## Regra obrigatória: LGPD Skills como base de engenharia de privacidade

A base de referência inclui o toolkit público https://github.com/goul4rt/lgpd-skills (URL corrigida: o endereço informado como Igpd-skills não resolve; o repositório público usa lgpd-skills). Consulte Docs/ENGINEERING-BASELINE-LGPD-SKILLS.md.

- Aplicar privacy-by-design, minimização, segurança por padrão, rastreabilidade/evidência, tratamento de riscos e checkpoints humanos.
- Para dados pessoais ou potencialmente identificáveis — identidade/instalação/repositório, webhooks, logs, telemetria, relatórios, artefatos, tokens — realizar análise de privacidade e ameaças, definir finalidade, escopo, retenção e redaction.
- Não coletar, persistir, compartilhar ou imprimir dados pessoais/segredos sem necessidade demonstrada.
- Encaminhar questões jurídicas, contratuais e organizacionais para revisão humana qualificada. Não afirmar conformidade LGPD automática.
- Não copiar integralmente conteúdos upstream nem instalar dependências sem necessidade e revisão.
- Esta regra complementa as regras de branch/PR, segurança e aprovação explícita.

## Regra de prontidão comercial da extensão

A avaliação comercial principal considera a extensão VS Code e o VSIX efetivamente distribuído. Manter Docs/COMMERCIAL_RELEASE_GATE.md e Docs/SOFTWARE_LICENSE_AND_IP_AUDIT.md. GitHub App, worker, runner remoto e SaaS são gates condicionais. Não afirmar prontidão comercial, conformidade legal, sandbox ou segurança certificada sem evidência e aprovação humana. Não publicar Marketplace nem liberar credenciais sem autorização expressa.

## Regra obrigatória: padrão de engenharia, qualidade e segurança

Toda contribuição deve seguir Docs/ENGINEERING_STANDARDS.md e Docs/QUALITY_GATE_POLICY.md, incluindo:
- requisitos e critérios de aceite verificáveis;
- rastreabilidade requisito → risco → PR/commit → testes/evidências → versão;
- controle Git por branch/PR, Conventional Commits e SemVer por artefato/contrato;
- testes unitários, contrato, integração, E2E, compatibilidade e segurança conforme risco;
- NIST SSDF v1.1 como baseline de desenvolvimento seguro;
- OWASP ASVS 5.0.0 para WebView/React, APIs e serviços HTTP aplicáveis;
- referência à ABNT NBR ISO 9001:2026 para gestão de processo, sem alegar certificação;
- estados PASS, FAIL, BLOCKED, NOT_APPLICABLE e NOT_VERIFIED: ausência de evidência nunca é PASS;
- SBOM, análise de dependências/licenças, proteção de segredos, revisão de riscos e resposta a vulnerabilidades.

Não declarar conformidade formal com ISO/NIST/OWASP sem escopo, auditoria e evidências apropriadas.

## Regra obrigatória: integração opcional Diagnostics

Consultar Docs/DIAGNOSTICS_INTEGRATION.md antes de qualquer integração. Diagnostics (https://github.com/Lvc4br/Diagnostics) é opcional e não pode ser dependência obrigatória do pipeline.

- Universal CI/CD deve funcionar com Diagnostics desativado, ausente ou quebrado.
- Diagnostics é observador; não aprova, executa, altera ou controla pipelines.
- Enviar somente eventos estruturados allowlisted; nunca stdout/stderr, código-fonte, diffs, caminhos, comandos, credenciais ou dados pessoais.
- Não confundir evento aceito com persistido ou confirmado pelo Supervisor/Manager.
- A ABI/SDK upstream está em estado experimental conforme documentação consultada; revalidar versão, contrato, arquitetura, licença e segurança antes de implementar/bundlear.
- Não distribuir binários do Diagnostics sem licença e autorização de redistribuição confirmadas.
