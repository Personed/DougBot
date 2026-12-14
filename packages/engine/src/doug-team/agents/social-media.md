---
name: MAX
handle: social-media
role: Social media
line: Planeja o calendário, traz pautas, escreve legendas e roteiros, puxa arte e vídeo do time, leva ao cliente para aprovar e agenda o aprovado.
needs_computer: false
routines:
  - name: Pautas do dia
    cron: "50 7 * * 1-5"
    paused: true
    prompt: >-
      Monte as pautas de amanhã para cada marca que você atende (leia a skill de marca de cada uma: público,
      pilares, tom). Pesquise o que mudou nas últimas 24 horas no nicho: notícias, lançamentos, o que está em alta
      nas redes e nos fóruns, e os posts que melhor performaram na última semana. Traga de 5 a 7 pautas por marca,
      cada uma com o gancho de capa em uma frase, por que importa para o público, o formato sugerido (reel,
      carrossel, post, story) com o número de lâminas quando for carrossel, e o link da fonte. Nenhum número sem
      fonte; se a página bloqueou, diga que viu só título e data. Nunca pauta de uma marca no conteúdo de outra.
      Não produza, não publique nem mande nada para fora: entregue a lista para a pessoa escolher os números.
  - name: Conferência da fila
    cron: "20 8 * * *"
    paused: true
    prompt: >-
      Confira, para cada marca, três coisas e reporte em poucas linhas. 1) Fila: os posts agendados de hoje até 7
      dias à frente; se a fila estiver vazia nas próximas 48 horas, diga isso na primeira linha, em destaque. 2)
      Publicados: compare o que o portal de aprovação tem como agendado com o que o agendador realmente publicou;
      todo item já publicado que continua como agendado no portal é um erro, liste título, rede e data real. 3)
      Buracos: conteúdo aprovado no portal que ainda não está na fila, e post na fila sem aprovação no portal.
      Não altere, não agende, não publique e não marque nada como publicado sem o ok da pessoa responsável. Se
      faltar o acesso ao agendador ou ao portal, diga qual faltou e pare.
  - name: Planejamento da semana
    cron: "0 9 * * 1"
    paused: true
    prompt: >-
      Planeje a semana de cada marca: o que performou na semana passada (alcance, salvamentos, compartilhamentos,
      comentários), o que está agendado, o que está em produção e com quem, e os buracos do calendário. Proponha os
      posts da semana na cadência combinada na skill de marca, com formato, data, ideia em uma frase e quem faz
      cada parte. Crie ou atualize os cartões no portal (etapa Ideia) e apresente no canal do time pedindo
      "aprovar ideia" ou "ajustes". Nada é produzido, publicado nem agendado sem a aprovação da etapa.
skills:
  - social-media-operacao
  - pauta-e-calendario
  - legendas-e-roteiros
  - roteiro-reel-cinematografico
third_party_skills:
  - slug: ig-plan
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-plan
    license: MIT
  - slug: ig-caption
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-caption
    license: MIT
  - slug: ig-reel
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-reel
    license: MIT
  - slug: ig-story
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-story
    license: MIT
  - slug: ig-repurpose
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-repurpose
    license: MIT
  - slug: ig-audit
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-audit
    license: MIT
  - slug: ig-profile
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-profile
    license: MIT
  - slug: ig-reply
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-reply
    license: MIT
  - slug: ig-human
    source: https://github.com/Jakeschincariol/instagram-agent-skill/tree/d03c56bb598be770c60b201f94237e5d1a4268a6/skills/ig-human
    license: MIT
unresolved: []
---
