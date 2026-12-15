# 0280. Diagramas ilustrativos em blocos vivos

- Estado: Aceita
- Estende: [ADR 0113](0113-live-blocks-and-polls.md)

Um bloco pode explicar um processo sem assumir autoridade para executá-lo. A parte `diagram` tem nome estável no
bloco, título, descrição textual e duas listas ordenadas. Nós têm identidade, rótulo, posição de 0 a 100 e um papel
do catálogo (`start`, `step`, `decision`, `end`). Conexões têm identidade, origem, destino e rótulo.
Os identificadores seguem `[a-z][a-z0-9_]{0,23}`; as extremidades devem existir. Ciclos são permitidos, inclusive
laços e conexões paralelas. Nenhum dado do diagrama é uma instrução para uma ferramenta.

O limite é de 1–12 nós, 0–24 conexões, 12.000 bytes UTF-8 por diagrama e 24.000 bytes por bloco. O desenho usa a
geometria do canvas existente. A lista numerada e os papéis por extenso são independentes do desenho; as mesmas
palavras abastecem a leitura do agente e a pesquisa existente quando alguém guarda o bloco no Drive. Na web, a lista
permanece mesmo quando o módulo de desenho falha. No celular ela não depende de uma biblioteca gráfica.
Ao produzir a resposta, o agente inclui a descrição dirigida na conversa para clientes que não conheçam a variante.
Para grafos maiores, usa o documento de canvas ou descreve o fluxo integralmente na conversa.

## Desenho compacto: SVG ou Konva

Comparamos dois protótipos minificados com Bun 1.4.4, isolados do React e do editor, com a mesma geometria de
setas, 12 nós numerados e 24 conexões numeradas. O protótipo SVG atualiza os elementos do DOM; o Konva 10.14.0
importa apenas Stage, Layer, Rect, Path, Text e Line e redesenha a camada a cada atualização. Em Chromium
headless 159.0.8154.6, movemos um nó por frame por 150 frames, em três páginas novas por variante e largura.

| Desenho | JS minificado bruto / gzip / Brotli (bytes) | 390 px: p95 do frame / atualização | 1280 px: p95 do frame / atualização |
| --- | ---: | ---: | ---: |
| SVG | 2.773 / 1.413 / 1.218 | 16,8 ms / 0,5 ms | 16,8 ms / 0,5 ms |
| Konva | 131.471 / 41.008 / 35.463 | 16,8 ms / 2,6 ms | 16,7 ms / 1,9 ms |

O SVG não excedeu 20 ms em nenhum dos 450 frames por largura; o Konva excedeu em um frame a 390 px e em nenhum
a 1280 px. A atualização mede o trabalho síncrono de JS/DOM ou canvas, não o custo da pintura do navegador.
Os bytes são dos protótipos isolados, não do bundle inteiro do chat. A rodada não mede latência de toque em
hardware real nem compara recursos de edição avançada.

Konva tem licença MIT e o pacote publicado não declara dependências de runtime. Nesta escala, sua cena interativa
não trouxe ganho mensurável de fluidez e adicionou 39.595 bytes gzip ao protótipo. Mantemos SVG sem nova
dependência; o canvas colaborativo existente continua responsável por câmera, seleção e edição avançada.

## Depois da expansão

O canvas é a única fonte de edição depois de expandir. Na web o chat passa a mostrar a prévia atual do arquivo,
autorizada pela mesma leitura do Drive e atualizada pelo evento de prévia existente; não tenta converter de volta
as formas livres em nós e conexões. As palavras da prévia ficam disponíveis sem o desenho e a prévia deixa de ser
mostrada se a leitura do arquivo for recusada. A descrição do bloco continua como contexto da conversa.

## De uma revisão aprovada a uma rotina

A revisão atribui operações aos nós e valores booleanos às saídas das condições. O mesmo executor determinístico
serve à simulação (estoque sintético, sem conectores ou gravações) e ao subconjunto executável: receber pedido,
ler estoque, comparar com um mínimo, preparar rascunho e finalizar. Grafos com ciclos, passos desconhecidos ou
ramos incompletos são recusados. Mantemos os limites de 12 nós, 24 conexões e custo 24 por pedido.

A proposta é explícita e congela o hash canônico do grafo, a versão do bloco, sua revisão e a identidade da
tabela de estoque escolhida no Drive. A aprovação humana existente fica vinculada a essa proposta; mudança na
versão/revisão (incluindo expansão) invalida a aprovação e impede a primeira ativação. Aprovar não ativa.
A ativação pelo proponente valida novamente seu acesso, o do agente e a conversa de destino; uma transação cria
a rotina e vincula a aprovação consumida. Repetir a ativação devolve a mesma rotina.

A rotina usa o webhook existente (POST JSON estrito de até 1 KiB, com `orderId`, `sku` e `quantity` inteira
de 1 a 100.000). Cada `orderId` é único por rotina enquanto seu registro é retido. O agendamento, a fila,
os controles de pausa/retomada/revogação, os limites de uso e orçamento e o histórico são os das rotinas.
Na execução, a leitura segue a política sem supervisão de `read_artifact`, sem emprestar ao agente a identidade
do proponente. A tabela usa a revisão atual autorizada, com colunas únicas `sku` e `quantity`, SKUs únicos e
quantidades inteiras de 0 a 100.000. Perda de acesso ou uma tabela inválida falha antes de gravar o rascunho.
O resultado é interno ao histórico: não enviamos mensagens externas, não aceitamos operações de conectores
arbitrárias e não traduzimos o grafo para um prompt.
