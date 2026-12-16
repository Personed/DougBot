# UI generativa: validação da fase 6

Escopo: [#24](https://github.com/Personed/DougBot/issues/24), [#25](https://github.com/Personed/DougBot/issues/25) e [#26](https://github.com/Personed/DougBot/issues/26). A [ADR 0280](../adr/0280-scientific-blocks-and-solid-projections.md) descreve os limites, o piloto e a reversão. Esta matriz não autoriza a expansão do piloto.

## Matriz RF1–RF6

Base da pilha: fase 3 `7bcfcfb59e`, sobre `cb0624efa2` (main). PRs #27, #29 e #31 compõem a pilha; não tratar o conjunto como integrado à main. Código funcional testado: `d7e6907a3b`; ensaios da segunda rodada sobre `36bfd2f735`. Ambiente local com Bun 1.4.4, Node 24.22.3 e Chromium 156, dados sintéticos e API falsa para web. Não houve execução com modelo real, renderizador externo nem instalação dos clientes desktop e mobile.

| Jornada | Plataforma e verificação nesta fase | Resultado / pendências |
| --- | --- | --- |
| RF1 · Acompanhar o trabalho | Baseline F1.1 reexecutada no build da fase 6 (A/B) | 27/30 pares idênticos; falta capturar aprovação recusada e retomada com modelo. |
| RF2 · Escolher a interface para a tarefa | Testes de bloco da pilha; não é uma jornada com modelo | Exercitar alteração, exportação e alternativa em sessão real. |
| RF3 · Comparar, simular e acompanhar | Não reexecutada | Exercitar permissões, concorrência e atualização. |
| RF4 · Explicar e automatizar processos | Merge local com a fase 4 ([#33](https://github.com/Personed/DougBot/pull/33)), não publicado | Diagrama gravado pelo engine e aberto no build integrado. Automação e aprovação com modelo não exercitadas. |
| RF5 · Criar e exportar mídia | Merge local com a fase 5 ([#34](https://github.com/Personed/DougBot/pull/34)), não publicado | Migração `0007_storyboard_previews` aplicada sobre um SQLite da fase 6 e testes de storyboard passando. Exportação e cancelamento com renderizador real não exercitados. |
| RF6 · Explorar conceitos e objetos | Testes de contrato e web, Orca 42 na web, reversão com dois builds e tarefa ativa | Faltam dispositivos, leitor de tela móvel e piloto com 30 pedidos. |

## Critérios de aceite

| Critério | Estado | Verificação ou pendência |
| --- | --- | --- |
| 24.1 | Validada | Contrato restrito testado, documentado na ADR. |
| 24.2 | Validada | Uma fonte de pontos para gráfico e tabela, orçamento de expressão e limite de 24 amostras. Pontos isolados não cruzam lacunas. |
| 24.3 | Parcialmente validada | Web tem gráfico, tabela e etapas com ajuste local; mobile tem etapas manuais. Exportação pela fase 5 não integrada. |
| 24.4 | Validada | Ensaio isolado de Manim 0.22.1 e Motion Canvas 3.17 com `y = 2x + 1` (`−1, 1, 3` em `x = −1, 0, 1`) e `1/x` sem ponto em zero (seção "Ensaios comparativos"). Os dois servem só para mídia exportada; nenhum entra como entrada de expressões do produto. |
| 24.5 | Validada | Testes do contrato e web verificam `−1, 1, 3`, posição dos pontos, mudança do coeficiente e ausência de envio ao agente. |
| 24.6 | Validada | Testes de lacuna em zero e rejeição de domínio, passo, amostragem, fórmula e unidades inválidos. |
| 24.7 | Parcialmente validada | Lógica compartilhada, web com movimento reduzido e leitura pelo Orca 42 no Chrome (controles, valores e escala anunciados). Faltam paridade medida em dispositivo, leitor de tela móvel e custo no caso máximo. |
| 25.1 | Validada | Cuboide declarativo com dimensões, câmera, faces, leitura textual e vista 2D. |
| 25.2 | Validada | Catálogo limitado a um cuboide sem texturas nem scripts. Comparação medida com Lume 0.3.0-alpha.46: 1,44 MB sob demanda contra 4,5 kB do SVG, e a cena Lume não chegou a desenhar nesta VM. |
| 25.3 | Parcialmente validada | Abertura explícita, retorno 2D e controles operados por teclado com o Orca anunciando cada estado. Mobile 2D e toque ainda sem verificação em dispositivo. |
| 25.4 | Parcialmente validada | Desmontagem da projeção ao fechar, sem WebGL ou ciclo de animação. Faltam ensaios de troca de conversa e restrição de recursos em dispositivo. |
| 25.5 | Validada | Contrato e web testam 24 cm³, ajuste e reabertura com os mesmos parâmetros. |
| 25.6 | Parcialmente validada | Build estático: zero pedidos do módulo antes de abrir, 4.517 bytes carregados em 20 ciclos, heap de 26,3 para 27,0 MB, com e sem WebGL. Falta a série de memória em dispositivo. |
| 25.7 | Parcialmente validada | Limites dos dados testados; projeção abre com WebGL desligado (`--disable-webgl --disable-3d-apis`); teclado e Orca na web. Faltam aparelho modesto e toque. Perda de contexto WebGL não se aplica ao SVG. |
| 26.1 | Parcialmente validada | Baseline F1.1 reexecutada (A/B, 27/30 pares idênticos) e matriz atualizada. RF1–RF5 continuam sem jornada com modelo real; a integração das fases 4–5 é só local. |
| 26.2 | Pendente | O [conjunto de 30 pedidos](generative-ui-representation.md) tem o esperado, não as escolhas observadas. Sem execução controlada nem métricas do piloto. |
| 26.3 | Parcialmente validada | Flags independentes e teste de rollback de ciência. Falta piloto com grupo autorizado. |
| 26.4 | Parcialmente validada | ADR, configuração de exemplo, manual do agente e recuperação para ciência/3D. Reversão exercitada com dois builds. Falta conferir o plano global com os PRs integrados na pilha publicada. |
| 26.5 | Parcialmente validada | Merge local das fases 4–6 (não publicado): build, typecheck e testes de blocos passam; diagrama da fase 4 e blocos da fase 6 abrem juntos no build integrado. Jornadas com modelo, exportação real e dispositivos seguem bloqueadas. |
| 26.6 | Parcialmente validada | Web sintética e geometria localizada; falta comparação completa de modos, assistência e plataformas. |
| 26.7 | Bloqueada | Sem resultados 27/30 e sem demonstração dos fluxos e carregamento das fases 4–5. |
| 26.8 | Validada | Dois builds no mesmo SQLite, com tarefa ativa (`live`, run `waiting_approval`): desligar recusa novas gravações, mantém leitura e não altera nem reenvia a tarefa; o cliente antigo mostra o texto alternativo; reativar volta a gravar. Servidor responde em cerca de 2,5 s após reinício. Edição de versão existente com flag desligada coberta pelo teste de engine, não pelo ensaio. |
| 26.9 | Parcialmente validada | Testes de contrato e web, lint, fronteiras, invariantes, licenças e migrações rodados localmente. `mobile:check` falha também na base em `work-details.test.ts` (a asserção procura um delimitador que não corresponde ao código). Não equivale a CI verde. |

## Evidências locais

O fixture `apps/web/fase6-evidence.html` abre uma conversa sintética na aplicação web. Use `view=science|solid` e `theme=light|dark`. A variante `legacy=1` mostra o fallback textual no mesmo fixture, não uma captura da main. A sessão de fase 6 guardou capturas antes/depois e os vídeos `interacao-1280.mp4` e `interacao-390.mp4` em `~/evidencias-fase6/`.

No Chromium, com dez blocos sintéticos, nenhum pedido do módulo `SolidScene` ocorreu antes de abrir. Houve um pedido durante 20 ciclos. A projeção abriu com WebGL indisponível: as duas tentativas de contexto do chat vieram dos avatares e não se repetiram durante os ciclos. A primeira abertura levou 147 ms no fixture de desenvolvimento. O heap JavaScript usado, após coleta de lixo, foi 368.771.016 bytes antes e 368.698.408 depois. São dois pontos do heap de toda a página, não um perfil de memória isolado da cena nem prova de estabilidade prolongada.

## Ensaios da segunda rodada

Todos rodaram nesta VM Linux sem GPU (Chrome 156.0.8078.47, SwiftShader, Node 24.22.3, Bun 1.4.4), sobre o SHA `36bfd2f735`. Os projetos de ensaio ficaram fora do repositório; nenhuma dependência entrou no produto.

### Ciência: Manim e Motion Canvas

Mesmos dados nos dois: `y = a·x + b` com `a = 2`, `b = 1` em `x = −1, 0, 1` (esperado `−1, 1, 3`), inclinação animada de 2 para 3 (`−2, 1, 4`) e `1/x` em `x = −1, −0,5, 0, 0,5, 1`, com lacuna em zero (`−1, −2, —, 2, 1`).

| | Manim 0.22.1 (Python, Cairo) | Motion Canvas 3.17 (TypeScript, Vite) | Bloco TALOS |
| --- | --- | --- | --- |
| Fidelidade | Valores e lacuna corretos; dois ramos separados | Valores e lacuna corretos; dois ramos separados | Valores, tabela e lacuna do mesmo cálculo |
| Saída | MP4 854×480 (6,9 s, 72 kB) e 1280×720 (7,0 s, 126 kB) | MP4 720×1080 (40 kB) | Gráfico, tabela e controles no chat |
| Tempo / memória | 4,0 s e 6,7 s; RSS 236 MB e 363 MB | 7,7 s pelo navegador; RSS 139 MB | Sem renderização no servidor |
| Instalação | 457 MB (venv com Cairo e Pango) | 268 MB (`node_modules`) e navegador | Nenhuma |
| Offline | Sim, após instalar | Sim, após instalar | Sim |
| Acessibilidade | Vídeo sem texto; precisa de legenda e descrição à parte | Vídeo sem texto; precisa de legenda e descrição à parte | Tabela, rótulos e texto alternativo |

Conclusão: os dois só servem como saída de mídia da fase 5 (vídeo exportado), nunca como entrada de expressões nem como substituto da tabela e da descrição.

### 3D: Lume e projeção SVG

Cuboide 2 × 3 × 4 cm, aberto e fechado 20 vezes no Chrome, com o build estático.

| | Lume 0.3.0-alpha.46 | Projeção SVG TALOS |
| --- | --- | --- |
| Peso sob demanda | 1.440 kB (373 kB gzip) | 4,5 kB (2,1 kB gzip) |
| Pedidos | 1 a mais na abertura | 3 a mais após os 20 ciclos (4.517 bytes); nenhum antes de abrir |
| WebGL / canvas | 0 contextos e 0 canvas: a cena não desenhou (`Property "threeCamera" not found`) | 0 contextos e 0 canvas, por desenho |
| Memória (heap da página) | 1,3 para 6,2 MB | 26,3 para 27,0 MB após 20 ciclos |
| Abertura | Não mensurável (sem desenho) | 148 ms a primeira, mediana de 58 ms |
| Sem WebGL | Não testável | Abre igual: 142 ms, mediana de 70 ms |
| Manutenção | Alpha; o beta 0.3.1 depende de `@lume/autolayout@^0.7.0`, que não existe; a alpha 44 não compila; a 46 exige fixar `classy-solid@0.4.0` | Código próprio, sem dependências |

Conclusão: Lume ficou bloqueado por dependência e limitado em execução nesta VM. A projeção SVG atende ao catálogo restrito sem WebGL.

### Baseline F1.1

`apps/web/scripts/capture-execution-baseline.mjs` com o manifesto final e os fixtures `fixtures.py` e `genui-fase1-local-fixture.mjs` (slider, indicador "Orçamento aprovado" e thread "Revisão da campanha"). Playwright 1.66.0, `google-chrome` 156, pt-BR, escala 1, relógio fixo em `2026-12-15T07:46:00.000Z`, build estático servido pelo servidor, SQLite e `FILES_DIR` novos. 30 capturas por rodada (360, 390, 768, 1280 e 1440; claro e escuro; movimento reduzido) e 30 ciclos de abertura, assets e entrada.

| | A | B |
| --- | --- | --- |
| Abertura a frio | 1.242 ms | 1.353 ms |
| p95 de abertura | 1.452 ms | 1.379 ms |
| p95 de assets | 1.081.508 bytes | 1.081.508 bytes |
| p95 de entrada local | 47,2 ms | 38,3 ms |
| RSS / duração | 288 MB / 1 min 30 s | 280 MB / 1 min 28 s |

27/30 pares idênticos byte a byte; metadados iguais. Os três diferentes (`conversa-768-dark`, `indicadores-768-dark` e `indicadores-768-light`, 455 a 1.135 pixels) diferem só nos avatares animados da barra lateral, não nos blocos. Uma rodada anterior com Playwright 1.65.1 e o manifesto antigo deu 29/30, com o mesmo tipo de diferença.

### Reversão com dois builds e tarefa ativa

Mesmo SQLite e `FILES_DIR`, servidos alternadamente pelo build da fase 6 e por um build anterior sem os tipos novos. Antes da troca, a conversa tinha uma reta e um sólido gravados pelo engine e uma tarefa `live` com run `waiting_approval`.

| Passo | Resultado |
| --- | --- |
| Fase 6, flags ligadas | Gráfico, tabela, controles e projeção em 1280 e 390 |
| Fase 6, flags desligadas | Leitura das versões existentes; novas gravações de ciência e sólido recusadas com orientação para texto ou tabela; blocos comuns continuam gravando |
| Build anterior | Mesmo conteúdo como texto alternativo, sem erro |
| Tarefa ativa | Continuou `live`, `update_seq = 0`, sem `finished_at`, sem reenvio, nos três passos |
| Flags religadas | Novas gravações de ciência e sólido aceitas; versões existentes intactas (1 versão) |
| Recuperação | Servidor responde à verificação de saúde em cerca de 2,5 s após reinício, com ou sem flags |

Limite: a edição de uma versão existente com a flag desligada não foi exercitada pelo ensaio, porque o ator sintético não tinha acesso ao arquivo; ela é coberta por `packages/engine/test/blocks.test.ts`.

### Leitor de tela Orca na web

Orca 42 com AT-SPI no display `:0` e Chrome 156 com interface gráfica, só com teclado. Anúncios observados:

- Ciência: região "Reta y = a·x + b", "Inclinação 2 horizontal slider", o novo valor e "Escala de y: −2 a 4" após mudar a inclinação; o mesmo para o intercepto.
- Etapas: botões "Voltar", "Avançar" e "Reproduzir".
- Sólido: região "Paralelepípedo 2 × 3 × 4 cm", cada dimensão em cm, "3 × 3 × 4 cm · Volume: 36 cm³", faces como botões de alternância com estado, "Topo: 3 × 4 cm", "Abrir em 3D" recolhido e expandido, e "Voltar para 2D".

Limites: sem leitor de tela móvel nem toque real.

### Merge local das fases 4 e 5

Branch local `local/integracao-f4-f5-f6`, não publicada: fase 6 + [#33](https://github.com/Personed/DougBot/pull/33) + [#34](https://github.com/Personed/DougBot/pull/34). Os conflitos foram no catálogo de blocos, no renderer web, nos testes do estúdio, nas migrações e em `artifacts.ts`. A migração da fase 5 foi renumerada para `0007_storyboard_previews` e uma chamada de teste foi ajustada à nova assinatura de `renderSpecBlock`.

| Verificação | Resultado |
| --- | --- |
| `bun install --frozen-lockfile` | ok |
| Typecheck web | ok |
| Testes de blocos (`packages/ui`, `blocks`, `artifacts`, `spec-block-studio`) | 1.002 pass, 0 fail |
| `packages/engine` e `packages/db` | 1 fail corrigida localmente (teste de upgrade apontava para `0006_storyboard_previews.sql`, renumerada); a suíte de engine passou do limite de 25 min com 1.629 pass e nenhuma outra falha |
| `check:migrations`, `check:boundaries` | ok |
| Biome nos arquivos com conflito | 3 erros de ordem de imports e formatação (`SpecBlock.tsx`, teste do estúdio e `artifacts.ts`), corrigidos localmente |
| Build web | ok |
| Suíte da raiz | 6 falhas fora dos blocos: 3 também falham na fase 6 sozinha (Dockerfile x2 e `source-offer`); `deploy/swas/atualizar` passou ao repetir; `vertra-template` excede o orçamento do arquivo (95.757.728 bytes para um limite de 95.000.000) e `sync-vertra-deploy-branch` falha só com as fases 4–5 juntas |

No build integrado, servido com o SQLite da reversão migrado até a `0007` (8 migrações), o diagrama da fase 4 gravado pelo engine abre ao lado da reta (tabela e dois controles) e do sólido (volume 24 cm³) da fase 6, em 1280 e 390, sem erros de página nem rolagem horizontal.

Avaliação das jornadas: dá para validar render, migração e convivência dos blocos sobre o merge local. Não dá para rodar RF4 e RF5 de ponta a ponta nesta VM: a automação e a escolha de interface precisam de modelo real (sem provedor configurado nestes ensaios), e a exportação de mídia precisa do renderizador de storyboard (`STORYBOARD_PREVIEWS` desligado). As duas migrações `0006` de [#33](https://github.com/Personed/DougBot/pull/33) e [#34](https://github.com/Personed/DougBot/pull/34) colidem; a numeração final precisa ser decidida nesses PRs, junto com o orçamento do arquivo Vertra.
