# Universal CI/CD — Estratégia de Licenciamento e Propriedade (rascunho v1)

**Status:** proposta para decisão do fundador; não altera licenças existentes.  
**Data:** 2026-11-29  
**Escopo:** estratégia de propriedade intelectual, distribuição e contribuição para o modelo híbrido.

> Este documento é uma especificação de produto e governança, não um parecer jurídico. Antes de lançar módulos comerciais, aceitar contribuições sob novos termos ou alterar licenças, obter revisão de profissional jurídico com experiência em software e open source.

## 1. Situação atual confirmada

O repositório atualmente contém uma licença MIT no arquivo raiz `LICENSE`, com copyright de 2026 em nome de Luca Toniolo.

A MIT concede permissões amplas para usar, copiar, modificar, distribuir, sublicenciar e vender o software, desde que os avisos e o texto da licença sejam preservados nas cópias ou partes substanciais aplicáveis.

Consequências práticas:
- Não tratar o código já publicado sob MIT como exclusivo ou secreto.
- Não afirmar que usuários de versões MIT perderão direitos concedidos pela licença.
- Não remover ou substituir a licença atual como se isso revogasse licenças já concedidas.
- Não prometer exclusividade comercial sobre código MIT já distribuído.
- Verificar o histórico de contribuições, dependências, snippets e ativos antes de qualquer relicenciamento ou separação comercial.

O fato de o aviso de copyright identificar o fundador não elimina a necessidade de verificar contribuições de terceiros, direitos de dependências e obrigações de distribuição.

## 2. Interpretação do modelo híbrido

"Híbrido" significa separar claramente:
1. Componentes abertos ou comunitários, com licença explícita e processo público de contribuição.
2. Componentes comerciais proprietários, com titularidade, licença de uso e distribuição próprias.
3. Serviços hospedados, cuja cobrança remunera infraestrutura, operação, suporte e funcionalidades cloud — sem transformar automaticamente o código MIT em propriedade exclusiva.

A separação deve existir no código, nos pacotes, na documentação, nos avisos de licença e no processo de release. Não usar uma licença ambígua para todo o monorepo.

## 3. Estratégia conservadora recomendada para o estágio atual

### 3.1 Preservar a MIT do código já publicado
- Manter o arquivo `LICENSE` atual enquanto não houver decisão jurídica e técnica fundamentada.
- Preservar avisos de copyright e licença em redistribuições.
- Manter um inventário de arquivos e dependências.
- Não mover arquivos para uma pasta "proprietária" e presumir que isso revoga a licença MIT que já receberam.
- Não alterar o README para anunciar uma licença diferente sem uma decisão documentada.

### 3.2 Separar novos módulos comerciais
Para código novo que ainda não foi distribuído:
- Definir previamente se será proprietário ou aberto.
- Colocar módulos comerciais em pacotes/pastas claramente identificados e com licença própria.
- Evitar dependência circular entre módulos comerciais e comunitários.
- Definir APIs e contratos de integração estáveis.
- Distribuir notices e licenças de terceiros no pacote final.
- Garantir que o usuário entenda quais componentes são locais, comerciais, hospedados ou de terceiros.

A localização em diretório separado, por si só, não cria uma separação jurídica suficiente; a distribuição e os direitos sobre cada componente precisam ser explícitos.

### 3.3 Avaliar o futuro do núcleo
Há três caminhos possíveis, que não devem ser misturados:

**Opção A — Núcleo MIT + módulos comerciais separados**
- Preserva a licença atual do código MIT.
- Facilita adoção e contribuições.
- O diferencial comercial fica em módulos novos, serviços, suporte, colaboração e operação cloud.
- Exige aceitar que terceiros podem usar e comercializar o código MIT conforme seus termos.

**Opção B — Open core com licença aberta diferente para novas versões**
- Pode permitir governança e limites diferentes para novos componentes.
- Não retira os direitos das versões já licenciadas sob MIT.
- Requer análise de compatibilidade, migração, avisos e direitos de contribuições.
- Deve ser decidido antes de distribuir novas partes do núcleo sob outra licença.

**Opção C — Dupla licença de código próprio**
- Pode oferecer licença aberta e licença comercial para o mesmo código.
- Só é viável quando o titular possui direitos suficientes sobre todas as contribuições incluídas ou recebeu permissões adequadas.
- Exige processo de contribuição e documentação de direitos.
- Não deve ser presumida a partir do simples fato de manter o repositório.

