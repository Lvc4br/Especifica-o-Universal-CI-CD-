# Integração opcional com Diagnostics

**Estado:** proposta de integração e contrato de adaptador; o Universal CI/CD ainda não está integrado ao SDK.  
**Repositório:** https://github.com/Lvc4br/Diagnostics  
**Estado observado em 22/12/2026:** Runtime SDK experimental 0.1.0; ABI C v0.1 experimental; Supervisor Windows x64; ponte Runtime–Supervisor experimental v2; Manager offline/CLI. Revalidar no upstream antes de implementar.

## 1. Objetivo e fronteira

Permitir encaminhar eventos técnicos estruturados ao Diagnostics para correlação e preservação de evidências, sem dependência obrigatória e sem transferir controle do pipeline.

Universal CI/CD continua responsável por detectar, planejar e executar etapas autorizadas, aprovações, limites, resultados, relatórios e retenção própria. Diagnostics observa e preserva evidência: não aprova etapas, altera planos, executa comandos, encerra/reinicia o Universal CI/CD ou controla o projeto hospedeiro.

## 2. Estado real e limitações upstream

Com base na documentação pública do Diagnostics:
- Runtime SDK 0.1.0 e ABI C v0.1 são experimentais; não tratar ABI como congelada nem presumir compatibilidade binária.
- Evento aceito em fila não equivale a evento persistido. DIAG_S_ACCEPTED não é confirmação de durabilidade.
- O catálogo é allowlist; não aceitar texto livre, conteúdo de documentos, caminhos locais ou credenciais.
- Runtime deve falhar de forma degradada sem bloquear a aplicação hospedeira.
- Supervisor está validado em Windows x64; não assumir paridade Linux/macOS.
- Ponte Runtime–Supervisor v2 usa CRC32 e validação local de SID; CRC32 detecta corrupção acidental, não autentica mensagens.
- Handshake autenticado IPC v3 ainda é especificação, não integração concluída.
- Manager é núcleo offline/CLI; não presumir servidor remoto, UI administrativa, TLS, multiusuário ou operação hosted.
- CI upstream não substitui validação de campo, revisão independente ou prontidão para produção.
- README upstream informa ausência de arquivo LICENSE no estado observado; esclarecer licença e autorização antes de redistribuir/bundlear.

## 3. Arquitetura proposta

Criar abstração interna, alinhada à estrutura real do código:
- IDiagnosticsSink: contrato para eventos.
- NoopDiagnosticsSink: padrão quando desabilitado/indisponível.
- DiagnosticsRuntimeSink: adaptador opcional carregado sob demanda.
- DiagnosticsEventMapper: converte estados internos em códigos allowlisted aprovados.
- DiagnosticsHealth: disabled, available, degraded ou unavailable.

Regras:
1. Integração desativada por padrão até passar pelo gate de validação.
2. Sem biblioteca, ABI incompatível ou falha de inicialização: desabilitar sink e continuar pipeline.
3. Não carregar DLL/.so de workspace não confiável nem fazer busca indiscriminada de binários.
4. Timeout curto, fila limitada e I/O fora da thread de UI.
5. Não compartilhar journal entre processos nem iniciar Supervisor automaticamente sem contrato validado.
6. Flush/shutdown com prazo limitado.
7. Falha do Diagnostics não altera status, exit code ou resultado de etapa do pipeline.

## 4. Eventos e privacidade

Eventos candidatos, sujeitos ao catálogo upstream real: início/fim de execução; etapa iniciada/concluída/falhou/cancelada; timeout/output limit; aprovação requerida/concedida/negada; scanner iniciado/concluído; artefato gerado/verificação; erro do adaptador; encerramento normal/fatal.

Enviar somente códigos allowlisted e campos aceitos pela ABI: application_id técnico não pessoal, severidade enumerada, operation code allowlisted, result code numérico, duração e correlation ID opaco.

Nunca enviar stdout/stderr, stack traces, mensagens de exceção, código-fonte, diff, conteúdo de repositório, nomes/caminhos de arquivos, comandos, variáveis de ambiente, tokens, credenciais, dados pessoais, URL privada, nome de usuário ou máquina.

Se catálogo não comportar evento, manter no logger interno com redaction. Solicitar evolução versionada do catálogo Diagnostics; não usar campos livres.

## 5. Semântica de entrega

- accepted: aceito na fila, ainda não necessariamente persistido.
- persisted: confirmação de persistência local, somente quando API suportar.
- supervisor-confirmed: somente quando protocolo/SDK oferecer confirmação documentada.
- manager-confirmed: somente com confirmação real do Manager.

Se SDK não oferecer confirmação consultável de persistência por evento, registrar limitação; não inventar garantia de durabilidade ou centralização.

## 6. Configuração futura

Proposta, ainda não implementada:
- diagnostics.enabled: boolean, default false;
- diagnostics.runtimePath: caminho explícito validado;
- diagnostics.applicationId: identificador técnico aprovado;
- diagnostics.flushTimeoutMs: limite validado;
- diagnostics.queuePolicy: política limitada suportada pelo SDK.

Não habilitar coleta/transmissão remota por padrão. Não baixar/atualizar binários dinamicamente. Validar arquitetura, ABI, versão, hash, assinatura e origem. Segredos do pipeline nunca ficam acessíveis ao Runtime.

## 7. Fases de implementação

### D0 — Auditoria do contrato
Fixar commit/tag do Diagnostics; revisar header, catálogo, ABI, funções exportadas, flush/status, licença e pacote; criar prova mínima para runtimes escolhidos; registrar matriz SO/arquitetura.

### D1 — Abstração e No-op
Adicionar interface interna e sink no-op. Testar que pipeline funciona sem Diagnostics.

### D2 — Adaptador experimental local
Carregar Runtime por caminho explícito; verificar ABI; mapear eventos allowlisted; testar fila cheia, storage indisponível, mismatch, timeout, shutdown e falha do SDK. Provar que resultado do pipeline não muda.

### D3 — Empacotamento e distribuição
Decidir SDK externo opcional ou bundled; revisar licença, notices, SBOM, hash e compatibilidade. Não incluir binários no VSIX sem autorização e evidência.

### D4 — Supervisor/Manager
Fora do escopo inicial. Só considerar após autenticação IPC, autorização, retenção, backup/restore, segurança operacional e interfaces implementadas/testadas.

## 8. Critérios de aceite

- [ ] Diagnostics desabilitado/ausente não afeta funcionalidades.
- [ ] ABI incompatível resulta em indisponibilidade sem crash.
- [ ] Falha, lentidão ou fila cheia não altera resultado do pipeline.
- [ ] Nenhum stdout/stderr, código-fonte, segredo, caminho ou dado pessoal é emitido.
- [ ] Somente códigos allowlisted e contrato suportado são enviados.
- [ ] Testes cobrem todas as plataformas declaradas.
- [ ] Semântica accepted/persisted/supervisor-confirmed está correta na UI/relatórios.
- [ ] Configuração é opt-in.
- [ ] Licença, pacote, hash, SBOM e notices foram revisados.
- [ ] Security review e CI do commit exato aprovados.

**Gate atual: NOT IMPLEMENTED / NOT VERIFIED.** Este documento não é evidência de integração funcional.
