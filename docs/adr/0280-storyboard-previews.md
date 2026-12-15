# ADR 0280: Prévia de roteiros na conversa

- Status: Accepted

## Decisão

O roteiro (`timeline`) descreve cenas para leitura e revisão. Um projeto do editor de vídeo mantém clipes, trilhas e edição não destrutiva (ADR doug-0136). MP4 e GIF são saídas prontas para visualizar ou baixar, não projetos editáveis. `slides` descreve um carrossel e `video_templates` oferece referências de direção de arte. Nenhum dos dois é convertido por esta primeira versão.

O modelo de composição mantido pelo TALOS é `portrait-captions@1`. A origem é um bloco do TALOS em conversa acessível, resolvido no servidor. Cada cena fornece posição, duração, título (etapa), legenda (`screen` ou, na ausência, `text`), transição `cut` e ativo nulo. Referências externas são recusadas. Observações e sinalizações de produção ficam no roteiro; não vão no arquivo. Exemplo: `0–3`, etapa “Abertura”, legenda “Café Aurora” vira a cena 0 de três segundos, com corte simples. O editor não é limitado. O exportador recusa mais de 12 cenas, mais de 60 segundos, intervalos descontínuos e legendas que não cabem.

A pessoa revê o conteúdo e escolhe MP4 ou GIF antes de gerar. A confirmação autoriza também guardar o resultado no Drive e na conversa original, sem ampliar a audiência e sem enviar a serviços externos. A pessoa pode enviar um arquivo do Drive no seletor da conversa de WhatsApp de destino, pelo fluxo existente. A revisão e a geração não chamam esse fluxo.

A outbox persiste organização, pessoa, versão, revisão, parte, formato e chave idempotente. O trabalho recebe a composição congelada, não recompõe o roteiro durante o render. A saída transitória é mantida no banco até a publicação, inclusive para nova tentativa, e expira após 24 horas de inatividade. A publicação valida novamente acesso, gravação e cota. Arquivo, vínculo com o trabalho e mensagem são confirmados na mesma transação.

O adaptador FFmpeg é opcional e usa subprocesso Linux com `prlimit`: 360 × 640 a 12 quadros/s no MP4 e 1 quadro/s no GIF (os cortes caem em segundos inteiros, e a paleta por quadro mantém o GIF abaixo do limite de arquivo), 30 s de CPU, 35 s de prazo, limite de endereço de 512 MiB e arquivo menor que 8 MiB. O renderizador recusa, antes de iniciar o FFmpeg, uma composição com mais de 12 cenas ou 60 s, mesmo que chegue a ele sem passar pela composição. São até dois renders ativos na instalação e um por organização. Texto passa por arquivos privados e não vira argumento ou expressão de filtro. Não há ativos ou código de terceiros carregados pelo adaptador.

## Alternativas

Remotion Skills é referência de autoria, não uma fonte de código executado. Antes de adotar Remotion para modelos especializados, comparar latência, memória do navegador, licenciamento por tipo de instalação e custo de manutenção dos modelos. Comparar gifenc somente para GIF: qualidade da paleta, tamanho, memória e tempo para as mesmas cenas. Avaliar Lottie apenas como formato de composição renderizado no processo separado, sem runtime no chat. Nenhuma dessas dependências é instalada.
