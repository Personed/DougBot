# Método

Como a skill mede, como transforma medição em previsão de tempo, e o que ficou sem verificar.

## O caminho de uma análise

1. `medir.py` mede os componentes e grava um JSON em `~/.calibrar-mac/medicoes/`.
2. `estimar.py` transforma a medição em previsão de tempo para cada tarefa.
3. `recomendar.py` monta os quatro níveis para cada área, escolhe o recomendado e lista os ajustes.
4. `painel.py` gera o painel HTML, um arquivo só, que não carrega nada da internet.
5. `aplicar.py` aplica o que não pede senha e guarda como desfazer.

`calibrar.py` é a porta de entrada que encadeia os cinco.

Todo número que a skill mostra leva uma de três etiquetas:

- **medido**: conta direta com uma velocidade medida neste Mac, nesta medição (os quadros do vídeo divididos pelos quadros por segundo que o teste de exportação mediu, por exemplo);
- **estimado**: calculado a partir do que foi medido aqui, com um modelo calibrado na máquina de referência;
- **publicado**: número de terceiros, ajustado pela diferença entre este Mac e a máquina de referência.

## Os testes

| Teste | Como mede | Para que serve |
|---|---|---|
| Processador | Programa em C (`nucleo.c`) com dois trabalhos: multiplicação de matrizes pequenas em ponto flutuante e uma cadeia de inteiros com tabela e desvio imprevisível. Roda com 1, 2, o número de núcleos rápidos, um ponto intermediário e todos os núcleos. | Curva de quanto rendem os núcleos juntos; decide quantos trabalhos pesados rodar ao mesmo tempo. |
| Compactação | `zlib` do Python sobre texto, em 1 núcleo e em todos. | Tempo de compactar e de tarefas parecidas. |
| Memória | Leitura, cópia e tríade (`a = b + s×c`) em vetores de 256 MiB, maiores que o cache. | Velocidade da memória vista pelo processador. |
| GPU, cálculo | Programa em Objective-C (`gpu_metal.m`) com Metal: cadeias de multiplicação e soma sem tocar a memória, em precisão simples e meia precisão. | Geração de imagem, transcrição e leitura do prompt pelos modelos de linguagem. |
| GPU, leitura | Produto matriz-vetor sobre um buffer de 1 GiB, lido em fluxo. | É o que limita a velocidade com que um modelo de linguagem gera texto. |
| Limite de memória da GPU | Valor que o Metal informa (`recommendedMaxWorkingSetSize`). | Tamanho máximo de modelo sem mexer no sistema. |
| Disco | Arquivo de 2 GB gravado e lido sem cache do sistema (`F_NOCACHE`), com `F_FULLFSYNC` no fim da gravação. | Cópia de material e carga de modelos. |
| Vídeo | `ffmpeg` exporta 8 segundos de vídeo sintético com ruído, vertical, 1080 × 1920: H.264 e HEVC pelo chip de vídeo (VideoToolbox) e H.264 por software (x264, preset medium). | Tempo de exportação. |
| Rede | `networkQuality`, do macOS, por 12 segundos. | Tempo de envio e de download. Só roda quando a área precisa. |
| Carga longa | Processador em todos os núcleos e GPU juntos por 90 segundos, com a vazão a cada 5 segundos. Só na análise completa. | Quanto o Mac perde de velocidade depois de esquentar. |
| Modelos de IA instalados | mlx-lm, Ollama e mlx-whisper, se existirem: prompt de 2 mil tokens, 200 tokens gerados, 3 repetições depois de um aquecimento. A transcrição usa fala criada na hora com a voz do macOS. | Substitui a estimativa por medição e confere o estimador. Nada é baixado. |

Além dos testes, a skill lê sem alterar: modelo e chip, memória em uso por categoria e por programa, pressão de memória, memória de troca, fonte de energia, modo de energia de agora e o escolhido para tomada e bateria, limite de velocidade por calor, espaço em disco e programas instalados que interessam.

O uso do processador por outros programas é lido antes e depois dos testes e, na análise completa, mais duas vezes no meio do teste de carga longa. Se os outros programas ocupam o equivalente a dois núcleos inteiros (um e meio durante a carga longa, quando a própria skill ocupa todos), a análise avisa que os números são um piso. As leituras depois do começo existem para pegar a exportação ou o render que entra no meio da medição: num teste real, um `ffmpeg` de outro trabalho entrou aos 35 segundos da carga longa e derrubou a vazão do processador em cerca de um quarto por 50 segundos. Os limites são julgamento. Um trabalho curto, que começa e termina entre duas leituras, não é visto.

