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
