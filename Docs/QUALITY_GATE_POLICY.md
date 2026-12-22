# Política de Quality Gate — baseline inicial

**Status:** política normativa para orientar a evolução do Quality Engine. Nem todos os controles abaixo estão automatizados atualmente.

## 1. Resultado

Cada controle retorna PASS, FAIL, BLOCKED, NOT_APPLICABLE ou NOT_VERIFIED, com identificador, descrição, escopo, ferramenta/versão, horário, commit e evidência. Somente PASS satisfaz controle obrigatório.

## 2. Perfis

### Local / desenvolvimento
- validação de configuração e schemas;
- lint/análise estática disponíveis para o ecossistema;
- testes declarados pelo projeto;
- build quando aplicável;
- verificação de dependências se ferramenta estiver instalada;
- aviso explícito de ferramentas ausentes.

### Pull Request / CI
- controles locais aplicáveis;
- testes de contrato e integração;
- análise de dependências/licenças e secret scanning;
- SAST e análise de configuração conforme stack;
- revisão de alterações em workflows, permissões e segredos;
- evidência vinculada ao SHA exato do PR.

### Release / distribuição
- CI completa no commit/tag exato;
- SBOM do artefato efetivamente distribuído;
- hash e proveniência;
- auditoria de dependências, licenças e notices;
- smoke test de instalação/atualização;
- changelog, versão e known issues;
- revisão humana de riscos e claims comerciais.

### Web/API (quando houver)
- perfil OWASP ASVS 5.0.0 com IDs versionados;
- autenticação/autorização server-side;
- validação de entrada e codificação de saída;
- gestão de sessão, secrets, rate limits, erros e auditoria;
- testes de segurança e abuso.

## 3. Severidade e bloqueio

- Critical: bloquear merge/release afetado até correção ou exceção formal excepcional.
- High: bloquear release por padrão; exceção requer justificativa, mitigação, responsável, prazo e aprovação do mantenedor.
- Medium: registrar e priorizar; bloquear conforme exposição e contexto.
- Low/Informational: registrar e acompanhar.

Não reduzir severidade automaticamente por ausência de exploit conhecido. Considerar exposição, impacto, facilidade de exploração e controles compensatórios.

## 4. Regras de honestidade

- Ferramenta não instalada = BLOCKED ou NOT_VERIFIED, nunca PASS.
- Scanner sem findings não significa ausência de vulnerabilidade.
- Testes unitários não substituem E2E ou revisão.
- Mock não comprova integração externa real.
- SBOM não comprova segurança ou licenciamento aprovado.
- Quality Gate não declara conformidade ISO/NIST/OWASP.
- Exceções devem expirar e ser reavaliadas.

## 5. Diagnostics

Diagnostics pode receber eventos técnicos mínimos de transição do gate, mas não é fonte de verdade. O resultado e as evidências permanecem no Universal CI/CD. Integração opt-in conforme DIAGNOSTICS_INTEGRATION.md.
