# Universal CI/CD — Fronteiras Arquiteturais e Comerciais (v1)

**Status:** proposta arquitetural para revisão; não implementa separação de pacotes nem altera licenças.  
**Data:** 2026-11-29  
**Relacionados:** BUSINESS_MODEL.md, LICENSING_STRATEGY_DRAFT.md, COMMERCIAL_EDITION_MATRIX.md.

## 1. Contexto observado

A documentação atual da base principal descreve um motor PowerShell com:
- `cicd.ps1` como ponto de entrada.
- `Core` para logging, resultados e processos.
- `Modules/Config`, `Detector`, `Engine` e `Adapters`.
- Registro central de adaptadores com executáveis e argumentos controlados.
- Detecção e planejamento sem execução; execução aprovada explicitamente.
- Relatórios locais em JSON e artefatos locais.

A evolução da extensão VS Code foi trabalhada em branches/PRs independentes, incluindo análise nativa do workspace, planejamento nativo e dashboard. A arquitetura final deve reconhecer a extensão como interface e experiência principal, sem assumir que o motor PowerShell legado é pré-requisito para a primeira análise local.

A documentação deste arquivo é uma proposta de evolução, não uma declaração de que todos esses módulos já existem ou estão integrados.

## 2. Objetivos arquiteturais

1. Uma experiência integrada no VS Code, com CLI e integrações CI como superfícies complementares.
2. Capacidades locais fundamentais sem conta, backend ou conexão obrigatória.
3. Contratos tipados e versionados entre interface, domínio e adaptadores.
4. Separação entre descoberta, planejamento, aprovação, execução e apresentação de evidências.
5. Provedores intercambiáveis para Git, IA, scanners, CI, storage e execução.
6. Possibilidade de adicionar serviços comerciais sem contaminar o núcleo local com dependências cloud.
7. Fronteiras de licenciamento e distribuição auditáveis por pacote.
8. Segurança por padrão: mínimo privilégio, consentimento contextual e nenhuma execução silenciosa.

## 3. Arquitetura lógica proposta

```text
Universal CI/CD
|
+-- Product Surfaces
|   +-- VS Code Extension (primary UX)
|   +-- CLI (automation / CI)
|   +-- Future Desktop / Web (only if validated)
|
+-- Local Product Core
|   +-- Workspace Discovery
|   +-- Project Intelligence
|   +-- Planning & Policy
|   +-- Approval / Consent
|   +-- Execution Orchestration
|   +-- Results & Evidence
|   +-- Local Project Passport
|
+-- Provider Contracts
|   +-- Version Control (Git providers)
|   +-- Quality / Test / Security adapters
|   +-- Build / Package / Delivery adapters
|   +-- AI provider interface (BYOK and hosted)
|   +-- CI provider integrations
|
+-- Optional Services
    +-- Identity / Entitlements
    +-- Sync / Collaboration
    +-- Artifact Storage
    +-- Remote Runners
    +-- Hosted AI Gateway
    +-- Team / Organization Governance
```

A arquitetura lógica não determina por si só a licença. Cada pacote distribuído precisa ter licença e inventário de dependências explícitos.

## 4. Camadas e responsabilidades

### 4.1 Product Surfaces
Responsáveis por UX, comandos, navegação, acessibilidade e integração com o host.
- Não contêm regras comerciais espalhadas.
- Não implementam diretamente lógica de execução de processos.
- Não armazenam segredos em webviews ou estado persistente sem proteção.
- Consomem contratos de domínio e apresentam permissões/limitações.

### 4.2 Local Product Core
Responsável pelas capacidades essenciais e determinísticas:
- Inspecionar workspace dentro de limites definidos.
- Detectar tecnologias com evidência e confiança.
- Gerar planos declarativos.
- Explicar ações e riscos.
- Solicitar aprovação contextual.
- Orquestrar execução local por adaptadores allowlisted.
- Normalizar resultados, logs e evidências.
- Criar e ler Project Passport local.

