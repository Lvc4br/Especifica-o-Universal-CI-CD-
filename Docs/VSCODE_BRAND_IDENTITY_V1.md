# Universal CI/CD — identidade visual v1

Status: **proposta de identidade para a extensão VS Code**. Esta especificação define os elementos visuais de marca; não afirma que todos os módulos ilustrados já estejam implementados.

## Conceito

**Engineering flow, made clear.**

A marca representa um fluxo de engenharia que converge em uma entrega validada. O símbolo é um "U" construído por trilhas paralelas que se unem em um ponto de verificação. Ele combina três ideias:
- Universalidade: trilhas e ecossistemas diferentes.
- Orquestração: caminhos que convergem em um fluxo.
- Confiança: ponto de validação, sem sugerir certificação absoluta.

O símbolo deve continuar legível em 16–24 px. Evitar detalhes finos, texto dentro do ícone, gradientes complexos na Activity Bar e elementos que dependam de fundo colorido.

## Assinatura

- Nome: **Universal CI/CD**
- Descriptor: **The Engineering Workspace**
- Linha funcional: **Analyze · Plan · Build · Test · Deploy**
- Tagline opcional de campanha: **Build smarter. Deliver with confidence.**

O descriptor é posicionamento da marca, não lista de funcionalidades já entregues. A linha funcional deve ser usada como visão de produto; módulos indisponíveis não podem aparecer como recursos ativos no dashboard.

## Símbolo e arquivos

- `integrations/vscode/resources/universal-cicd.svg`: ícone monocromático para Activity Bar, usando `currentColor` para acompanhar o tema do VS Code.
- `integrations/vscode/resources/brand/universal-cicd-logo.svg`: assinatura horizontal vetorial em cores da marca.
- O símbolo é um U de trilhas paralelas com um ponto de validação/check. Não usar o lockup completo como ícone de 16 px.

## Paleta

| Token | Cor | Uso |
|---|---|---|
| Brand Cyan | `#00D9E8` | Destaque principal, links e foco de marca |
| Brand Indigo | `#536BFF` | Segundo tom de marca, profundidade e gradiente |
| Tech Navy | `#0F172A` | Fundo de peças de marca e materiais promocionais |
| Surface | `#18243A` | Superfícies em materiais próprios |
| Text | `#F1F5F9` | Texto sobre fundo escuro |
| Muted | `#94A3B8` | Texto secundário |
| Success | `#10B981` | Estados de sucesso |
| Warning | `#F59E0B` | Alertas e atenção |
| Danger | `#F87171` | Falhas e bloqueios |

### Regra de integração com VS Code

A interface funcional deve respeitar o tema ativo do editor. Usar tokens nativos como `--vscode-foreground`, `--vscode-editor-background`, `--vscode-sideBar-background`, `--vscode-panel-border`, `--vscode-button-background`, `--vscode-focusBorder` e `--vscode-descriptionForeground`. A paleta da marca serve para identidade, ícones e acentos pontuais; não deve substituir os tokens do usuário nem comprometer contraste.

## Tipografia

- Preferencial: Inter para materiais de marca.
- Fallback de interface: Segoe UI / system sans-serif.
- Na extensão, priorizar a tipografia herdada do VS Code; não carregar fontes remotas.
- Títulos curtos, hierarquia clara, números tabulares para métricas e texto técnico progressivo.

## Forma, ícones e motion

- Geometria modular, linhas simples e cantos discretamente arredondados.
- Ícones Lucide ou ícones nativos VS Code com uma linguagem consistente.
- Não misturar emoji com ícones de interface.
- Animações curtas e funcionais; respeitar `prefers-reduced-motion`.
- Status sempre acompanhado de texto ou símbolo, nunca somente por cor.

## Aplicação no VS Code

1. Activity Bar: símbolo monocromático, sem wordmark, sem fundo embutido.
2. Overview: nome + descriptor discreto; uma ação principal clara; cards alinhados aos tokens do tema.
3. Navegação: nomes orientados à tarefa e ícones consistentes.
4. Estados: empty, loading, blocked, warning, success e error com mensagens claras.
5. Acessibilidade: contraste, foco visível, navegação por teclado, alvos clicáveis adequados e suporte a temas claros/escuros.

A identidade não deve introduzir gráficos fictícios, números demonstrativos ou indicadores que pareçam dados reais. Mockups de marca precisam ser rotulados como conceituais.

## Não fazer

- Não usar o gradiente em todos os controles.
- Não criar um painel inteiramente navy que ignore o tema do VS Code.
- Não usar verde como cor dominante da marca; reservar para sucesso.
- Não sugerir que deploy, segurança, certificação ou cloud estejam disponíveis quando ainda não estiverem implementados.
- Não colocar textos minúsculos dentro do ícone da Activity Bar.

## Critérios de aceitação

- O símbolo é reconhecível a 16, 24 e 32 px.
- O ícone funciona em temas claro e escuro.
- O lockup mantém contraste e legibilidade em fundos escuros.
- A interface usa os tokens do VS Code e não impõe cores de fundo.
- O ícone e a assinatura são vetoriais, versionados no repositório e não dependem de assets externos.
- A marca não comunica capacidades inexistentes como se fossem recursos ativos.

## Próximos refinamentos

- Produzir ícone PNG 128×128 para a galeria/Marketplace quando a distribuição estiver próxima.
- Criar variantes monocromática, clara, escura e compacta.
- Aplicar tokens e componentes no Overview real, após revisão visual no Extension Development Host.
- Testar a Activity Bar em temas claro/escuro e em escalas de UI diferentes.