Os três modos fazem os mesmos testes com o mesmo número de repetições. Muda quais testes entram: o rápido deixa de fora a memória, o processador com todos os núcleos, o HEVC e a exportação por software; o completo acrescenta a carga longa e mais formatos de vídeo. Por isso uma medição rápida pode ser comparada com uma padrão.

Na análise rápida a curva do processador para no ponto intermediário (10 núcleos num chip de 15). Acima dele o rendimento prolonga a inclinação do último trecho medido, e tudo o que usa esse trecho sai como *estimado*, com margem de 20%: o lote de trabalhos no nível Máximo, a sugestão de quantos rodar juntos e o achado sobre os núcleos. Na máquina de referência, na tomada, o prolongamento deu 13,7 vezes um núcleo com 15 em duas medições limpas e de 13,4 a 14,6 em três com outro programa na disputa; o medido na análise padrão e na completa fica em 13,4 (de 12,7 a 14,1 em 18 medições). Na bateria em Pouca Energia, numa medição de cada, o prolongamento deu 12,2 e o medido, 14,1: é o maior erro visto, 16% no tempo.

A análise rápida e a opção `--ia nao` também não medem os modelos de IA. Nesse caso fica gravada só a lista do que está instalado (cerca de um segundo, sem carregar nenhum modelo), para a recomendação não sugerir instalar o que já existe; os tempos continuam vindo da estimativa.

### Repetições e ruído

O número de repetições saiu de dez execuções seguidas na máquina de referência, analisadas no Claude Science (`docs/ciencia/relatorio_medidor_m5pro.md`). Processador e GPU usam 3 repetições, que rendem o mesmo que 5; memória usa 5; disco e vídeo pelo chip usam 3; vídeo por software, 2.

A mesma análise deu, para cada teste, o limiar acima do qual a diferença entre duas medições é mudança real, e não variação. É o limite superior do intervalo de 95%, com uma medição de cada lado. O comando `comparar` usa esses limiares, com duas regras a mais:

- piso de 10%, porque medições do mesmo dia, sem nenhuma mudança, já diferiram de 5% a 9%;
- com várias medições de cada lado, o limiar de cada teste é dividido pela raiz do número de medições, sem passar abaixo do piso.

Compara-se a melhor repetição de cada lado. Ficam fora da comparação os testes que variam demais: ponto flutuante em mais de um núcleo, compactação em todos os núcleos, exportação por software, memória com um núcleo e leitura de memória pela GPU. Este último deu 205 e 255 GB/s em duas medições seguidas, sem mudança nenhuma no Mac.

Na comparação de carga longa não há limiar: é uma medição só de cada lado. A queda dos dois lados é recalculada das séries guardadas, pela mesma regra.

## A máquina de referência

MacBook Pro de 14 polegadas, M5 Pro com 15 núcleos de processador (5 Super e 10 Performance) e 16 de GPU, 24 GB, macOS 27.0.1. Tudo em `dados/calibracao.json` foi medido nela em 25 e 26/11/2026, em dois regimes:

- na tomada, em Alto Desempenho (mediana de 3 medições);
- na bateria, em Pouca Energia (uma medição).

Os testes de carga longa (o cálculo por 90 segundos e por 5 minutos, o lote de compactação e a exportação de 5 minutos de vídeo) foram feitos só na tomada.

Num Mac diferente, a skill usa o que mediu nele. A referência entra em três lugares: nos fatores que vêm do modelo calibrado (modelos de linguagem), nas proporções da queda em carga longa e na barra de comparação do painel.

## Como cada tempo é calculado

**Exportação de vídeo.** Quadros do vídeo divididos pelos quadros por segundo medidos. Em fila, um de cada vez. Exportar vários ao mesmo tempo foi medido na referência: de 1 para 4 exportações simultâneas pelo chip, o total subiu de 219 para 244 quadros por segundo no H.264; por software, não subiu. Daí o conselho de exportar um de cada vez.

**Lotes no processador e compactação.** Tempo de um trabalho sozinho, corrigido pela velocidade de um núcleo, dividido pelo ganho de rodar `k` ao mesmo tempo, lido na curva medida. `k` vem do nível. Em lotes longos entra o ajuste de carga longa, descrito abaixo.

**Texto com modelo local.** Tempo de ler o prompt mais tempo de gerar a resposta. As duas fórmulas e a calibração estão em `docs/ciencia/relatorio_estimador_llm.md`. Em resumo:

```
tempo por token gerado = max(3,3 ms, (pesos ativos + 0,87 × cache de atenção) / banda)
banda                  = leitura da GPU medida neste Mac × 0,912
tempo de ler o prompt  = 17,3 ms + n × 0,0894 ms × bilhões de parâmetros + termo em n²
```

O tempo de leitura do prompt é dividido pela razão entre o cálculo da GPU deste Mac e o da referência. Em chips anteriores ao M5, ou em macOS anterior ao 26.2, ele é multiplicado por 3,5. A Apple publicou ganho de 3,3 a 4,06 vezes para os aceleradores de matrizes do M5; o fator não foi medido aqui.

Para modelos com número publicado, a skill usa o número multiplicado por 0,8 e abre a faixa até o valor cheio (ver "O que não foi verificado"). Para modelos com especialistas (MoE), a conta dos pesos ativos é multiplicada por 0,67 na geração e por 0,54 na leitura.

Quando a análise mede modelos instalados, a skill confere o estimador: dentro de 10%, a previsão dos outros modelos fica como está; fora disso, é multiplicada pela razão encontrada, limitada a ficar entre 0,6 e 1,6.

**Memória de um modelo.** Pesos, mais o cache de atenção do contexto do nível, mais 0,76 GB de folga do programa. Para dizer que cabe, a skill exige mais 1,5 GiB livres.

**Transcrição.** Se o mlx-whisper está instalado, medida. Senão, o número publicado ou o medido na referência (Whisper Large-v3 Turbo: 61,4 vezes o tempo real na tomada), corrigido pelo cálculo da GPU.

**Imagem.** Tempos publicados para o Draw Things num M5 Pro com GPU de 20 núcleos, multiplicados por 0,8 (16 núcleos sobre 20) e pela razão de cálculo da GPU. Não foi medido.

**Disco e rede.** Tamanho dividido pela velocidade medida. No disco a skill avisa que o limite real costuma ser a origem (cartão, HD externo, rede).

### Carga longa

Os testes duram poucos segundos, com o Mac frio. Num trabalho de minutos o processador esquenta e rende menos. Quanto ele perde depende do trabalho: quanto mais os núcleos ficam ocupados por inteiro, mais calor.

**Como a queda é medida.** Queda = 1 − (média das quatro últimas janelas do teste de 90 segundos) ÷ (maior velocidade vista com o Mac frio, entre o teste curto de todos os núcleos e as duas primeiras janelas do teste longo). O teste curto entra na conta porque o teste longo roda depois dos outros, com o Mac já morno: medida só dentro do teste longo, a mesma máquina deu 16% numa análise e 27% em outra.

**O que a referência mostrou.** Queda do processador depois de esquentar, contra a velocidade com o Mac frio:

| Trabalho | Duração | 15 núcleos | 12 núcleos | 5 núcleos |
|---|---|---|---|---|
| Teste de cálculo com a GPU junto (o teste da skill) | 90 s | 30% | | |
| Teste de cálculo com a GPU junto | 5 min | 25% | | |
| Teste de cálculo, só o processador | 5 min | 25% | | |
| Teste de cálculo, só o processador | 90 s | 20% | 16% | 9% |
| Lote real: processos compactando texto | 130 s | 16% | 10% | |
| Exportação real por software (x264) | 107 s | 8% | | |

Nos dois testes de 5 minutos a velocidade parou de cair antes do segundo minuto e ficou estável até o fim. O teste de 90 segundos com a GPU junto termina abaixo do regime, porque o calor chega antes de as ventoinhas o alcançarem; serve de pior caso. A GPU perdeu de 1% a 3% em todos.

**Lotes e compactação.** São as tarefas que ocupam os núcleos por inteiro, e as únicas que recebem o ajuste. A skill mede em cada Mac a queda do teste de 90 segundos e tira dela três números, pelas proporções da referência:

- valor central: dois terços da queda do teste (20 sobre 30), o meio entre o lote de compactação e o teste de cálculo em regime;
- piso da faixa: 53% da queda do teste (16 sobre 30), o lote de compactação;
- teto da faixa: a queda do teste inteira.

Os três encolhem com menos núcleos ocupados: 0,7 da queda com quatro quintos deles, 0,45 com um terço, zero com um só. A velocidade cai em linha reta nos primeiros 40 segundos e fica no patamar. Um lote de 20 segundos quase não muda; um de 10 minutos com todos os núcleos leva perto de 25% a mais. Se o ajuste é menor que metade da margem da previsão, o número medido fica como está. Quando o ajuste entra, a origem passa de medido para estimado.