O núcleo local deve continuar funcional se login, cloud, serviço de licenças ou provedor de IA estiver indisponível.

### 4.3 Provider Contracts
Contratos tipados, versionados e testáveis. Cada adaptador declara:
- ID, versão e compatibilidade.
- Ecossistemas e capacidades suportadas.
- Pré-requisitos e detecção.
- Entradas/saídas estruturadas.
- Permissões e efeitos colaterais.
- Política de aprovação.
- Timeout, limites de saída e cancelamento.
- Proveniência e versão da ferramenta.
- Limitações conhecidas.

Um adaptador não pode executar comandos arbitrários recebidos de manifestos, planos ou serviços remotos. A extensão do catálogo exige revisão de segurança.

### 4.4 Optional Services
Serviços cloud são opcionais para a experiência local e devem ser isolados em APIs próprias:
- Identidade e organizações.
- Entitlements/assinaturas.
- Sincronização.
- Armazenamento de artefatos.
- Execução remota.
- Inferência hospedada.
- Governança de equipe.

Cada serviço tem modelo de ameaça, política de dados, quotas, auditoria e custo unitário documentados.

## 5. Fronteiras comerciais propostas

### Community / Local Core
Deve incluir a experiência local fundamental:
- Extensão e análise inicial.
- Detecção e planejamento read-only.
- Git local.
- Execução local com aprovação.
- Resultados e relatórios locais.
- Project Passport local básico.
- Contratos de adaptadores e extensibilidade documentada.
- BYOK quando houver integração suportada.

### Módulos comerciais futuros
Candidatos, sujeitos a validação de demanda e licença:
- Sincronização hospedada.
- Colaboração e governança de equipe.
- Execução remota e gestão de runners.
- Armazenamento e retenção cloud.
- Administração de organizações.
- Serviços gerenciados de IA.
- Suporte, onboarding e integrações corporativas.

**Importante:** não declarar que uma capacidade é proprietária só porque está em uma pasta chamada `commercial`. O repositório atual contém uma licença MIT na raiz; a inclusão de código novo nesse repositório pode implicar distribuição sob a licença aplicável ao projeto. Uma separação proprietária requer análise de titularidade, dependências, arquivos de licença e estratégia de distribuição. Não mover ou relicenciar código existente sem aprovação.

## 6. Contratos fundamentais

Os contratos seguintes devem ser definidos antes de implementar integrações comerciais:

### Workspace
- Identificador local estável sem depender de conta.
- Raiz validada e escopo de arquivos.
- Detecção com evidências e limites.
- Exclusões e symlinks/junctions tratados de forma segura.

### Plan
- ID e versão do schema.
- Projeto e alvo da ação.
- Etapas declarativas com capacidades e pré-requisitos.
- Risco, efeitos colaterais e política de aprovação.
- Nenhum comando arbitrário serializado para execução.
- Estado de execução separado do plano.

### Approval
- Ação específica e escopo exato.
- Resumo legível dos efeitos.
- Identidade do solicitante e timestamp quando aplicável.
- Expiração e prevenção de reutilização indevida.
- Aprovação não é sandbox nem prova de segurança.

### Run / Result
- Run ID, versão do executor/adaptador e timestamps.
- Status, exit code, duração e cancelamento.
- Logs limitados e sanitizados.
- Artefatos com hash, origem e política de retenção.
- Evidências reproduzíveis e limitações explícitas.

### Capability / Entitlement
- IDs estáveis e versionados, independentes do nome comercial do plano.
- Estado local e estado remoto claramente distintos.
- Verificação server-side para serviços hospedados.
- Falha de cloud não desabilita capacidades locais.
- Downgrade/cancelamento não apaga dados do usuário.

### Project Passport
- Schema versionado e exportável.
- Dados técnicos, proveniência e data de atualização.
- Evidências e escopo das avaliações.
- Histórico de alterações sem alegar garantia absoluta.
- Segredos, tokens e conteúdo privado excluídos por padrão.

