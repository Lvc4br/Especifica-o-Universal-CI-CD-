# Quality & Release Gates

## Pull request gate
- Reproducible install with lockfile.
- Typecheck/build/test for all affected workspaces.
- Tests use deterministic fixtures and include negative cases.
- CI status is green at current head commit.
- Documentation and changelog updated.
- Security review for permissions, process execution, secrets, external calls and dependencies.

## Release gate
- [ ] CI green on release candidate.
- [ ] Regression and integration suite.
- [ ] Extension packaging and install smoke test.
- [ ] Verify VSIX contains the internal shared-contract runtime (not only a successful package command).
- [ ] PowerShell engine compatibility check.
- [ ] GitHub App permission/webhook audit if relevant.
- [ ] Security review and unresolved-risk review.
- [ ] README, quick start, docs, changelog and migration notes.
- [ ] Known limitations and supported matrix explicit.
- [ ] Rollback/recovery plan.
- [ ] Release artifacts reproducible and provenance considered.

## Support maturity
Do not label a provider, language, runner or feature as fully supported based only on detection, schema presence or a happy-path test. Use levels such as experimental, tested, supported with criteria to be defined.


## Estado de release em 11/12/2026

A PR #127 permanece Draft e não foi integrada à `main`. No commit avaliado pelo [relatório técnico atual](./PROJECT_STATUS_2026-12-11.md), o Monorepo CI concluiu com sucesso; os checks VS Code Ubuntu, Windows e empacotamento VSIX ainda estavam em execução. Reconsulte o SHA e os checks atuais antes de aprovar qualquer release.

**V1.0.0 não aprovada.** Além dos gates acima, a versão integrada exige:
- Worker/control plane implantados e ligados ao GitHub App real.
- Imagem confiável de runner construída, identificada por digest e distribuída sob autorização.
- Resolução segura de dependências compatível com egress restrito.
- Sandbox efêmero provisionado e validado contra cenários adversariais.
- Fluxo E2E real de PR até Quality Gate e GitHub Check Run.
- Recuperação, cancelamento, retry, limpeza, observabilidade e rollback demonstrados.
- Versionamento coordenado do motor, extensão, contratos e distribuição.

Não marque itens como concluídos com base apenas em implementação de interfaces, testes unitários/mocks ou documentação.
