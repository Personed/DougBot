# Medidor de desempenho — MacBook Pro M5 Pro (15 CPU / 16 GPU / 24 GB): análise de ruído e protocolo

**Dados medidos nesta máquina:** 10 execuções seguidas (18:12:44–18:18:46, uma sessão), 26 testes, 2–5 repetições por teste e execução (910 valores). Máquina em uso (DaVinci Resolve, navegador), memória usada 16,93–19,06 GiB, carga média antes 7,19–17,37, estado térmico "normal" em todas, swap 1,80–1,82 GiB.
**Método:** CV na escala log (DP de ln(valor)). CV dentro = DP agrupado dentro das execuções. CV entre = DP, entre as 10 execuções, de uma estatística por execução (máximo ou mediana das repetições); IC95 por bootstrap BCa (20 000 reamostras das execuções) e, como limite conservador, o superior do IC χ² (gl = 9). Limiar 1×1 = 1,96·√2·CV entre (diferença que uma execução de cada lado declara real com α = 5 % bilateral). MDD com poder de 80 % = (1,96+0,84)·√2·CV. n por lado = ⌈2·(1,96+0,84)²·CV²/ln(1+δ)²⌉, comparando médias dos ln dos máximos por execução. Tendências: Spearman, correção de Benjamini–Hochberg sobre 26 testes.

## Tabela-resumo (ordenada pelo limiar 1×1; estatística por execução = máximo das repetições)
| teste | unid. | reps | mediana | melhor | CV dentro % | CV entre % (máx/exec) [IC95 BCa] {χ² sup.} | CV entre % (mediana/exec) | limiar 1×1, α=5 % [faixa BCa] {χ² sup.} | n/lado p/ 5 % (pt–cons.) | n/lado p/ 10 % (pt–cons.) | ação |
|---|---|---|---|---|---|---|---|---|---|---|---|
| cpu_inteiro_2threads | Miter/s | 3 | 625,8 | 630,2 | 1,91 | 0,37 [0,29–0,48] {0,68} | 1,65 | 1,0 [0,8–1,3] {1,9} | 1–1 | 1–1 | manter |
| disco_leitura | MB/s | 2 | 11255 | 11509 | 1,09 | 0,77 [0,50–1,21] {1,41} | 0,72 | 2,2 [1,4–3,4] {4,0} | 1–2 | 1–1 | manter |
| cpu_inteiro_10threads | Miter/s | 3 | 2981 | 3041 | 0,70 | 0,99 [0,86–1,10] {1,81} | 1,29 | 2,8 [2,4–3,1] {5,2} | 1–3 | 1–1 | manter |
| video_h264_hardware | quadros/s | 2 | 218,0 | 222,4 | 1,40 | 1,13 [0,86–1,43] {2,06} | 1,28 | 3,2 [2,4–4,1] {5,9} | 1–3 | 1–1 | manter |
| disco_escrita | MB/s | 2 | 9772 | 10055 | 5,74 | 1,85 [0,83–3,06] {3,38} | 3,68 | 5,3 [2,3–8,8] {9,8} | 3–8 | 1–2 | manter (+1 repetição) |
| cpu_inteiro_1threads | Miter/s | 3 | 313,8 | 328,9 | 1,75 | 1,94 [0,47–2,54] {3,54} | 2,05 | 5,5 [1,3–7,3] {10,3} | 3–9 | 1–3 | manter |
| cpu_inteiro_5threads | Miter/s | 3 | 1516 | 1549 | 1,16 | 1,94 [1,61–2,32] {3,54} | 2,11 | 5,5 [4,6–6,6] {10,3} | 3–9 | 1–3 | manter |
| gpu_calculo_f32 | GFLOPS | 5 | 5785 | 5828 | 0,99 | 2,01 [0,26–3,34] {3,66} | 2,20 | 5,7 [0,7–9,7] {10,7} | 3–9 | 1–3 | manter |
| gpu_calculo_f16 | GFLOPS | 5 | 10019 | 10144 | 1,06 | 2,02 [0,29–3,35] {3,68} | 2,06 | 5,8 [0,8–9,7] {10,8} | 3–9 | 1–3 | manter |
| cpu_compactacao_1thread | MB/s | 3 | 47,4 | 48,2 | 2,46 | 2,11 [1,08–3,35] {3,85} | 3,51 | 6,0 [3,1–9,7] {11,3} | 3–10 | 1–3 | manter |
| video_hevc_hardware | quadros/s | 2 | 324,7 | 332,1 | 3,04 | 2,48 [1,78–3,08] {4,53} | 3,50 | 7,1 [5,0–8,9] {13,4} | 5–14 | 2–4 | mais repetições |
| memoria_copia_todos | GB/s | 5 | 263,4 | 270,6 | 1,78 | 2,97 [2,35–3,61] {5,43} | 3,37 | 8,6 [6,7–10,5] {16,2} | 6–20 | 2–6 | mais duração ou execuções |
| memoria_triade_todos | GB/s | 5 | 255,2 | 261,9 | 2,75 | 3,41 [2,66–4,04] {6,23} | 4,36 | 9,9 [7,7–11,9] {18,8} | 8–26 | 3–7 | mais duração ou execuções |
| gpu_leitura | GB/s | 5 | 223,8 | 234,3 | 1,53 | 3,42 [2,06–5,23] {6,24} | 3,64 | 9,9 [5,9–15,6] {18,9} | 8–26 | 3–7 | mais duração ou execuções |
| memoria_leitura_todos | GB/s | 5 | 241,3 | 251,4 | 1,88 | 3,51 [2,78–4,19] {6,41} | 3,81 | 10,2 [8,0–12,3] {19,5} | 9–28 | 3–8 | mais duração ou execuções |
| cpu_fp_1threads | GFLOPS | 3 | 43,2 | 44,7 | 3,17 | 3,61 [2,72–4,49] {6,60} | 4,80 | 10,5 [7,8–13,3] {20,1} | 9–29 | 3–8 | mais duração ou execuções |
| cpu_inteiro_15threads | Miter/s | 3 | 4234 | 4472 | 4,29 | 4,02 [1,41–5,24] {7,34} | 4,10 | 11,8 [4,0–15,6] {22,6} | 11–36 | 3–10 | mais repetições |
| cpu_fp_10threads | GFLOPS | 3 | 321,1 | 348,3 | 0,75 | 4,45 [3,53–5,54] {8,12} | 4,50 | 13,1 [10,3–16,6] {25,2} | 14–44 | 4–12 | sair ou mais duração/execuções |
| memoria_copia_um_thread | GB/s | 5 | 129,7 | 132,0 | 2,94 | 5,65 [4,03–6,92] {10,32} | 6,39 | 17,0 [11,8–21,1] {33,1} | 22–71 | 6–19 | sair ou mais duração/execuções |
| cpu_fp_2threads | GFLOPS | 3 | 84,2 | 88,8 | 3,48 | 6,09 [4,60–7,47] {11,11} | 6,86 | 18,4 [13,6–23,0] {36,1} | 25–82 | 7–22 | sair ou mais duração/execuções |
| cpu_fp_5threads | GFLOPS | 3 | 175,9 | 197,2 | 1,33 | 6,59 [5,31–8,15] {12,03} | 6,54 | 20,0 [15,9–25,3] {39,6} | 29–96 | 8–26 | sair ou mais duração/execuções |
| cpu_compactacao_todos | MB/s | 3 | 449,1 | 486,1 | 4,48 | 6,71 [4,23–9,28] {12,25} | 5,87 | 20,4 [12,4–29,3] {40,4} | 30–99 | 8–26 | sair ou mais duração/execuções |
| memoria_triade_um_thread | GB/s | 5 | 119,0 | 124,0 | 5,81 | 6,89 [4,60–8,17] {12,59} | 8,18 | 21,1 [13,6–25,4] {41,7} | 32–105 | 9–28 | sair ou mais duração/execuções |
| cpu_fp_15threads | GFLOPS | 3 | 427,6 | 483,3 | 3,76 | 7,43 [5,85–9,08] {13,56} | 6,71 | 22,9 [17,6–28,6] {45,6} | 37–122 | 10–32 | sair ou mais duração/execuções |
| memoria_leitura_um_thread | GB/s | 5 | 83,6 | 90,1 | 3,24 | 7,54 [6,19–9,07] {13,76} | 7,89 | 23,2 [18,7–28,6] {46,4} | 38–125 | 10–33 | sair ou mais duração/execuções |
| video_h264_software_medium | quadros/s | 2 | 76,1 | 83,9 | 3,26 | 9,20 [6,83–12,96] {16,79} | 9,16 | 29,0 [20,8–43,2] {59,3} | 56–186 | 15–49 | sair ou mais duração/execuções |