## 7. Distribuição e licenciamento

A estratégia provisória é:
1. Preservar a licença MIT já publicada e os direitos concedidos.
2. Não classificar código existente como proprietário retroativamente.
3. Inventariar autoria, contribuições e dependências.
4. Definir fronteira de pacote antes de escrever módulos proprietários.
5. Se necessário, desenvolver serviços comerciais em repositório/pacote separado, consumindo APIs/contratos documentados.
6. Distribuir SBOM, notices e licença de cada artefato.
7. Obter revisão jurídica antes de termos comerciais, CLA/DCO ou relicenciamento.

O local de um arquivo no monorepo não substitui a licença. A licença do pacote distribuído e os direitos de todos os componentes precisam ser claros.

## 8. Regras de segurança entre camadas

- A extensão não envia conteúdo de workspace para cloud ou IA sem consentimento contextual.
- Segredos não entram no Project Passport, logs ou prompts por padrão.
- Execução local usa argumentos estruturados, sem shell interpolation.
- Adaptadores têm allowlist, timeout, limites de stdout/stderr e cancelamento.
- Workloads remotos exigem isolamento, quotas, credenciais efêmeras e limpeza.
- Serviços cloud aplicam autorização no servidor, isolamento de tenant e rate limits.
- Entitlements nunca substituem autorização de segurança.
- Telemetria é minimizada, documentada e controlável.
- Ações destrutivas, publicação e deploy exigem confirmação específica.

## 9. Plano de transição técnica

### Etapa 1 — Inventário (sem mudanças de código)
- Mapear pacotes e pontos de entrada reais.
- Mapear dependências e licenças.
- Identificar lógica duplicada entre extensão nativa e motor PowerShell.
- Definir contratos compartilhados como fonte única de verdade.
- Registrar compatibilidade e responsabilidades atuais.

### Etapa 2 — Contratos locais
- Estabilizar schemas de Workspace, Plan, Approval, Run, Result e Evidence.
- Testar serialização, versionamento e migração.
- Manter adaptadores PowerShell existentes funcionando durante transição.
- Evitar duplicar regras de domínio em PowerShell e TypeScript.

### Etapa 3 — Provedores e extensibilidade
- Criar interfaces de adaptador com capability declarations.
- Separar descoberta de execução.
- Adicionar testes de contrato e fixtures.
- Documentar compatibilidade por plataforma/ecossistema.

### Etapa 4 — Serviços opcionais
- Somente após demanda validada, definir APIs de identidade, entitlement, sync, storage e runners.
- Modelar tenants, quotas, custos, retenção e exclusão.
- Fazer threat modeling e revisão antes de expor execução remota.

### Etapa 5 — Separação de distribuição
- Decidir pacotes/licenças com base no inventário.
- Automatizar SBOM/notices.
- Testar instalação Community sem cloud.
- Testar instalação comercial sem degradar funcionalidades locais.
- Não publicar nem cobrar até revisão e aprovação.

## 10. Fora do escopo desta proposta

Este documento não:
- Cria backend, banco de dados ou sistema de login.
- Escolhe provedor cloud, pagamentos ou modelos de IA.
- Implementa entitlements ou paywall.
- Migra o motor PowerShell para TypeScript.
- Declara certificações de segurança/compliance.
- Altera a licença MIT.
- Autoriza publicação, release ou merge.

## 11. Próxima decisão técnica

Antes de desenhar implementação de pacotes, executar um inventário de repositório em uma branch dedicada e registrar:
- Diretórios/pacotes existentes.
- Pontos de entrada.
- Dependências diretas e transitivas.
- Licenças e avisos.
- Sobreposição entre extensão nativa e engine PowerShell.
- Quais contratos já existem e quais estão duplicados.

O resultado do inventário deve ser baseado no código real e nos SHAs inspecionados, não em nomes planejados ou documentos futuros.
