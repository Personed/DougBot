# Estimador de velocidade de modelos de linguagem: calibração

Análise feita no Claude Science em 25/11/2026, com dados medidos neste projeto. É a base das chaves `geracao`, `leitura_prompt` e `memoria_modelo` de `dados/calibracao.json`. Os parâmetros completos estão em `estimador_llm_calibrado.json`; o erro de cada célula medida, em `residuos_por_celula.csv`.

## O que foi medido

- Máquina: MacBook Pro de 14 polegadas, M5 Pro (15 núcleos de CPU, 16 de GPU), 24 GB, macOS 27.0.1.
- Programa: mlx-lm 0.32.2.
- Modelos: Qwen3 de 0,6, 1,7 e 4 bilhões de parâmetros, todos em 4 bits.
- Prompts de 620 a 29 mil tokens, 200 tokens gerados por repetição, 2 ou 3 repetições.
- Dois regimes: na tomada em Alto Desempenho e na bateria em Pouca Energia.
- Total: 20 células (modelo, regime, tamanho do prompt) e 59 linhas.

Unidades: GB decimal, segundos, GB por segundo.

## Geração de texto

```
tempo por token = k_regime × max(piso, (pesos_ativos + c_kv × kv) / banda)
kv              = (tokens do prompt + tokens gerados / 2) × bytes de cache por token
```

A cada token o modelo relê os pesos e o cache de atenção que já existe. Por isso a velocidade cai com o contexto: o modelo de 0,6 bilhão passou de 309 tokens por segundo com 620 tokens de prompt para 69 com 29 mil.

| Parâmetro | Valor | Intervalo de 95% |
|---|---|---|
| Banda efetiva | 222,7 GB/s | 217,2 a 230,6 |
| Custo do cache (`c_kv`) | 0,87 | 0,81 a 0,94 |
| Piso por token | 3,3 ms | 3,2 a 4,7 |
| `k_regime` na bateria com Pouca Energia | 1,67 | 1,56 a 1,76 |

O `k_regime` de 1,67 equivale a gerar a 60% da velocidade da tomada (57% a 64%).

Duas formas foram comparadas. A do máximo, acima, ficou com erro quadrático médio de 2,5%. A aditiva (piso somado ao tempo de leitura) ficou com 6,5%. Uma forma intermediária não pôde ser distinguida da do máximo com estes dados.

Validação deixando um modelo de fora do ajuste:

| Modelo deixado de fora | Erro nas células dele |
|---|---|
| 4B | de −5,4% a +2,1% |
| 1,7B | de −1,0% a +0,7% |
| 0,6B | até +77% |

O erro grande no 0,6B tem causa conhecida: o piso só é identificado por duas células, as do modelo menor com prompt curto. Sem ele, o ajuste não tem de onde tirar o piso. Para modelos de 1 GB ou mais, o piso quase não entra na conta.

Um ajuste independente, feito fora do Science com os mesmos dados, chegou a 222,8 GB/s de banda, 0,86 de custo do cache e 61% na Pouca Energia.

## Leitura do prompt

```
tempo = k_regime × (c0 + n × a × P + q × n² × L × H × d)
```

`n` é o número de tokens do prompt; `P`, os parâmetros sem a tabela de vocabulário; `L × H × d`, camadas vezes cabeças vezes dimensão de cada cabeça (57.344 no Qwen3 de 0,6 bilhão, usado como unidade).

| Parâmetro | Valor | Intervalo de 95% |
|---|---|---|
| `a` | 0,0894 ms por token, por bilhão de parâmetros | 0,0848 a 0,0933 |
| `q` | 6,03 × 10⁻⁶ ms por token ao quadrado, na unidade de atenção | 5,73 a 6,71 × 10⁻⁶ |
| `c0` (custo fixo) | 17,3 ms | 12,9 a 26,7 |
| `k_regime` na bateria com Pouca Energia | 2,13 | 1,90 a 2,38 |

Sem o custo fixo o modelo foi rejeitado: erro quadrático médio de 12,5%. O termo em `n²` é o que faz um prompt de 29 mil tokens ser lido mais devagar, por token, que um de 2 mil.

Na Pouca Energia a leitura do prompt cai mais que a geração: fica em 47% da velocidade da tomada (42% a 53%), com erro por célula de −24,5% a +29,3%.

## Memória

