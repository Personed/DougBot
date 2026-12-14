# Fontes

De onde veio cada número que a skill usa sem ter medido. Este arquivo é gerado de `dados/referencias.json` por `scripts/gerar_fontes.py`; para corrigir um número, corrija o catálogo e gere de novo.

A base é a pesquisa profunda "M5 Pro AI Optimization Playbook", de novembro de 2026. Antes de entrar na skill, cada número dela foi conferido onde dava: no repositório público do modelo, na página do fabricante ou numa medição deste projeto. O que não fechou foi corrigido, e a correção está descrita abaixo.

## O que significa a situação de cada número

- **publicado**: número publicado por terceiros e citado na pesquisa. Não foi conferido de forma independente.
- **conferido**: número publicado e conferido numa segunda fonte ou numa medição deste projeto.
- **calculado**: a pesquisa admite que o número é conta, e não medição.
- **corrigido**: o número da pesquisa estava errado ou incoerente e foi corrigido; o campo 'observacao' explica.

## Modelos de linguagem

| Modelo | Formato | Pesos (GB) | Tokens por segundo publicados | Situação | Fontes |
|---|---|---|---|---|---|
| Qwen3 0.6B | MLX 4 bits | 0,34 | – | conferido | medição deste projeto; Hugging Face (mlx-community) |
| Qwen3 1.7B | MLX 4 bits | 0,97 | – | conferido | medição deste projeto; Hugging Face (mlx-community) |
| Qwen3 4B | MLX 4 bits | 2,26 | – | conferido | medição deste projeto; Hugging Face (mlx-community) |
| Qwen3 8B | MLX 4 bits | 4,61 | – | calculado | Hugging Face (mlx-community) |
| Qwen3.5 9B | MLX 4 bits | 5,95 | 44,0 | corrigido | LlamaPerf; Hugging Face (mlx-community); biblioteca do Ollama |
| gpt-oss-20b | MXFP4, com especialistas | 12,1 | 66 a 80 | corrigido | Graham Miranda; Apple Machine Learning Research; ModelVRAM; Hugging Face (mlx-community); biblioteca do Ollama; OpenAI |
| Qwen3.6 27B | MLX 4 bits | 16,05 | 17,8 | corrigido | Graham Miranda; LlamaPerf; PromptZone; Hugging Face (mlx-community); biblioteca do Ollama |
| Qwen3 30B-A3B | MLX 4 bits, com especialistas | 17,17 | 98,2 | publicado | LlamaPerf; Apple Machine Learning Research; Hugging Face (mlx-community); biblioteca do Ollama |
| Qwen3.5 35B-A3B | MLX 4 bits, com especialistas | 20,39 | 55 a 70 | publicado | Graham Miranda; Blog do Ollama; Hugging Face (mlx-community); biblioteca do Ollama |
| Llama 3.3 70B | MLX 4 bits | 39,69 | – | calculado | MLX.app; Graham Miranda; Hugging Face (mlx-community) |
| GLM-4.5 Air (106B-A12B) | MLX 3 bits, com especialistas | 46,79 | 30 | corrigido | Graham Miranda; Hugging Face (mlx-community) |

Os tokens por segundo publicados são de Macs M5 Pro de 48 e 64 GB. A skill não os usa direto: ver "Números publicados e esta máquina", abaixo.

## O que foi corrigido em relação à pesquisa original

- **Qwen3.5 9B.** A pesquisa chama este modelo de 'DeepSeek V4 Flash 9B'. O DeepSeek V4 Flash oficial tem 151 GB em 4 bits e não cabe em nenhum M5 Pro; o que existe com 9 bilhões de parâmetros é o Qwen3.5 9B e versões dele treinadas para imitar o DeepSeek. A pesquisa dá 5,1 GB; o arquivo real em 4 bits tem 5,95 GB. Os 44 tokens por segundo publicados são dessa versão derivada.
- **gpt-oss-20b.** A pesquisa informa cerca de 5,1 bilhões de parâmetros ativos. Na ficha da OpenAI, 5,1 bilhões é do gpt-oss-120b; o gpt-oss-20b tem 3,6 bilhões ativos de 20,9 bilhões, com 4 de 32 especialistas por token (conferido em 2026-11-25). O arquivo MLX tem 12,1 GB (11,2 GB na versão Q4); no Ollama o download é de 14 GB.
- **Qwen3.6 27B.** Os 36 tokens por segundo citados na pesquisa só aparecem com um segundo modelo auxiliar (DFlash2). Sem ele, o número publicado é 17,8. A pesquisa dá 15,2 GB de pesos; o arquivo real tem 16,05 GB.
- **Qwen3.5 35B-A3B.** A pesquisa dá 19,7 GB de pesos; o arquivo real em 4 bits tem 20,39 GB.
- **Llama 3.3 70B.** A pesquisa cita 7 a 12 tokens por segundo, mas o próprio texto calcula um teto de 7,8 e admite que o número é conta. A skill ignora o valor publicado e usa a própria estimativa.
- **GLM-4.5 Air (106B-A12B).** A pesquisa chama este modelo de 'GLM-4.6 Air'. Não existe modelo oficial com esse nome; o de 106 bilhões de parâmetros com 12 bilhões ativos é o GLM-4.5 Air. A pesquisa dá 40 a 44 GB de memória, mas o arquivo em 3 bits tem 46,8 GB (60,1 GB em 4 bits).
- **Limite de memória da GPU.** A pesquisa afirma que um M5 Pro de 24 GB libera perto de 16 GB para a GPU. Neste projeto a API Metal informou 17,76 GiB (19,07 GB) no macOS 27.0.1, e o MLX leu o mesmo valor. A skill sempre lê o limite real da máquina.