**Exportação por software.** Não recebe o ajuste. Numa exportação real de 300 segundos de vídeo (9.000 quadros), a conta pelo teste curto dava 102,6 segundos e a exportação levou 107,2: 4,5% a mais, dentro da margem de 15%. O x264 não ocupa os núcleos por inteiro e esquenta menos.

**De onde vem a queda.** Da análise completa deste Mac. Sem ela, da referência, e só quando o Mac é do mesmo modelo (chip, núcleos e tela de 14 polegadas) e está na tomada em Alto Desempenho. Fora disso a previsão sai sem o ajuste e avisa. Se outro programa usou o processador durante o teste, a queda medida não entra. O tempo no outro modo de energia é calculado sem o ajuste.

Na geração de imagem, que é da GPU, só o teto cresce, e só quando a GPU caiu 5% ou mais no teste deste Mac.

### Margens

| Tipo de previsão | Margem | De onde vem |
|---|---|---|
| Vídeo pelo chip | 6% | variação entre medições |
| Vídeo por software | 15% | variação entre medições |
| Transcrição medida | 10% | julgamento |
| Disco | 10% | variação entre medições |
| Trabalhos em paralelo | 15% | julgamento |
| Trabalhos em paralelo além do último ponto medido (análise rápida) | 20% | maior erro visto: 16%, em Pouca Energia |
| Rede | 30% | julgamento |
| Carga de modelo | 50% | julgamento |
| Número publicado | 25% | julgamento |
| Modelos de linguagem | tabela do relatório do estimador | validação no Science |

## Energia

Na referência, a bateria com Pouca Energia rendeu, em relação à tomada com Alto Desempenho:

| Teste | Fração da velocidade |
|---|---|
| Processador, 1 núcleo | 62% |
| Processador, todos os núcleos | 64% |
| Compactação, todos os núcleos | 43% |
| GPU, cálculo | 61% |
| GPU, leitura de memória | 95% |
| Disco, gravação e leitura | 84% e 98% |
| Vídeo pelo chip | 93% |
| Vídeo por software | 40% |
| Modelo de linguagem, geração | 60% |
| Modelo de linguagem, leitura do prompt | 47% |
| Transcrição | 72% |

Cada tempo do painel mostra também o outro modo de energia. Se existe uma medição deste mesmo Mac no outro modo, feita nos últimos 90 dias, o número vem dela. Se não, vem das frações acima, com a faixa alargada.

## Os níveis

| | Leve | Equilibrado | Desempenho | Máximo |
|---|---|---|---|---|
| Memória para IA local | 25% | 50% | 70% | toda, menos a reserva do sistema |
| Contexto | 8 mil tokens | 16 mil | 32 mil | 32 mil |
| Trabalhos pesados juntos | metade dos núcleos rápidos | os núcleos rápidos | os núcleos equivalentes | todos |
| Agentes do Claude | 2 | 4 | 8 | 16 |
| Energia na tomada | como está | como está | Alto Desempenho | Alto Desempenho |
| Energia na bateria | Pouca Energia | Automático | Automático | Alto Desempenho |

Nos três primeiros níveis a memória para IA local nunca passa do teto da GPU menos 1 GiB. Os agentes ainda são limitados pela memória livre e pelo teto de 20 do Claude Code; na área de pesquisa a base dobra, porque agentes de pesquisa esperam pela rede. O modelo local de cada nível é o de melhor qualidade do catálogo que cabe na memória do nível e passa da velocidade mínima da área. O cache de atenção fica em 8 bits em todos os níveis.

**O recomendado.** O teto é Desempenho: Máximo nunca é automático, porque mexe em ajustes do sistema. O teto desce para Equilibrado na bateria, com pouca memória livre ou com o processador limitado por calor, e para Leve com bateria em 20% ou menos ou com pressão de memória crítica. Nas áreas em que a IA local faz parte do trabalho, o nível desce até o modelo caber na memória livre de agora.

## O que a skill altera

`aplicar` grava só dois tipos de coisa: variáveis na chave `env` do `settings.json` do Claude Code e, se o Ollama existir, variáveis com `launchctl setenv`. O `settings.json` ganha uma cópia de segurança antes de cada gravação, em `~/.calibrar-mac/backups/`. O que foi mudado e o valor anterior ficam em `~/.calibrar-mac/aplicado.json`. `desfazer` devolve só essas chaves, e só as que ninguém alterou depois.

