# Plano de entrega V1.0.0 — prazo 31/12/2026

**Data de referência:** 12/12/2026  
**Prazo solicitado:** até 31/12/2026  
**Estado:** plano de aceleração; a release não está aprovada.

## Regra de conclusão

V1.0.0 só será considerada entregue quando o fluxo suportado estiver reproduzível e validado de ponta a ponta, com segurança, documentação, distribuição e recuperação de falhas. CI verde isolada ou um pacote VSIX não equivalem a release.

## Caminho crítico

| Janela | Prioridade | Critério de saída |
|---|---|---|
| 12–14 dez | Fechar CI, inventário de PRs e decisões de integração | HEADs estáveis, checks verdes, grafo de dependências confirmado |
| 15–18 dez | Integrar fundações em ordem e consolidar contratos | Engine, contratos, VS Code e GitHub App compilam/testam no mesmo snapshot integrado |
| 19–22 dez | Composição operacional GitHub App + dispatcher + worker | Eventos reais aceitos, job/lease/grant e Check Run exercitados em ambiente controlado |
| 23–26 dez | Runner image e sandbox remoto | Imagem reproduzível, digest fixado, sandbox isolado, limpeza e timeout comprovados |
| 27–29 dez | E2E e endurecimento | PR de teste percorre webhook → grant → worker → sandbox → Quality Gate → Check Run |
| 30 dez | Documentação, pacote e auditoria final | Instalação limpa, testes de regressão e artefatos de release verificáveis |
| 31 dez | Decisão de release | Publicar V1.0.0 somente se todos os gates forem aprovados; caso contrário, declarar bloqueios sem rotular release incompleta |

## Gates obrigatórios

- [ ] Todas as PRs necessárias integradas em ordem de dependência, com revisão e CI verde.
- [ ] PowerShell 7.2+ validado em Windows e Linux.
- [ ] VS Code VSIX instalado e smoke-tested em instalação limpa.
- [ ] GitHub App instalada em repositório de teste; webhook validado e Check Run publicado.
- [ ] Worker remoto provisionado, autenticado e com lease/heartbeat/cancelamento.
- [ ] Runner image reproduzível, não-root, digest-pinned e publicada no registry aprovado.
- [ ] Sandbox remoto descartável com rede deny-all, limites, timeout e limpeza verificados.
- [ ] E2E real, incluindo PR sincronizada, falha de execução, cancelamento e publicação do resultado.
- [ ] Documentação, changelog, versões, licenças e instruções de instalação alinhadas.

## Restrições e decisões

- Não fazer merge em lote; respeitar bases e dependências reais.
- Não alterar permissões, secrets, workflows de publicação ou publicar imagens sem autorização explícita do mantenedor.
- A autorização para criar/publicar a imagem no GHCR ainda é necessária. Sem ela, o gate de distribuição do runner não pode ser fechado.
- Credenciais, instalação da GitHub App, domínio/webhook e infraestrutura remota precisam estar disponíveis e ser testáveis. Código existente não prova provisionamento.
- O cronograma é agressivo e condicionado a acesso, custos, decisões e ausência de bloqueios externos. Não é garantia de conclusão.

## Corte de escopo para proteger o prazo

Congelar novas funcionalidades não essenciais, IA, recursos de planos comerciais e integrações fora do conjunto necessário para o caminho crítico. Corrigir apenas defeitos que bloqueiem segurança, instalação, execução, observabilidade ou release. Não reduzir isolamento, validação, autorização ou testes para antecipar a data.

## Situação conhecida em 12/12

- PR #127: 4/4 checks verdes no HEAD consultado; permanece aberta/Draft.
- PR #129: 8/8 checks verdes no HEAD consultado; permanece aberta/não Draft.
- O relatório técnico registra que o GitHub App/worker remoto, a imagem publicada, sandbox provisionado e E2E de produção ainda não foram comprovados.
- A atualização deste plano não integra PRs nem altera `main`.


## Reavaliação do estado — 12/12/2026

Relatório consolidado atualizado: [PROJECT_STATUS_2026-12-12.md](PROJECT_STATUS_2026-12-12.md). Auditoria operacional: [V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md](V1_RUNTIME_INTEGRATION_GAPS_2026-12-12.md).

- PR #127 permanece aberta/Draft, sem merge, HEAD 94aed54e84a792cb54058897ee7bcb8eefebf8cb.
- Monorepo CI run 49027798636 e VS Code Extension CI run 49027798523 estavam queued no momento da consulta. Quatro check-runs do HEAD ainda sem conclusão.
- Avanços de código: loop de worker, consumo durável de grant vinculado à lease, leitor/finalizer de artefato Quality Gate e composição PostgreSQL do publisher com autorização durável.
- O caminho restante continua extenso: composition roots hospedados, credenciais/transport GitHub, revisão e autorização Checks: write, imagem de runner, dependências reproduzíveis, sandbox real, cleanup e E2E.
- A data 31/12 continua como alvo condicionado. O plano não autoriza reduzir segurança, isolamento ou gates de release para cumprir a data.
- Nenhuma mudança em main, workflows, permissões, secrets ou publicação foi feita por esta atualização.


## Restrição de credenciais GitHub — 12/12/2026

O mantenedor informou que o projeto está sem tokens/credenciais necessários para CI/CD e outras integrações/ações autenticadas no GitHub; a previsão é de retorno somente em janeiro de 2027. Até lá, priorizar desenvolvimento e validação local sem credenciais. Não considerar checks pendentes como aprovados nem tentar contornar a ausência de tokens. Na retomada, confirmar escopos/secrets e executar CI integral no HEAD atualizado antes de declarar validação. Data exata de retorno ainda não informada.


## Revalidação automática — 13/12/2026

No HEAD `c2d70095f7c299210541df6774a3295c74c115a3`, os workflows automáticos concluíram com sucesso:

- Monorepo CI `49057395421`: typecheck, 132 testes de contratos, 206 testes do adaptador VS Code, 351 testes da GitHub App, smoke test PowerShell e build geral aprovados.
- VS Code Extension CI `49057395423`: testes Ubuntu/Windows e empacotamento VSIX aprovados.

A execução foi acionada automaticamente pelo evento de atualização da PR; nenhuma execução manual foi iniciada. PR #127 permanece aberta/Draft e não foi mesclada. A V1.0.0 continua não aprovada porque ainda faltam composition roots operacionais, credenciais/instalação real da GitHub App, worker remoto hospedado, runner image reproduzível/publicada, sandbox real com limpeza comprovada e E2E de ponta a ponta. A restrição informada sobre credenciais/tokens continua registrada; não ampliar permissões nem alterar orçamento.