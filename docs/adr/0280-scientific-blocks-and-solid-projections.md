# 0280 · Notas científicas e projeções de sólidos

Estado: aceito para implementação, com liberação inicial restrita.

## Decisão

Estender o `BlockSpec` da [ADR 0113](0113-live-blocks-and-polls.md): uma parte `note` pode conter `science` ou `solid`. O servidor valida o conteúdo e grava também o `text`, uma fotografia textual calculada com os valores iniciais. Um cliente anterior ignora a extensão e ainda desenha a nota. Um servidor anterior trata a parte como nota comum; manter uma resposta útil em texto quando a extensão não estiver anunciada no manual. Não há novo método HTTP nem migração.

`science` usa o avaliador existente com AST restrita a valores numéricos, variáveis e quatro operações. Até quatro parâmetros, 24 amostras, seis etapas e seis casas decimais. A verificação dimensional admite valores adimensionais e potências de centímetro. Tabela e gráfico partilham a mesma amostra; lacunas ficam na tabela. Usar pontos isolados em vez de inferir continuidade entre amostras. Os ajustes e passos ficam no cliente: não viram mensagens, escritas de estado nem chamadas ao modelo.

`solid` começa com um paralelepípedo, três dimensões em cm e até três faces identificadas. São oito vértices, seis quadriláteros, zero texturas, zero materiais de catálogo e zero arquivos ou URLs. Na web e no desktop, o botão 3D carrega a projeção ortográfica em um módulo separado. O desenho SVG só muda numa interação, não cria contexto WebGL nem executa um ciclo por quadro. Fechar desmonta o desenho e seus controles; os parâmetros continuam no bloco. A vista por face e o texto são independentes desse módulo. O mobile oferece a vista 2D equivalente.

## Alternativas e limites

- **Manim** e **Motion Canvas** podem gerar explicações temporizadas em modelos revisados. Não usar seus runtimes como entrada para expressões ou no histórico; uma animação pré-renderizada não substitui a tabela acessível e exigiria a etapa de exportação. O ensaio comparativo de exportação fica pendente.
- **Lume** é uma opção se um catálogo futuro precisar de materiais ou malhas complexas. Uma projeção em SVG atende o sólido inicial, funciona sem GPU 3D e não acrescenta dependências. Não há perda de contexto WebGL nesse caminho; falha ao importar o módulo mantém a alternativa 2D. A comparação medida com Lume fica pendente.
- Não há persistência dos ajustes ao sair da conversa, reprodução automática no histórico, exportação da explicação nem conversão entre unidades. Nenhuma escrita de negócio, autorização ou cobrança é criada pela projeção.

## Operação e reversão

Em self-hosting, definir `GENUI_SCIENCE_ORGS` e `GENUI_SOLID_ORGS` separadamente, com os IDs dos workspaces do piloto separados por vírgula. Usar `*` só depois de validar o piloto. O padrão `off` retira a instrução do manual e rejeita novas gravações do recurso; versões anteriores permanecem legíveis. Recarregar a configuração reiniciando o servidor.

Para reverter, tirar a capacidade do piloto antes de reiniciar. Uma atualização rejeitada não substitui a versão válida. Reabrir um bloco existente e verificar o texto, depois testar que uma nova nota é recusada naquele workspace. Não há fila nem renderer remoto para drenar; uma nota que já foi gravada fica no histórico. Ao reativar, testar com um novo pedido sintético; não reenviar automaticamente chamadas anteriores. Esse procedimento não vale para exportadores ou rotinas de outras fases.
