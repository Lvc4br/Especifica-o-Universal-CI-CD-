# Universal Pipeline Specification (UPS) — v1

A UPS é um documento declarativo para descrever um pipeline Universal CI/CD de forma revisável e independente da interface VS Code.

## Arquivos

- Schema: [`Schemas/ups.schema.json`](../Schemas/ups.schema.json)
- Exemplo Python: [`Docs/examples/ups-python.json`](examples/ups-python.json)

## Estrutura v1

- `schemaVersion`: versão do contrato, atualmente `1.0`.
- `kind`: literal `universal-pipeline`.
- `project.name`: nome lógico do projeto.
- `steps`: etapas ordenadas; cada etapa declara um `id`, `name` e `adapter`.
- `enabled`: habilita/desabilita a etapa; omitido equivale a habilitado.
- `dependsOn`: IDs de etapas que devem preceder a etapa.
- `workingDirectory`: diretório relativo à raiz do projeto. Caminhos absolutos e segmentos `..` não fazem parte do contrato.
- `timeoutSeconds`: timeout opcional entre 1 e 3600 segundos.

## Segurança e execução

O campo `adapter` aceita somente IDs conhecidos pelo registro de adaptadores do motor. A UPS não aceita comandos, shell snippets, executáveis ou argumentos arbitrários. A implementação deve resolver cada adapter pela allowlist do motor, nunca executar texto vindo do JSON.

A leitura/inspeção de uma UPS é sempre somente leitura: não instala dependências, não executa etapas, não altera workflows e não escreve arquivos no projeto.

A validação JSON Schema verifica a estrutura. Um validador semântico também deve rejeitar IDs duplicados, dependências inexistentes, dependência circular, caminhos de trabalho fora da raiz e etapas que dependam de uma etapa desabilitada.

## Compatibilidade e estado

Este commit estabelece o contrato e um exemplo versionado. Ele **não** adiciona ainda carregamento/execução de UPS ao motor PowerShell nem altera a extensão VS Code. A integração do comando `Universal CI/CD: Inspecionar pipeline UPS (somente leitura)` deve consumir este schema e preservar a garantia de não executar nada.

## Exemplo mínimo

Consulte [`examples/ups-python.json`](examples/ups-python.json). O adapter `python-build` só deve ser usado quando o projeto declarar um `[build-system]` em `pyproject.toml`.