Modo de energia, limite de memória da GPU, instalação de modelos e ajustes dentro de outros programas nunca são executados: aparecem como instrução, com o comando de desfazer.

## O que sai do computador

Nada. A única etapa que usa a rede é a de rede, que chama o `networkQuality` do macOS. O painel não carrega nada de fora. Os arquivos de medição guardam os caminhos sem a pasta pessoal, para poderem ser compartilhados.

## O que não foi verificado

- **Uma máquina só.** A calibração inteira vem de um MacBook Pro M5 Pro de 24 GB. Em outros Macs a skill mede o que pode e avisa onde a previsão depende da referência.
- **Nenhum modelo acima de 2,26 GB foi medido.** As previsões para modelos de 5 a 20 GB são extrapolação, com margem de −10% a +30%.
- **Números publicados e esta máquina.** Para os dois modelos densos com número publicado, as publicações ficam 20% e 30% acima do que o modelo calibrado prevê. A causa não foi estabelecida. A Apple anuncia 307 GB/s de banda nas duas versões do M5 Pro (16 e 20 núcleos de GPU), e a máquina de referência, de 16, leu 244 pela GPU. Uma hipótese é que a leitura dependa dos núcleos da GPU (244 × 20/16 = 305). Não havia um Mac de 20 núcleos para medir. Por isso o fator de 0,8 e a faixa até o valor cheio.
- **Modelos com especialistas.** Os fatores de 0,67 e 0,54 vêm de poucos números publicados, não conferidos.
- **Modo Automático.** Não foi medido: trocar o modo de energia pede senha. A skill o trata como igual ao Alto Desempenho em tarefas curtas e diz isso no painel.
- **Ganho do Alto Desempenho.** Não foi medido. A análise completa, antes e depois da troca, mede.
- **Cache de atenção em 8 bits.** O efeito na velocidade não foi medido. A conta de memória usa 8 bits; a de tempo, 16.
- **Exportação pelo chip na bateria.** Numa segunda medição na bateria, o H.264 pelo chip caiu para 57 quadros por segundo nas três repetições (26% da tomada), contra 202 na primeira. A causa não foi encontrada; a faixa dessa previsão é larga por isso.
- **Memória por agente do Claude.** A conta soma 0,7 GiB de ferramentas ao que cada sessão ocupou (0,25 GiB na referência). É suposição.
- **Variáveis de busca na web do Claude Code.** Estão na documentação; o efeito dentro do T3 Code não foi testado.
- **Imagem e vídeo por IA.** Só números publicados.
- **Carga longa.** Um Mac só, com uma rodada de cada teste. As proporções entre o teste de 90 segundos e um lote real, e entre números de núcleos, podem ser outras em outro Mac; num Mac sem ventoinha a velocidade pode continuar caindo depois dos 90 segundos. O lote real medido foi de compactação; um render ou uma compilação podem esquentar mais ou menos, e a faixa da previsão existe por isso. Em Pouca Energia e no modo Automático a queda não foi medida: nesses modos o ajuste só entra se a análise completa foi feita neles, e a previsão para o outro modo de energia sai sem ajuste.
- **Ollama.** A máquina de referência não tem o Ollama. A medição dos modelos dele e as variáveis que o `aplicar` define com `launchctl` foram escritas pela documentação e não rodaram de verdade; só a leitura da lista de modelos foi exercitada, com dados de teste.
- **Avisos.** O aviso de outro programa no meio da carga longa foi testado isolado, com um concorrente de mentira, e não por dentro de uma análise completa inteira. O aviso de primeiro acesso foi testado numa pasta de configuração de teste, não numa sessão real do Claude Code.
- **Chips depois do M5.** A skill supõe que mantêm os aceleradores de matrizes.

## Para adaptar

- `dados/areas.json`: áreas, tarefas e quais ajustes entram em cada uma.
- `dados/calibracao.json`: a régua. Para recalibrar em outra máquina, troque `referencia` e `carga_longa` pelos valores medidos nela.
- `dados/referencias.json`: catálogo de modelos e números publicados, cada um com a fonte e a situação (publicado, conferido, calculado ou corrigido). Depois de mexer nele, rode `python3 scripts/gerar_fontes.py` para refazer `docs/FONTES.md`.
- `instalar.sh`: copia a skill para a pasta de skills do Claude Code de outro Mac. `./instalar.sh --aviso` também liga o aviso de primeiro acesso; `./instalar.sh --remover` desfaz.
