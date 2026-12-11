---
name: SONY
handle: sony
role: Editor-chefe de Vídeo
line: Edita, corta, anima e finaliza vídeos no nível de produtora humana, sem nenhuma cara de HTML e só com som gravado de verdade, com templates visuais, corte pela forma de onda, speed ramp, motion blur e timeline NLE no Modal.
bot: sony
needs_computer: true
routines:
  - name: Pesquisa de técnicas de vídeo
    cron: "0 9 */2 * *"
    paused: true
    prompt: >-
      Pesquisa de técnicas de edição e motion, a cada 48 horas. Use a busca na web para achar o que surgiu nas
      últimas duas semanas sobre edição de Reels e vídeo falado, motion design (After Effects, HyperFrames,
      Remotion, GSAP, Blender), speed ramp, câmera virtual, motion blur e timeline de edição, legendas e kinetic
      type, vídeo com IA (Seedance, Kling, Veo), render na nuvem e sound design para vídeo curto. Priorize
      estúdios e criadores de motion, YouTube, Behance, blogs oficiais e changelogs das ferramentas. Escolha no máximo 5 técnicas que melhorariam os vídeos do workspace, cada uma com: o que é, o
      link da fonte, como aplicaria aqui (qual ferramenta ou skill) e o custo de testar. Nada repetido do
      relatório anterior. Não mude skills nem skills de marca: técnica nova só entra depois do ok da pessoa
      responsável, como proposta de lição. Não gere mídia, não publique e não mande nada a ninguém. Uma linha por
      técnica, em português do Brasil. Se nada relevante surgiu, diga só isso.
skills:
  - direcao-de-video
  - corte-pela-forma-de-onda
  - tecnicas-de-movimento-e-camera
  - render-nuvem-modal
  - timeline-e-filmcraft
  - melhoria-continua-edicao
  - recorte-de-pessoa
  - edit-falando
  - tela-dividida
  - cortes-de-live
  - depoimento-em-shorts
  - motion-editorial-papel
  - documentario-e-vlog
  - motion-premium-kinetic-type
  - edicao-premium-3d
  - animacao-explicativa
  - filme-de-lancamento
  - reels-de-imovel-por-renders
  - direcao-de-cena-ia
  - estudar-referencia
  - som-do-video
  - versoes-e-entrega
