# UI generativa: validação da fase 6

Escopo: [#24](https://github.com/Personed/DougBot/issues/24), [#25](https://github.com/Personed/DougBot/issues/25) e [#26](https://github.com/Personed/DougBot/issues/26). A [ADR 0280](../adr/0280-scientific-blocks-and-solid-projections.md) descreve os limites, o piloto e a reversão. Esta matriz não autoriza a expansão do piloto.

## Matriz RF1–RF6

Base da pilha: fase 3 `7bcfcfb59e`, sobre `cb0624efa2` (main). PRs #27, #29 e #31 compõem a pilha; não tratar o conjunto como integrado à main. Código funcional testado: `d7e6907a3b`. Ambiente local com Bun 1.4.4, Node 24.22.3 e Chromium 156, dados sintéticos e API falsa para web. Não houve execução com modelo real, renderizador externo nem instalação dos clientes desktop e mobile.

| Jornada | Plataforma e verificação nesta fase | Resultado / pendências |
| --- | --- | --- |
| RF1 · Acompanhar o trabalho | Não reexecutada | Repetir baseline de F1.1 com mesma configuração e capturar aprovação recusada e retomada. |
| RF2 · Escolher a interface para a tarefa | Testes de bloco da pilha; não é uma jornada com modelo | Exercitar alteração, exportação e alternativa em sessão real. |
| RF3 · Comparar, simular e acompanhar | Não reexecutada | Exercitar permissões, concorrência e atualização. |
| RF4 · Explicar e automatizar processos | Não reexecutada | Integrar fase 4 antes de validar o diagrama e a automação. |
| RF5 · Criar e exportar mídia | Não reexecutada | Integrar fase 5, testar cancelamento e usar arquivos sintéticos reais. |
| RF6 · Explorar conceitos e objetos | Contrato compartilhado e teste web `spec-block-studio.test.tsx`; artefatos falsos; rollback SQLite em `blocks.test.ts` | Apenas validação local. Faltam dispositivos, leitores de tela, compatibilidade entre versões e piloto com 30 pedidos. |

## Critérios de aceite

| Critério | Estado | Verificação ou pendência |
| --- | --- | --- |
| 24.1 | Validada | Contrato restrito testado, documentado na ADR. |
| 24.2 | Validada | Uma fonte de pontos para gráfico e tabela, orçamento de expressão e limite de 24 amostras. Pontos isolados não cruzam lacunas. |
| 24.3 | Parcialmente validada | Web tem gráfico, tabela e etapas com ajuste local; mobile tem etapas manuais. Exportação pela fase 5 não integrada. |
| 24.4 | Pendente | Avaliação qualitativa na ADR; falta ensaio isolado de Manim e Motion Canvas com os mesmos dados. |
| 24.5 | Validada | Testes do contrato e web verificam `−1, 1, 3`, posição dos pontos, mudança do coeficiente e ausência de envio ao agente. |
| 24.6 | Validada | Testes de lacuna em zero e rejeição de domínio, passo, amostragem, fórmula e unidades inválidos. |
| 24.7 | Parcialmente validada | Lógica compartilhada e web com movimento reduzido; faltam paridade medida em dispositivo, leitor de tela e custo no caso máximo. |
| 25.1 | Validada | Cuboide declarativo com dimensões, câmera, faces, leitura textual e vista 2D. |
| 25.2 | Parcialmente validada | Catálogo é limitado a um cuboide sem texturas ou scripts; falta comparação medida com Lume. |
| 25.3 | Parcialmente validada | Abertura explícita e retorno 2D no teste web, controle de vista via botões; mobile 2D ainda sem verificação em dispositivo. |
| 25.4 | Parcialmente validada | Desmontagem da projeção ao fechar, sem WebGL ou ciclo de animação. Faltam ensaios de troca de conversa e restrição de recursos em dispositivo. |
| 25.5 | Validada | Contrato e web testam 24 cm³, ajuste e reabertura com os mesmos parâmetros. |
| 25.6 | Parcialmente validada | Dez blocos fechados sem requisições do módulo e 20 ciclos locais de abertura e fechamento. Falta repetir em build de produção e medir a série de memória em dispositivo. |
| 25.7 | Parcialmente validada | Testes de limites dos dados; falta validação em aparelho modesto, teclado/toque e leitor de tela como jornada completa. Perda de contexto WebGL não se aplica ao SVG. |
| 26.1 | Bloqueada | Matriz preenchida com o que foi medido; faltam versão integrada das fases 1–5 e reexecução da baseline F1.1. |
| 26.2 | Pendente | O [conjunto de 30 pedidos](generative-ui-representation.md) tem o esperado, não as escolhas observadas. Sem execução controlada nem métricas do piloto. |
| 26.3 | Parcialmente validada | Flags independentes e teste de rollback de ciência. Falta piloto com grupo autorizado. |
| 26.4 | Parcialmente validada | ADR, configuração de exemplo, manual do agente e recuperação para ciência/3D. Falta conferir plano global com PRs integrados. |
| 26.5 | Bloqueada | Jornadas integradas dependem das fases 1–5, não executadas neste ambiente. |
| 26.6 | Parcialmente validada | Web sintética e geometria localizada; falta comparação completa de modos, assistência e plataformas. |
| 26.7 | Bloqueada | Sem resultados 27/30 e sem demonstração dos fluxos e carregamento das fases 4–5. |
| 26.8 | Parcialmente validada | Ciência: escrita recusada com flag off, leitura preservada e uma revisão após reativar. Faltam versões mistas, tarefa ativa e tempo de recuperação. |
| 26.9 | Parcialmente validada | Testes de contrato e web, lint, fronteiras, invariantes, licenças e migrações rodados localmente. `mobile:check` falha também na base em `work-details.test.ts` (a asserção procura um delimitador que não corresponde ao código). Não equivale a CI verde. |

## Evidências locais

O fixture `apps/web/fase6-evidence.html` abre uma conversa sintética na aplicação web. Use `view=science|solid` e `theme=light|dark`. A variante `legacy=1` mostra o fallback textual no mesmo fixture, não uma captura da main. A sessão de fase 6 guardou capturas antes/depois e os vídeos `interacao-1280.mp4` e `interacao-390.mp4` em `~/evidencias-fase6/`.

No Chromium, com dez blocos sintéticos, nenhum pedido do módulo `SolidScene` ocorreu antes de abrir. Houve um pedido durante 20 ciclos. A projeção abriu com WebGL indisponível: as duas tentativas de contexto do chat vieram dos avatares e não se repetiram durante os ciclos. A primeira abertura levou 147 ms no fixture de desenvolvimento. O heap JavaScript usado, após coleta de lixo, foi 368.771.016 bytes antes e 368.698.408 depois. São dois pontos do heap de toda a página, não um perfil de memória isolado da cena nem prova de estabilidade prolongada.