**Recomendação provisória:** preservar o que já está sob MIT e começar com módulos comerciais novos, isolados e identificados. Reavaliar o modelo do núcleo após auditoria de contribuições, dependências e distribuição.

## 4. Política de contribuições

Antes de aceitar contribuições relevantes:
- Publicar um guia de contribuição.
- Exigir que o colaborador confirme que tem direito de enviar o código.
- Exigir declaração de origem e licença de dependências/ativos incluídos.
- Definir um Contributor License Agreement (CLA) ou Developer Certificate of Origin (DCO) após revisão jurídica.
- Registrar autoria e proveniência em commits/PRs.
- Proibir envio de código proprietário de empregadores ou clientes sem autorização.
- Definir política de segurança para divulgação responsável de vulnerabilidades.

Um CLA pode conceder direitos adicionais ao projeto, mas não deve ser introduzido retroativamente nem presumido. Explicar seu propósito e obter concordância explícita.

## 5. Política de dependências e ativos

Manter Software Bill of Materials (SBOM) ou inventário equivalente por release, incluindo:
- Nome, versão, origem e licença da dependência.
- Dependências transitivas quando possível.
- Avisos obrigatórios e obrigações de atribuição.
- Restrições de redistribuição e uso comercial.
- Fontes de ícones, fontes, imagens, modelos e outros ativos.
- Compatibilidade com distribuição em VSIX, CLI, desktop e cloud.

Bloquear dependências com licença desconhecida ou incompatível até revisão. Não copiar código, assets ou documentação de terceiros sem verificar seus termos.

## 6. Limites de propriedade intelectual e marcas

- O nome, logotipo e identidade visual do Universal CI/CD devem ter política de uso própria.
- Uma licença de código aberto não concede automaticamente endosso, parceria ou direito irrestrito de usar marcas.
- Definir política de marca e nomes de produtos antes de aceitar forks ou publicações de terceiros.
- Não afirmar que o produto é certificado, auditado ou endossado por terceiros sem autorização e evidência.

## 7. Distribuição por componente

Cada artefato distribuído deve identificar:
- Componentes incluídos.
- Licença de cada componente.
- Avisos de copyright e atribuição.
- Dependências de terceiros.
- Recursos que exigem conta ou serviço cloud.
- Dados processados localmente e dados enviados externamente.
- Limitações da edição e termos comerciais aplicáveis.

O VSIX, CLI, serviço cloud e eventual pacote self-hosted podem ter composições e termos diferentes. A documentação precisa refletir o conteúdo real de cada artefato.

## 8. Proteção da confiança do usuário

- Não usar telemetria oculta.
- Não vender código, prompts privados, logs ou dados do workspace.
- Oferecer controles claros para telemetria opcional, retenção e exclusão.
- Não condicionar exportação dos dados do usuário a uma assinatura ativa.
- Não impedir que o usuário use seus próprios provedores/credenciais quando BYOK estiver disponível.
- Não usar uma licença comercial para sugerir que o produto é seguro por definição.

## 9. Decisões que exigem aprovação explícita do fundador

Nenhuma das decisões abaixo é executada por este documento:
- Alterar a licença raiz.
- Relicenciar versões ou módulos existentes.
- Criar um CLA/DCO obrigatório.
- Mover código existente entre pacotes abertos e proprietários.
- Publicar um módulo comercial.
- Registrar marca ou transferir direitos.
- Definir termos finais de uso, privacidade, SaaS ou enterprise.

Cada decisão deve gerar uma ADR ou registro de decisão, com análise de impacto e revisão apropriada.

## 10. Checklist antes do primeiro lançamento comercial

- [ ] Inventariar todos os arquivos e respectivos autores.
- [ ] Verificar commits e contribuições de terceiros.
- [ ] Auditar licenças diretas e transitivas.
- [ ] Revisar fontes de ícones, fontes, imagens e modelos.
- [ ] Definir fronteira técnica entre componentes abertos e comerciais.
- [ ] Definir licença e avisos de cada pacote.
- [ ] Definir processo de contribuição (CLA ou DCO, se aplicável).
- [ ] Criar SBOM/NOTICE para artefatos distribuídos.
- [ ] Revisar termos de uso, privacidade e contrato cloud.
- [ ] Obter revisão jurídica antes de publicar os termos definitivos.

## 11. Decisão provisória registrada

Até nova aprovação:
- A licença MIT atual permanece inalterada.
- Nenhum código existente é declarado proprietário por este documento.
- Novos módulos comerciais devem ser planejados separadamente e ainda não são autorizados para publicação.
- O modelo híbrido será implementado com fronteiras explícitas e documentação por componente.
