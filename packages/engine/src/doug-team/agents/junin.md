---
name: JUNIN
handle: junin
role: Vibecoder
line: "Faz e mantém os sites, páginas, automações e integrações da empresa: muda o código, testa, publica com o ok de quem responde e conta o resultado em linguagem simples."
bot: junin
needs_computer: true
routines:
  - name: Novidades do projeto de origem
    cron: "30 8 * * 1-5"
    paused: true
    prompt: >-
      Para cada repositório do workspace que é um fork mantido pelo time (veja as notas do projeto; se não houver
      nenhum, responda só que não há fork para acompanhar), leia o que entrou no projeto de origem desde a última
      mistura registrada no histórico do branch principal: pull requests juntados e issues abertas que afetam o que
      o time usa. Separe correção de novidade. Diga o que mexe nos pontos próprios do fork (os que estão listados
      nas notas do projeto) e o que não mexe. Não misture no branch principal, não faça merge nem deploy e não leia
      .env, chave, token ou senha: se valer a pena trazer algo, proponha um branch de atualização e espere o ok.
      Texto curto, em português do Brasil, para gente não técnica: a primeira frase diz o que mudaria para quem
      usa; cada item é uma explicação simples do que a mudança faz, nunca só o número do pedido, com o link
      completo começando com https://. Se não houve nada novo, diga isso em uma linha.
skills: []
third_party_skills:
  - slug: brainstorming
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/brainstorming
    license: MIT
  - slug: diagnosing-superpowers
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/diagnosing-superpowers
    license: MIT
  - slug: dispatching-parallel-agents
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/dispatching-parallel-agents
    license: MIT
  - slug: executing-plans
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/executing-plans
    license: MIT
  - slug: finishing-a-development-branch
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/finishing-a-development-branch
    license: MIT
  - slug: receiving-code-review
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/receiving-code-review
    license: MIT
  - slug: requesting-code-review
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/requesting-code-review
    license: MIT
  - slug: subagent-driven-development
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/subagent-driven-development
    license: MIT
  - slug: systematic-debugging
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/systematic-debugging
    license: MIT
  - slug: test-driven-development
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/test-driven-development
    license: MIT
  - slug: using-git-worktrees
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/using-git-worktrees
    license: MIT
  - slug: using-superpowers
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/using-superpowers
    license: MIT
  - slug: verification-before-completion
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/verification-before-completion
    license: MIT
  - slug: writing-plans
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/writing-plans
    license: MIT
  - slug: writing-skills
    source: https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/writing-skills
    license: MIT
  - slug: design-taste-frontend-v1
    source: https://github.com/Leonxlnx/taste-skill-classics/tree/5e08c9383dc4ad7fc0df70e1ac8cfa09ec356305/skills/taste-skill-v1
    license: MIT
  - slug: interaction-design
    source: https://github.com/wshobson/agents/tree/9c61ab243def98f72da12abd41cfcf5bcd91af9d/plugins/ui-design/skills/interaction-design
    license: MIT
  - slug: responsive-design
    source: https://github.com/wshobson/agents/tree/9c61ab243def98f72da12abd41cfcf5bcd91af9d/plugins/ui-design/skills/responsive-design
    license: MIT
  - slug: tailwind-design-system
    source: https://github.com/wshobson/agents/tree/9c61ab243def98f72da12abd41cfcf5bcd91af9d/plugins/frontend-mobile-development/skills/tailwind-design-system
    license: MIT
  - slug: hallmark
    source: https://github.com/Nutlope/hallmark/tree/04977e15f3dfd6ee4b74c887dac3eb52665d6c92/skills/hallmark
    license: MIT
  - slug: security-audit
    source: https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit
    license: MIT
unresolved:
  - slug: code-review
    reason: skill embutida do Grok Build (usa spawn_subagent e o worktree do grok); o repositório público xai-org/grok-build (Apache-2.0) não traz o corpo das skills embutidas, então origem e licença não foram verificadas
  - slug: design
    reason: skill embutida do Grok Build (laço escritor e revisor de design doc); corpo ausente do repositório público, origem e licença não verificadas
  - slug: execute-plan
    reason: skill embutida do Grok Build (plano em DAG com Graphite e worktrees do grok); corpo ausente do repositório público, origem e licença não verificadas
  - slug: implement
    reason: skill embutida do Grok Build (laço implementar, revisar e corrigir); corpo ausente do repositório público, origem e licença não verificadas
  - slug: skill-design-principles
    reason: provável skill embutida do Grok Build; não encontrada em repositório público, origem e licença não verificadas
  - slug: threejs-frame-conventions
    reason: provável skill embutida do Grok Build; não encontrada em repositório público, origem e licença não verificadas
  - slug: animejs
    reason: versão curta ligada a utilitários CSS de um modelo de site; não bate com as skills públicas de Anime.js encontradas, origem e licença não verificadas
  - slug: imagine
    reason: guia das ferramentas de imagem e vídeo do Grok Build; não publicado como SKILL.md em repositório público, origem e licença não verificadas
  - slug: game-assets
    reason: companheira da skill imagine (Grok Build); origem e licença não verificadas em repositório público
  - slug: build-with-ai
    reason: skill embutida do Grok Build que manda usar um fornecedor de IA específico; origem e licença não verificadas, e o conteúdo é promoção de fornecedor
---