```
pico = pesos + c_m × (tokens do prompt + tokens gerados) × bytes de cache por token + folga
```

O ajuste deu `c_m` de 0,94 e folga de 0,72 GB, com erro de −0,10 a +0,10 GB. A skill usa a versão conservadora, `c_m` de 1,0 e folga de 0,76 GB, que nunca previu menos que o medido nas 12 configurações e previu até 0,28 GB a mais. O pico não mudou com o regime de energia.

## Modelos com especialistas (MoE)

Nenhum foi medido. Os números publicados ficam abaixo do que a conta dos pesos ativos prevê, e o Science tirou daí dois fatores de correção:

- geração: 0,67 (de 0,44 a 0,87), a partir de 4 números publicados e não conferidos;
- leitura do prompt: 0,54 (de 0,47 a 0,76), a partir de 2 números publicados.

São os números mais frágeis do estimador.

## Margens que a skill mostra

Quanto a velocidade real pode ficar abaixo e acima da prevista:

| Caso | Margem |
|---|---|
| Geração, modelo denso com pesos entre 0,34 e 2,26 GB | −7% a +7% |
| Geração, denso até 5 GB | −10% a +15% |
| Geração, denso acima de 5 GB | −10% a +30% |
| Geração, na bateria (dentro da amostra) | −6% a +9% |
| Geração, MoE | −35% a +30% |
| Leitura do prompt, denso dentro da amostra | −9% a +8% |
| Leitura do prompt, denso fora da amostra | −20% a +30% |
| Leitura do prompt, na bateria | −30% a +35% |
| Leitura do prompt, MoE | −15% a +40% |

Acima de 2,26 GB nada foi medido. A margem de +30% nos modelos grandes vem do único número publicado alto e do teto físico de 307 GB/s.

## Outros achados

- A banda ajustada (223 GB/s) ficou de 7% a 10% abaixo do que o teste de leitura da GPU mede nesta máquina (244 GB/s em repouso). A skill aplica essa razão, 0,912, à leitura medida em cada Mac.
- Na bateria com Pouca Energia a leitura da GPU quase não cai (233 GB/s), mas a banda efetiva do modelo cai para perto de 134 GB/s. O que acompanha a queda de 60% é o teste de cálculo da GPU em meia precisão, e não o de leitura.
- A leitura do prompt usa cerca de 20 trilhões de contas por segundo, o dobro do que o teste de cálculo em meia precisão mede.
- Os 17,8 tokens por segundo publicados para o Qwen3.6 27B exigem ler 274 GB/s: mais do que qualquer medição desta máquina e menos que os 307 anunciados.
- Dois números da pesquisa original não fecham com a conta. "36 tokens por segundo" no modelo de 27 bilhões só aparece com um modelo auxiliar de decodificação especulativa. "12 tokens por segundo" no Llama 3.3 70B passa do teto: a 307 GB/s o máximo é 7,8.

## Ressalvas sobre os dados

- As linhas do modelo de 0,6 bilhão na bateria com prompt de 2.415 tokens parecem digitadas à mão, e não copiadas da saída do programa.
- A célula do 1,7B na bateria com 29 mil tokens tem 2 repetições.
- A leitura do prompt do 1,7B na bateria com 620 tokens saiu anormalmente lenta.
- O 4B com 2.920 tokens variou de 78 a 89 tokens por segundo entre repetições.

## Limites

Uma família de modelos, um programa (MLX) e uma máquina. Nenhum modelo acima de 2,26 GB foi medido. A escala do piso com o número de camadas não foi testada. O efeito do cache de atenção em 8 bits na velocidade não foi medido: a skill usa 8 bits para a conta de memória e 16 bits para a conta de tempo.

A tabela `previsao_modelos_publicados.csv` foi gerada com os nomes e os tamanhos da pesquisa original (`deepseek-v4-flash-9b`, `glm-4.6-air`). O catálogo da skill usa os nomes e os tamanhos reais dos arquivos (`dados/referencias.json`), e por isso as previsões do painel diferem um pouco das da tabela.

## Como a skill corrige isto em cada Mac

Quando há modelos instalados e a análise os mede, a skill compara o medido com o previsto. Dentro de 10% a previsão dos outros modelos fica como está. Fora disso ela é multiplicada pela razão encontrada, limitada a ficar entre 0,6 e 1,6. Na medição de referência as razões foram 0,998 na geração e 1,035 na leitura do prompt.