## Transcrição

| Motor | Vezes o tempo real | Memória (GB) | Situação | Observação |
|---|---|---|---|---|
| Parakeet TDT v3 | 117,4 | 0,9 | publicado | O mais rápido dos publicados. Cobre 25 línguas europeias, entre elas o português. |
| Whisper Large-v3 Turbo (mlx-whisper) | 61,4 | 1,6 | conferido | Medido neste projeto com 156 segundos de fala sintética em português, na tomada. Na bateria com Pouca Energia: 44,2 vezes o tempo real. |
| Qwen3-ASR 1.7B (MLX, 5 bits) | 36,4 | 1,92 | publicado | Taxa de erro de 1,32% no teste publicado. |
| WhisperKit Large-v3 Turbo | 11,9 | – | publicado | Taxa de erro de 1,71% no teste publicado. |

## Imagem e vídeo por IA

- **SDXL 1024x1024 no Draw Things**: de 5 a 10 segundos por imagem (publicado). A pesquisa diz 'segundos de um dígito' num M5 Pro com GPU de 20 núcleos.
- **FLUX.1 schnell (4 passos) no Draw Things**: de 12 a 20 segundos por imagem (publicado). A pesquisa diz 'menos de 20 segundos' num M5 Pro com GPU de 20 núcleos.
- **Vídeo por IA** (publicado): Vídeo por IA no próprio Mac só é prático com modelos destilados em 480p e clipes de 2 a 5 segundos, com minutos de espera por clipe. Para 720p ou 1080p, o caminho é a nuvem.

## Outros números

- **Aceleradores de matrizes do M5.** Do M5 em diante, cada núcleo da GPU tem um acelerador de matrizes. O MLX só usa esses aceleradores no macOS 26.2 ou mais novo. A Apple publicou ganho de 3,3 a 4,06 vezes na leitura do prompt e de 3,7 a 3,8 vezes na geração de imagem, contra a geração M4.
- **Cache de atenção.** O cache de atenção em 8 bits (q8_0) ocupa 53% do tamanho em 16 bits; em 4 bits (q4_0), 28%. São 8,5 e 4,5 bits por valor contra 16.
- **Ollama.** Variáveis que ligam a atenção rápida e o cache de atenção em 8 bits no Ollama, e mantêm o modelo carregado por 15 minutos.
- **Calor.** Em carga longa, o MacBook Pro de 14 polegadas com M5 Pro perde desempenho antes do de 16 polegadas.
- **Banda de memória anunciada.** Banda de memória anunciada pela Apple, em GB/s. Serve de comparação e de reserva quando a GPU não pôde ser medida; a skill prefere a banda medida. Nos chips Max existem duas versões com bandas diferentes; a tabela traz a maior. No M5 Pro a Apple anuncia 307 nas duas versões (16 e 20 núcleos de GPU); a máquina de referência, de 16, leu 244 pela GPU, 80% do anunciado. No M6 a Apple anuncia 153 com 16 GB e 170 com 24 ou 32 GB; a tabela traz o menor.

## Números publicados e esta máquina

Os dois modelos densos que têm número publicado para o M5 Pro (Qwen3.5 9B e Qwen3.6 27B) aparecem 20% e 30% mais rápidos nas publicações do que o modelo calibrado neste projeto prevê para a máquina de referência, usando o tamanho real dos arquivos. O número do 27B exige ler 274 GB por segundo, mais do que a GPU desta máquina leu em qualquer medição (254 no melhor caso; 244 em repouso) e menos que os 307 anunciados pela Apple. A causa não foi estabelecida. A página de especificações da Apple traz os mesmos 307 GB/s para as duas versões do M5 Pro (15 núcleos de CPU com 16 de GPU e 18 com 20; conferido em 2026-11-25), então a banda anunciada não explica a diferença. Uma hipótese é que a leitura seja limitada pelos núcleos da GPU, e não pela memória: 244 x 20/16 dá 305, perto do anunciado, e os Macs de 48 e 64 GB das publicações costumam ter a GPU de 20 núcleos. Não havia um Mac assim para medir. Por isso a skill multiplica os números publicados por 0,8 antes de usá-los, corrige pela banda medida em cada Mac e abre a faixa até o valor publicado cheio.