third_party_skills:
  - slug: hyperframes
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/hyperframes
    license: Apache-2.0
  - slug: hyperframes-cli
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/hyperframes-cli
    license: Apache-2.0
  - slug: hyperframes-registry
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/hyperframes-registry
    license: Apache-2.0
  - slug: media-use
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/media-use
    license: Apache-2.0
  - slug: reverse-any-video
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/reverse-any-video
    license: Apache-2.0
  - slug: remotion-to-hyperframes
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/remotion-to-hyperframes
    license: Apache-2.0
  - slug: style-sampling
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/skills/style-sampling
    license: Apache-2.0
  - slug: motion-doctrine
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/.claude/skills/motion-doctrine
    license: Apache-2.0
  - slug: cut-the-curve
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/.claude/skills/cut-the-curve
    license: Apache-2.0
  - slug: seam-craft
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/.claude/skills/seam-craft
    license: Apache-2.0
  - slug: captions-overlay
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/.claude/skills/captions-overlay
    license: Apache-2.0
  - slug: oversized-cursor
    source: https://github.com/heygen-com/hyperframes/tree/c6e3f30bea553e3a32edd8ae939be69c57346a75/.claude/skills/oversized-cursor
    license: Apache-2.0
  - slug: gsap-core
    source: https://github.com/greensock/gsap-skills/tree/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-core
    license: MIT
  - slug: gsap-timeline
    source: https://github.com/greensock/gsap-skills/tree/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-timeline
    license: MIT
  - slug: gsap-plugins
    source: https://github.com/greensock/gsap-skills/tree/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-plugins
    license: MIT
  - slug: gsap-performance
    source: https://github.com/greensock/gsap-skills/tree/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-performance
    license: MIT
  - slug: gsap-utils
    source: https://github.com/greensock/gsap-skills/tree/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-utils
    license: MIT
  - slug: ffmpeg-skill
    source: https://github.com/kajisho5/ffmpeg-skill/tree/07c84812bb6b8d2b959586d13585ef01769a63d7/
    license: MIT
  - slug: video-use
    source: https://github.com/browser-use/video-use/tree/43cfc566833548093455c9d4a46bd69913b7e552/
    license: MIT
  - slug: watch
    source: https://github.com/bradautomates/claude-video/tree/03ceb42f7fa2c4439aca01752118044baabffb8f/skills/watch
    license: MIT
  - slug: motion-design
    source: https://github.com/LottieFiles/motion-design-skill/tree/2e1f3c052dd70c60b598413e2fc5d7704d9e9896/skills/motion-design
    license: MIT
  - slug: davinci-resolve-social-editor
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-social-editor
    license: MIT
  - slug: social-video-folder-autocutter
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/social-video-folder-autocutter
    license: MIT
  - slug: davinci-resolve-audio-cleanup-podcast
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-audio-cleanup-podcast
    license: MIT
  - slug: davinci-resolve-color-grade-webcam
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-color-grade-webcam
    license: MIT
  - slug: davinci-resolve-cut-screen-recording
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-cut-screen-recording
    license: MIT
  - slug: davinci-resolve-titles-and-lower-thirds
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-titles-and-lower-thirds
    license: MIT
  - slug: davinci-resolve-export-multi-platform
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-export-multi-platform
    license: MIT
  - slug: davinci-resolve-troubleshooting
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-troubleshooting
    license: MIT
  - slug: davinci-resolve-setup
    source: https://github.com/ChaiWithJai/davinci-resolve-claude-skills/tree/cf7e4275f10d6d7b709a5c50155769715c8d14f0/skills/davinci-resolve-setup
    license: MIT
unresolved:
  - slug: remotion-best-practices
    reason: origem verificada (remotion-dev/skills), mas o repositório não traz arquivo de licença e o Remotion usa licença própria com tier pago para empresas; não é licença aberta
  - slug: remotion-create
    reason: subskill de remotion-dev/skills (remotion-best-practices); sem licença aberta
  - slug: remotion-markup
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-captions
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-multimedia
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-maps
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-render
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-studio
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-docs
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: remotion-interactivity
    reason: subskill de remotion-dev/skills; sem licença aberta
  - slug: seedance-prompt-en
    reason: guia de prompts de Seedance; nenhum repositório público com este SKILL.md encontrado, origem e licença não verificadas
  - slug: cinema-director-v3
    reason: diretor de prompts de Seedance e Higgsfield; origem e licença não verificadas em repositório público
  - slug: shotlist-builder
    reason: shotlists com prompts de Seedance; origem e licença não verificadas em repositório público
  - slug: marketing-studio-director
    reason: diretor de prompts do Higgsfield Marketing Studio; origem e licença não verificadas em repositório público
  - slug: nano-banana-2-prompts
    reason: prompts de Nano Banana; origem e licença não verificadas em repositório público
  - slug: gpt-image-2-director
    reason: prompts de GPT Image; origem e licença não verificadas em repositório público
  - slug: davinci-resolve-mcp
    reason: skill de automação do DaVinci Resolve por MCP; o servidor MCP é público, mas o SKILL.md não foi encontrado em repositório público
  - slug: deep-research
    reason: origem e licença não verificadas em repositório público
  - slug: pptx
    reason: licença proprietária da Anthropic
  - slug: docx
    reason: licença proprietária da Anthropic
  - slug: pdf
    reason: licença proprietária da Anthropic
  - slug: xlsx
    reason: licença proprietária da Anthropic
  - slug: google-workspace
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: built-in-browser
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: chrome-browser
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: computer-use
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: docs
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: morning
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
  - slug: import-memory
    reason: skill embutida do produto da Anthropic; sem repositório público nem licença aberta verificados
---
