# Estratégia para independência de runtime

## Objetivo

Permitir usar o Universal CI/CD sem exigir PowerShell como runtime obrigatório, preservando usuários atuais e evitando regras de negócio duplicadas.

## Situação atual

- O CLI e o motor principal estão implementados em PowerShell 7.2+.
- A extensão VS Code inicia o motor PowerShell como processo filho.
- A extensão já utiliza Node.js/TypeScript para interface, integração e contratos compartilhados.
- Adaptadores continuarão dependendo das ferramentas próprias de cada linguagem (npm, pytest, Cargo, Maven etc.). Remover PowerShell não remove essas dependências.

## Arquitetura-alvo

1. **Contratos compartilhados:** schema UPS, validação, normalização, plano, DAG, diagnósticos e códigos de resultado.
2. **Application core:** casos de uso independentes de runtime (init, detect, plan, validate, inspect, run e report).
3. **Providers de runtime:** interfaces para filesystem, processos, relógio, logging e configuração.
4. **Adapters:** catálogo declarativo de capacidades; documentos UPS não poderão fornecer comandos arbitrários.
5. **CLI multiplataforma:** runtime primário em Node.js LTS, distribuído para Windows, Linux e macOS.
6. **Compatibilidade PowerShell:** manter o motor atual como backend legado até comprovar paridade e concluir a migração.

## Fases propostas

### Fase 0 — inventário e contratos
- Mapear módulos PowerShell e responsabilidades.
- Identificar dependências e comportamentos implícitos.
- Formalizar interfaces de filesystem, process runner, configuração e relatórios.
- Criar fixtures compartilhadas para casos válidos e inválidos.

### Fase 1 — runtime Node.js somente leitura
- Implementar version, validate-config, detect, plan e inspect UPS.
- Reutilizar @universal-cicd/contracts como fonte da verdade.
- Executar testes de paridade com o motor PowerShell.
- Não executar builds, testes ou deploys de projetos nesta fase.

### Fase 2 — execução local controlada
- Implementar process runner com allowlist, timeout, cancelamento e captura limitada.
- Preservar aprovação explícita e política de diretórios.
- Testar traversal, symlinks, junctions e condições de corrida.
- Não alegar sandbox sem isolamento real.

### Fase 3 — paridade de adaptadores
- Migrar adaptadores por ecossistema, um grupo de cada vez.
- Validar Windows, Linux e macOS.
- Comparar relatórios e códigos de saída entre runtimes.
- Manter PowerShell como fallback até atingir cobertura acordada.

### Fase 4 — distribuição e descontinuação gradual
- Empacotar CLI e extensão sem dependência externa de PowerShell.
- Publicar matriz de compatibilidade.
- Tornar PowerShell opcional após critérios de paridade e adoção.
- Não remover o runtime legado antes de uma janela de compatibilidade documentada.

## Regras de engenharia

- Não traduzir mecanicamente cada arquivo PowerShell para TypeScript.
- Não manter validadores UPS divergentes.
- Definir contratos e fixtures antes de migrar casos de uso.
- Preservar códigos de saída, timeout, cancelamento, redaction, relatórios e aprovação.
- Exigir testes reais por adaptador; a mera existência do comando não comprova suporte.
- Não habilitar execução UPS antes de concluir as fronteiras de segurança e autorização.

## Critérios de conclusão

- Instalação limpa sem PowerShell nos três sistemas operacionais suportados.
- Fixtures de contratos e validação equivalentes nos runtimes.
- Testes reais por adaptador suportado.
- Logs, relatórios, timeout, cancelamento e códigos de saída equivalentes.
- Documentação, pacotes e matriz de compatibilidade atualizados.
- Nenhuma regressão de segurança ou mudança silenciosa de comportamento.

## Benefícios esperados

- Menos pré-requisitos para novos usuários.
- Instalação mais simples em runners e máquinas de desenvolvimento.
- Integração mais natural com VS Code e Node.js.
- Menor fricção em Linux e macOS.
- Migração gradual, testável e reversível.
