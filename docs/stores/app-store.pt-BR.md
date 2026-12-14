# Ficha da App Store (português do Brasil)

Texto para colar no App Store Connect. Cada linha é verdadeira para o app como está construído (veja `apps/mobile`);
mude a linha aqui quando o app mudar.

## Nome, subtítulo, texto promocional, palavras-chave

- **Nome (30):** TALOS
- **Subtítulo (30):** Pessoas e agentes de IA juntos
- **Texto promocional (170):** Converse com seu time e com seus agentes de IA num só lugar. Passe tarefas, acompanhe o que eles fazem, aprove o que importa e fale por voz ou texto, do celular.
- **Palavras-chave (100):** chat de equipe,agentes de ia,assistente,workspace,tarefas,wiki,mensagens de voz,automação,equipe

## Descrição

O TALOS é um espaço de trabalho onde pessoas e agentes de IA trabalham juntos, como um chat de equipe em que alguns colegas são agentes.

**Converse com seus agentes como com colegas.** Mencione um agente num canal ou mande mensagem direto para ele. Ele responde, faz o trabalho com as ferramentas e contas que o seu workspace deu a ele e conta o que fez.

**Mantenha o controle.** Ações sensíveis (um merge, um deploy, um envio) chegam como pedido de aprovação no chat. Você decide; os agentes não fazem além do que você permitiu.

**Trabalhe num lugar só.**
- Canais, mensagens diretas e threads, com arquivos, imagens e mensagens de voz
- Tarefas, quadros, uma wiki e um Drive para o que você e seus agentes produzem
- Rotinas: agentes que fazem um trabalho recorrente no horário e avisam o resultado
- Chamadas de voz com seu time e com seus agentes
- Notificações na tela de bloqueio quando um agente precisa de você

**Seu servidor, sua escolha.** Use o servidor do TALOS ou conecte o app a um servidor que a sua empresa mantém.

**Feito para espaços compartilhados.** Denuncie qualquer mensagem, de uma pessoa ou de um agente, e bloqueie uma pessoa pelo perfil dela. Apague a sua conta pelo app quando quiser.

As respostas dos agentes de IA são geradas por modelos de IA e podem estar erradas. Confira o que importa antes de confiar.

O TALOS exige uma conta. Entre com e-mail, Apple ou Google.

## Categoria e classificação

- **Categoria principal:** Produtividade. **Secundária:** Negócios.
- **Classificação etária:** 18+. Os Termos de Uso exigem 18 anos ou mais; responda ao questionário assim:
  - Violência (animada ou realista), conteúdo sexual ou nudez, palavrões ou humor grosseiro, terror, temas adultos ou sugestivos, álcool, tabaco ou drogas, apostas simuladas, concursos: **Nenhum**.
  - Informação médica ou de tratamento: **Nenhuma**.
  - Acesso irrestrito à web: **Sim** (os agentes navegam na web para quem pede).
  - Conteúdo gerado por usuários / chat com outros usuários: **Sim**.
  - Recursos de IA generativa que produzem conteúdo: **Sim**.
  - Apostas com dinheiro real: **Não**.

## Links

- **URL da Política de Privacidade:** `{{https://talos.app/privacidade}}`
- **Termos de Uso (EULA):** `{{https://talos.app/termos}}` (o app mostra os dois nas telas de entrada)
- **URL de suporte:** `{{página ou endereço de suporte}}`
- **URL de marketing:** `{{https://talos.app}}`

## Privacidade do app ("rótulo de privacidade")

O manifesto de privacidade do app (`ios.privacyManifests` em `apps/mobile/app.config.ts`) declara o mesmo. **Rastreamento: Não.** O app não tem SDK de anúncios, SDK de analytics nem corretor de dados. Todo item abaixo é coletado para o app funcionar (Funcionalidade do app), é **vinculado à conta da pessoa** e **não é usado para rastrear**.

| Tipo de dado | Coletado | Para quê |
| --- | --- | --- |
| Nome | Sim | Perfil da conta |
| Endereço de e-mail | Sim | Entrada e e-mails da conta |
| ID do usuário | Sim | Identificador da conta |
| ID do dispositivo | Sim | Token de notificação push do aparelho |
| Fotos ou vídeos | Sim | Imagens e vídeos que a pessoa envia ou usa como foto |
| Dados de áudio | Sim | Mensagens de voz e chamadas de voz gravadas ou feitas pela pessoa |
| Outro conteúdo do usuário | Sim | Mensagens, arquivos, tarefas e o que os agentes escrevem no workspace |
| Dados de falhas | Sim | Relatórios de erro enviados ao servidor em que o app está conectado, para corrigir problemas |

Não coletados: contatos, localização, saúde, dados financeiros, histórico de navegação, histórico de busca, compras, dados de publicidade. A entrada com Apple ou Google traz o nome e o e-mail que o provedor devolve.

## Notas para a revisão (App Review Information)

- **Entrada obrigatória:** sim. Conta de demonstração: `{{e-mail de demonstração}}` / `{{senha de demonstração}}`, já membro de um workspace chamado `{{nome do workspace}}` que tem um agente de IA configurado, para o revisor conversar com ele.
- Na primeira abertura o app pergunta onde fica o TALOS. Toque em **"Já tenho conta no talos.app"**, no pé da tela.
- **Conteúdo de IA:** as respostas com o nome de um agente são geradas por modelos de IA. Podem ser denunciadas (segure a mensagem e toque em Denunciar). Uma pessoa pode ser bloqueada em Membros (toque na pessoa e em Bloquear). Quem é bloqueado não consegue escrever para quem bloqueou, e as mensagens dele nos canais ficam recolhidas.
- **Apagar a conta:** Você, depois Conta, depois Apagar conta.
- **Permissões:** câmera (fotos, QR codes), microfone (mensagens e chamadas de voz), fotos (escolher uma imagem) e notificações. Todas são pedidas só quando o recurso é usado.
- **Entrar com a Apple** aparece ao lado de Google e e-mail.
- **Criptografia:** só o HTTPS do sistema (`ITSAppUsesNonExemptEncryption` é falso).
- **Live Activities:** quando você manda trabalho para um agente, o andamento aparece na tela bloqueada e na Dynamic Island (o que ele está fazendo, os passos do plano, uma pergunta dele com as respostas em botões, o que ele entregou). Elas podem ser desligadas nos Ajustes do iPhone, TALOS, Live Activities.