## Escala por threads (medido)
| métrica (máx. por execução, IC95 bootstrap sobre 10 execuções) | cpu_fp (GFLOPS) | cpu_inteiro (Miter/s) |
|---|---|---|
| 1 thread | 43,3 [42,4–44,2] | 316,9 [313,7–321,1] |
| aceleração 2 thr | 1,94 [1,91–1,97] | 1,98 [1,96–2,00] |
| aceleração 5 thr | 4,15 [4,05–4,25] | 4,79 [4,75–4,85] |
| aceleração 10 thr | 7,55 [7,43–7,67] | 9,49 [9,40–9,58] |
| aceleração 15 thr | 10,18 [9,89–10,47] | 13,57 [13,30–13,82] |
| ganho marginal/thread 1→2 (× 1 thread) | 0,94 [0,91–0,97] | 0,98 [0,96–1,00] |
| ganho marginal/thread 2→5 | 0,74 [0,71–0,76] | 0,94 [0,92–0,95] |
| ganho marginal/thread 5→10 | 0,68 [0,67–0,69] | 0,94 [0,93–0,95] |
| ganho marginal/thread 10→15 | 0,53 [0,48–0,57] | 0,82 [0,76–0,86] |
| por núcleo super (T5/5) | 36,0 [34,6–37,4] | 303,9 [300,4–307,2] |
| por núcleo performance ((T15−T5)/10) | 26,2 [24,9–27,4] | 278,3 [268,8–286,0] |
| razão performance/super | 0,73 [0,71–0,74] | 0,92 [0,89–0,94] |
| eficiência paralela a 15 thr | 0,68 [0,66–0,70] | 0,90 [0,89–0,92] |

Referência publicada (não medida aqui): a Apple descreve o M5 Pro de 15 núcleos como 5 núcleos super + 10 performance; a TechPowerUp, com base em estimativas preliminares de terceiros, atribui ao núcleo "performance" cerca de 70 % do desempenho do núcleo super e frequências de 4,61 GHz (super) e 4,38 GHz (performance). Largura de banda de memória publicada: 307 GB/s (pico teórico); medido aqui, memoria_leitura_todos tem mediana de 241,3 GB/s e máximo de 251,4 GB/s.

Arquivos: tabela completa em CSV (inclui ρ e q de carga, memória e ordem, autocorrelação) e escala por threads em CSV.
