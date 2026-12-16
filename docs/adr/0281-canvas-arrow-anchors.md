# 0281. Âncoras por conexão no canvas

- Estado: Aceita
- Estende: [ADR 0196](0196-live-files.md), [ADR 0280](0280-illustrative-block-diagrams.md)

No formato anterior, a extremidade de uma seta ligada a uma forma resolvia sempre pela saída do centro em direção à
outra extremidade. Um laço (origem e destino na mesma forma) tinha comprimento zero e ficava invisível; duas
conexões entre as mesmas formas dividiam exatamente a mesma linha, com rótulos sobrepostos. Corrigir só o desenho
inicial não bastava: pontos livres deixariam de acompanhar as formas quando movidas.

## Formato

A extremidade ligada ganha uma âncora opcional (`{ shape, anchor: { x, y } }`), em frações da caixa da forma (0 a 1,
limitadas na leitura). A âncora é projetada do centro sobre a borda, então acompanha a forma quando movida ou
redimensionada. É um campo aditivo do documento vivo: documentos salvos sem âncora leem sem alteração e uma única
seta entre duas formas resolve exatamente como antes — centro a centro, de borda a borda. Não há migração de
documentos nem de banco; quem lê um formato mais velho simplesmente ignora o campo.

## Resolução compartilhada

`resolveArrowLine` em `@talos/live/canvas` é a única resolução: âncora explícita primeiro; laço sem âncora sai pela
lateral direita e retorna pela base (curva cúbica ao redor do canto, com normais e abaulamento derivados da forma);
sem âncora, um leque de setas entre o mesmo par de formas — em qualquer sentido — distribui as extremidades por
faixas simétricas das laterais que se enfrentam, de forma determinística a partir dos identificadores das setas
(iguais para todos os participantes da sala). Laços paralelos entre si não se separam ainda: caso raro, registrado
como limite conhecido.

A conversão de diagramas (ADR 0280) grava âncoras explícitas em laços e em conexões paralelas, para que suas faixas
sejam estáveis mesmo se a heurística de leque mudar. A prévia do canvas e a caixa de seleção usam a mesma resolução.
Na web o laço é desenhado como cúbica; no aplicativo de celular, nesta rodada, laços e leques separam suas
extremidades, mas o desenho do laço segue reto entre elas — a cúbica no thread de UI do celular fica como trabalho
de continuação, sem regressão em relação ao formato anterior.

## Verificação

Testes de unidade cobrem a geometria legada, o laço, leques de 2 e 3 conexões, os dois sentidos e a precedência da
âncora explícita. A validação na VM cobre laço em um nó, 2 e 3 paralelas, conexões nos dois sentidos, documento
antigo reaberto e edição simultânea em dois clientes, com capturas em 1280 e 390 na descrição do PR.