## Conferido em páginas oficiais em 25/11/2026

- **Banda de memória do M5 Pro.** A página de especificações do MacBook Pro traz "307GB/s memory bandwidth" para o M5 Pro de 15 núcleos de CPU e 16 de GPU (14 polegadas) e para o de 18 e 20 (16 polegadas).
- **Modos de energia.** A página de suporte da Apple, publicada em 05/11/2026, lista o Alto Desempenho para MacBook Pro de 2024 em diante com chip Pro ou Max, Mac mini de 2024 em diante com chip Pro, Mac Studio de 2026 e MacBook Pro de 2021 a 2023 com chip Max. Diz que o modo permite que as ventoinhas girem mais rápido e que o resfriamento extra pode permitir mais desempenho em trabalhos muito intensos; que o padrão é o Automático; e que, no MacBook Pro de 14 polegadas com M4 ou M5 Pro, o carregador de 96 W é recomendado para usar o Alto Desempenho carregando. Tradução livre.
- **gpt-oss-20b.** A ficha da OpenAI dá 20,9 bilhões de parâmetros, 3,6 bilhões ativos por token e 32 especialistas com 4 ativos.

## Variáveis do Claude Code

`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION` e `CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR` vêm da documentação do Claude Code, lida em novembro de 2026. Os padrões informados são 20 subagentes simultâneos e 200 buscas na web por sessão. O ajuste de buscas da área de pesquisa veio da segunda pesquisa usada no projeto, "Pesquisa profunda no Claude versus Perplexity", de 22/11/2026.

## Lista de fontes

- Apple Machine Learning Research: Exploring LLMs with MLX and the Neural Accelerators in the M5 GPU: <https://machinelearning.apple.com/research/exploring-llms-mlx-m5>
- Apple Newsroom: MacBook Pro com M5 Pro e M5 Max (março de 2026): <https://www.apple.com/newsroom/2026/03/apple-introduces-macbook-pro-with-all-new-m5-pro-and-m5-max/>
- Graham Miranda: MacBook Pro M5 Pro 64GB Local AI Guide: <https://tech.grahammiranda.com/macbook-pro-m5-pro-64gb-local-ai-guide/>
- LlamaPerf: relatos de M5 Pro 64 GB: <https://llamaperf.com/gpu/m5-pro-64gb/reports>
- LlamaPerf: M5 Pro 48 GB: <https://llamaperf.com/gpu/m5-pro-48gb>
- MLX.app: chip M5 Pro: <https://mlx.app/learn/chip/m5-pro>
- ModelVRAM: M5 Pro 24 GB: <https://modelvram.com/llm-vram-calculator/gpu/m5-pro-mac-24gb/>
- PromptZone: Run local LLMs on Mac in 2026: <https://www.promptzone.com/lukas_tanaka/run-local-llms-on-mac-in-2026-lm-studio-ollama-and-mlx-guide-3f2d>
- Blog do Ollama: MLX: <https://ollama.com/blog/mlx>
- Axiomi: KV cache quantization: <https://axiomi.si/guides/kv-cache-quantization>
- Soniqo: benchmarks de fala: <https://soniqo.audio/benchmarks>
- Draw Things: <https://drawthings.ai/downloads/>
- Notebookcheck: análise do M5 Pro e do M5 Max: <https://www.notebookcheck.net/Apple-M5-Pro-M5-Max-CPU-Analysis-M5-Max-is-not-much-faster-than-the-M4-Max.1246054.0.html>
- Medição deste projeto num MacBook Pro M5 Pro de 14 polegadas, 24 GB, macOS 27.0.1, em 2026-11-25
- Hugging Face, organização mlx-community: tamanho dos arquivos e config.json de cada modelo, lidos em 2026-11-25: <https://huggingface.co/mlx-community>
- Biblioteca do Ollama: etiquetas conferidas em 2026-11-25: <https://ollama.com/library>
- Apple: especificações técnicas do MacBook Pro (lida em 25/11/2026): <https://www.apple.com/macbook-pro/specs/>
- Apple Suporte: sobre os modos de energia do Mac (publicada em 05/11/2026): <https://support.apple.com/101613>
- OpenAI: ficha dos modelos gpt-oss-120b e gpt-oss-20b: <https://arxiv.org/abs/2508.10925>
