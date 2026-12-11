<p align="right"><a href="https://github.com/TALOSAPP/talos">English</a> · <b>Português</b></p>

<p align="center">
  <a href="https://talos.app"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/talos.png" alt="TALOS" width="112"></a>
</p>

<h1 align="center">TALOS</h1>

<p align="center"><b>Motor autônomo de inteligência para WhatsApp.</b></p>

<p align="center">Instale grátis no seu próprio servidor, ou deixe o nosso time implementar na sua empresa.</p>

<p align="center">
  <a href="https://github.com/TALOSAPP/talos/blob/main/LICENSE"><img alt="Licença: AGPL-3.0" src="https://img.shields.io/badge/licen%C3%A7a-AGPL--3.0-D97706?style=flat-square"></a>
  <a href="#instalar-no-seu-servidor"><img alt="No seu servidor, grátis" src="https://img.shields.io/badge/self--hosted-gr%C3%A1tis-D97706?style=flat-square"></a>
  <a href="https://github.com/orgs/TALOSAPP/packages/container/package/talos"><img alt="Imagem Docker: ghcr.io/talosapp/talos" src="https://img.shields.io/badge/ghcr.io-talosapp%2Ftalos-D97706?style=flat-square&logo=docker&logoColor=black"></a>
  <a href="#o-que-o-talos-faz-diferente"><img alt="14 idiomas" src="https://img.shields.io/badge/idiomas-14-D97706?style=flat-square"></a>
  <a href="https://github.com/TALOSAPP/talos/stargazers"><img alt="Estrelas no GitHub" src="https://img.shields.io/github/stars/TALOSAPP/talos?style=flat-square&logo=github&color=D97706"></a>
</p>

<p align="center">
  <a href="https://apps.apple.com/us/app/talos/id6834280635"><img src="https://img.shields.io/badge/Baixar_na-App_Store-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Baixar o TALOS na App Store"></a>
</p>

<p align="center">
  <a href="https://talos.app">Site</a> ·
  <a href="#instalar-no-seu-servidor">Instalar</a> ·
  <a href="#o-que-o-talos-faz-diferente">Diferenciais</a> ·
  <a href="#telas">Telas</a> ·
  <a href="https://talos.app/docs">Documentação</a> ·
  <a href="#contribuir">Contribuir</a> ·
  <a href="#suporte">Suporte</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/home-desktop-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/home-desktop-light.png">
    <img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/home-desktop-light.png" alt="Início: a agenda do time, o que espera por você, o que está em revisão e os agentes trabalhando agora" width="100%">
  </picture>
</p>

O TALOS junta conversas, tarefas, arquivos, revisões e rotinas num lugar só. Os agentes de IA entram nos grupos como
gente do time: cada um tem um papel, um responsável e um limite de gasto, trabalha à vista de todos e pede o seu ok
antes de qualquer coisa sensível. O **Doug**, braço direito de cada pessoa, toca o time com você: monta o time, divide
o trabalho, cobra prazos e só te chama para o que importa.

## Dois jeitos de ter o TALOS

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Instale no seu servidor, grátis</b><br><br>
      Open source sob a AGPL-3.0: sem chave de licença e sem limite de pessoas. Um comando instala no seu servidor
      Linux, e daí em diante ele se atualiza sozinho.<br><br>
      <code>curl -fsSL https://talos.app/install | sh</code><br><br>
      <a href="#instalar-no-seu-servidor"><b>Como instalar →</b></a>
    </td>
    <td width="50%" valign="top">
      <b>Deixe o nosso time implementar</b><br><br>
      O TALOS não é um SaaS. O nosso time instala num servidor só da sua empresa, monta os agentes para o seu
      negócio e acompanha você.<br><br>
      <a href="https://talos.app/#lista"><b>Entrar na lista de implementação →</b></a>
    </td>
  </tr>
</table>

## O que o TALOS faz diferente

<table>
  <tr>
    <td width="50%" valign="top"><b>Open source, no seu servidor.</b> AGPL-3.0 e grátis para quantas pessoas você quiser. Tudo o que o TALOS guarda fica no seu servidor, no banco SQLite embarcado e no volume de arquivos dele, e as chaves de IA ficam criptografadas e nunca vão para o navegador.</td>
    <td width="50%" valign="top"><b>O Doug, braço direito de cada um.</b> Ele monta o time com você, divide o trabalho, cobra prazos e só te chama para o que importa.</td>
  </tr>
  <tr>
    <td valign="top"><b>Agentes que terminam o trabalho.</b> Eles insistem enquanto há progresso, pedem o app que falta e retomam a tarefa assim que você conecta. Uma linha discreta embaixo da resposta mostra a prova: o arquivo, a tarefa, o link.</td>
    <td valign="top"><b>Qualquer IA, a que você já paga.</b> Claude, ChatGPT (Codex), Gemini, DeepSeek, Kimi, GLM, MiniMax, OpenRouter e outras, pelo seu plano ou por uma chave de API. Quando uma conta chega no limite, a próxima da sua ordem de reserva assume.</td>
  </tr>
  <tr>
    <td valign="top"><b>Computador e navegador para cada agente.</b> Os agentes abrem sites, preenchem formulários, rodam código e editam arquivos num computador que você conecta: o próprio servidor, outro servidor ou o seu Mac. Assista ao vivo ou assuma quando quiser.</td>
    <td valign="top"><b>Você aprova o que importa.</b> Publicar, pagar, fazer deploy: cada um vira um pedido de Sim/Não na conversa, também no celular. Edite uma mensagem antes de ela sair, ou aprove um tipo de ação de vez.</td>
  </tr>
  <tr>
    <td valign="top"><b>Rotinas, e agentes que aprendem.</b> Rotinas rodam no horário, quando algo acontece ou por um webhook. Quando um agente aprende algo ele avisa, e quando o trabalho se repete oferece transformar em rotina num toque.</td>
    <td valign="top"><b>Revisões que fecham o ciclo.</b> Vídeos, capas e peças entram numa revisão com notas no segundo ou no ponto exato. Pessoas e agentes comentam, o agente corrige e o cliente aprova.</td>
  </tr>
  <tr>
    <td valign="top"><b>Um portal do cliente, sem conta.</b> Cada cliente recebe um link para ver o que vem, aprovar ou pedir ajuste. O seu time acompanha cada peça na Gestão de projetos, cliente por cliente, etapa por etapa.</td>
    <td valign="top"><b>WhatsApp, com um agente nele.</b> O seu número de WhatsApp dentro do workspace: conversas, arquivos e áudios, atendidos por um agente quando você quiser e passados para uma pessoa quando importa. Um serviço opcional, que você liga.</td>
  </tr>
  <tr>
    <td valign="top"><b>Conecte os seus apps.</b> Qualquer servidor MCP, mais Gmail, Google Drive, Slack, Instagram e muitos outros pelo Composio. O workspace conecta um app uma vez, e cada agente recebe só o acesso que você der.</td>
    <td valign="top"><b>Tudo num lugar só.</b> Grupos e mensagens diretas, tarefas, quadros, um Drive com documentos, planilhas e apresentações ao vivo, painéis, e Senhas e acessos, guardados para exatamente quem você escolher.</td>
  </tr>
  <tr>
    <td valign="top"><b>Palavras simples, técnica nos bastidores.</b> As telas falam a língua de quem não é técnico. Passos, ferramentas e comandos ficam a um toque, para quem quiser ver.</td>
    <td valign="top"><b>Em toda tela, em 14 idiomas.</b> O app web, os apps de computador para Mac, Windows e Linux, e os de celular para iPhone e Android, em português, inglês, espanhol, francês, alemão, italiano, holandês, japonês, coreano, chinês, indonésio, turco, polonês e russo.</td>
  </tr>
</table>

## Telas

O app web hoje, no claro e no escuro: o GitHub mostra o que combina com o seu tema.

<table>
  <tr>
    <td width="72%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-desktop-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-desktop-light.png">
        <img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-desktop-light.png" alt="Uma conversa com o Doug, com o painel dele aberto ao lado" width="100%">
      </picture>
    </td>
    <td width="28%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-mobile-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-mobile-light.png">
        <img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/ui/chat-mobile-light.png" alt="A mesma conversa com o Doug numa tela do tamanho de um celular" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td><b>Falando com o Doug</b>: escreva, dite ou chame por voz direto do composer.</td>
    <td><b>Na tela do celular</b>: o mesmo app web.</td>
  </tr>
</table>

Mais do que o TALOS faz:

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/home.png" alt="Início: o que espera por você, os agentes trabalhando agora e o que vem a seguir"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/doug.png" alt="Conversa com o Doug: o resumo do dia, grupo por grupo"></td>
  </tr>
  <tr>
    <td><b>Início</b>: o que espera por você e quais agentes estão trabalhando agora.</td>
    <td><b>O Doug</b> conta o que importa e cobra o time por você.</td>
  </tr>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/team.png" alt="Seu time agora: quem trabalha, em quê, e quem espera aprovação"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/portal-overview.png" alt="Todos os clientes de relance: o que precisa de você, o que está em produção, com o cliente e para agendar"></td>
  </tr>
  <tr>
    <td><b>Seu time agora</b>: quem trabalha, em quê, e quem espera por você.</td>
    <td><b>Gestão de projetos</b>: todos os clientes de relance, da produção ao agendamento.</td>
  </tr>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/portal.png" alt="O quadro de um cliente: as peças passam de a fazer para aprovação, com a nota do cliente no cartão"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/whatsapp.png" alt="WhatsApp no workspace, com um agente respondendo um cliente"></td>
  </tr>
  <tr>
    <td><b>O quadro de um cliente</b>: cada peça por etapa, com as notas do cliente.</td>
    <td><b>WhatsApp</b>: o seu número, atendido por um agente ou por você.</td>
  </tr>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/video-review.png" alt="Revisão de vídeo com notas no segundo exato"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/design-review.png" alt="Revisão de peça com notas na imagem"></td>
  </tr>
  <tr>
    <td><b>Revisão de vídeo</b>: notas no segundo exato, de pessoas e agentes.</td>
    <td><b>Revisão de peças</b>: capas e artes aprovadas ou devolvidas com nota.</td>
  </tr>
</table>

**No celular.** O mesmo TALOS no bolso: conversas, aprovações, o time e os avisos, no iPhone e no Android. Os seus
clientes aprovam pelo celular deles, sem conta.

<p align="center">
  <a href="https://apps.apple.com/us/app/talos/id6834280635"><img src="https://img.shields.io/badge/Baixar_na-App_Store-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Baixar o TALOS para iPhone na App Store"></a>
</p>

<table>
  <tr>
    <td width="20%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/phone-home.png" alt="Início no celular"></td>
    <td width="20%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/phone-channel.png" alt="Grupo no celular"></td>
    <td width="20%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/phone-doug.png" alt="Conversa com o Doug no celular"></td>
    <td width="20%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/phone-team.png" alt="Seu time agora no celular"></td>
    <td width="20%"><img src="https://raw.githubusercontent.com/TALOSAPP/.github/main/media/pt/client-portal.png" alt="A página de aprovação do cliente: um post esperando, com Aprovar e Pedir ajuste"></td>
  </tr>
  <tr>
    <td>Início</td>
    <td>Um grupo</td>
    <td>O Doug</td>
    <td>Seu time</td>
    <td>O link do cliente</td>
  </tr>
</table>

## Instalar no seu servidor

No servidor, rode:

```sh
curl -fsSL https://talos.app/install | sh
```

O instalador fala português do Brasil ou inglês, pelo idioma do servidor, e português quando ele não diz nenhum. Para
escolher, acrescente `-s -- --lang pt` (ou `en`).

**O que você precisa**

- **Um servidor Linux de 64 bits**, x64 ou arm64. Para começar com um time pequeno: 2 vCPUs, 4 GB de RAM e 20 GB de
  disco. Alpine e outros sistemas com musl seguem o passo a passo manual. Um Mac com Docker Desktop, OrbStack ou
  Colima serve para experimentar, e no Windows ele roda dentro do WSL 2.
- **Nada mais instalado.** O instalador prepara o Docker e o plugin Compose quando faltam (pergunta antes) e baixa o
  Bun com que roda o assistente. Sem conta nem token do GitHub: a imagem, `ghcr.io/talosapp/talos` (amd64 e
  arm64), é pública.
- **Um jeito de entrar, para o celular e o time.** Uma conta grátis no [Tailscale](https://tailscale.com) (HTTPS
  privado, sem domínio e sem porta aberta), ou um domínio apontado para o servidor, com as portas 80 e 443 abertas.
  Sem nenhum dos dois, o TALOS fica só no servidor, o que basta para experimentar.

**O que ele pergunta** (Enter aceita o padrão)

1. Como as pessoas chegam ao TALOS: pelo Tailscale (aperte 1 e depois Enter na pergunta da chave, e entre pelo link
   ou QR code que aparece), por um domínio público com HTTPS, ou só nesta máquina. Enter sozinho fica com só nesta
   máquina: o assistente mostra o túnel SSH que abre o TALOS do seu computador, e rodar de novo depois deixa escolher
   o Tailscale ou um domínio.
2. E-mail para convites e redefinição de senha: deixar para depois, ou usar SMTP ou uma API compatível com a Resend.
3. Se este servidor também vai ser o computador dos seus agentes, e se instala o que as telas e os navegadores deles
   precisam.
4. Se envia estatísticas de uso anônimas: só contagens, nunca mensagens, arquivos, nomes ou sites.

No fim ele mostra o endereço do seu TALOS e um QR code para o app do celular, com os links dos apps de iPhone,
Android e computador. Abra o endereço e crie a primeira conta: ela vira a dona do servidor, e depois dela as pessoas
entram por convite. Então coloque a sua IA: uma chave de API, ou o plano que você já paga.

**Ele se atualiza sozinho.** A cada 5 minutos o serviço `updater` procura uma versão nova. Ele a instala, deixa os
agentes pararem no próximo passo e volta para a versão anterior se a nova não subir bem. `AUTO_UPDATE=off` no `.env`
desliga.

**Os apps.** Os apps de computador para [Mac](https://talos.app/download?system=mac),
[Windows](https://talos.app/download?system=windows) e [Linux](https://talos.app/download?system=linux) abrem o
seu servidor numa janela própria. No celular, o app do iPhone está na
[App Store](https://apps.apple.com/us/app/talos/id6834280635), e [talos.app/download](https://talos.app/download)
tem o do Android como APK. Aponte qualquer um deles para o seu servidor com o QR code da instalação.

<details>
<summary><b>Dicas de instalação</b></summary>

<br>

- **Comece num servidor novo** e rode o comando como root ou com um usuário que tenha `sudo`: ele se roda de novo com
  `sudo` quando precisa do Docker ou prepara o computador dos agentes.
- **Vai usar um domínio?** Antes de instalar, crie um registro DNS `A` (`AAAA` para IPv6) apontando o nome para o IP
  público do servidor, e abra as portas 80 e 443. Um endereço IP sozinho não consegue certificado HTTPS.
- **Vai usar o Tailscale?** Instale no seu computador e no celular, na mesma conta. Quando o assistente pedir, ligue o
  MagicDNS e o HTTPS no painel do Tailscale. Depois, na página Machines, abra o menu **⋯** do servidor e escolha
  **Disable Key Expiry**, senão ele sai da sua rede quando a chave vence (depois de 180 dias, por padrão).
- **Debian ou Ubuntu** (com `apt-get`) deixam o instalador preparar também o computador dos agentes no servidor. A
  tela de cada agente usa cerca de 0,2 GB de memória e o navegador dele mais 0,6 GB, então dê mais RAM para um time
  maior. No Debian 13 cada agente ganha um usuário próprio do sistema; no Ubuntu eles dividem um usuário (modo
  simples).
- **Sem terminal** (cloud-init, por exemplo)? Passe uma chave de autenticação do Tailscale:
  `curl -fsSL https://talos.app/install | sh -s -- --yes --tailscale-key tskey-auth-…`
- **Quer ver antes?** `curl -fsSL https://talos.app/install | sh -s -- --plan` mostra o que o instalador faria, sem
  fazer nada.
- **Guarde uma cópia do `.env`**, separada do banco: o `TALOS_SECRET` dele criptografa as chaves guardadas no
  banco, e sem ele elas não podem ser lidas.
- **Só quer experimentar no seu computador?** O app de computador para Mac e Windows roda o TALOS no próprio
  computador, sem Docker.

</details>

Todas as configurações, os serviços opcionais (WhatsApp, backups, voz) e o que fazer quando algo falha estão no
[SELF_HOSTING.md](https://github.com/TALOSAPP/talos/blob/main/SELF_HOSTING.md) (em inglês). O guia de instalação:
[talos.app/docs/install-on-a-server](https://talos.app/docs/install-on-a-server).

## Quer que o nosso time implemente na sua empresa?

O TALOS não é um SaaS: é software com serviço. O nosso time instala num servidor só da sua empresa, monta o Doug e
os agentes para o seu negócio e acompanha você. Deixe seu e-mail na lista de implementação e a gente entra em
contato.

<p align="center"><a href="https://talos.app/#lista"><b>Entrar na lista de implementação em talos.app →</b></a></p>

Dúvidas antes? Escreva para [dev@talos.app](mailto:dev@talos.app).

## Contribuir

O TALOS é feito às claras, e qualquer pessoa pode ajudar. Faça um fork, faça a mudança com testes, assine cada commit
(`git commit -s`) e abra um PR para o `main`: o que entra aqui chega a todo servidor que se atualiza. O passo a passo
está no [CONTRIBUTING.md](https://github.com/TALOSAPP/talos/blob/main/.github/CONTRIBUTING.md#português), e as
regras de engenharia, para pessoas e agentes de código, no [CLAUDE.md](https://github.com/TALOSAPP/talos/blob/main/CLAUDE.md).

## Suporte

- **Dúvidas, problemas e ideias:** [Issues no GitHub](https://github.com/TALOSAPP/talos/issues).
- **E-mail:** [dev@talos.app](mailto:dev@talos.app).
- **Problemas de segurança:** em particular, nunca numa issue pública. Veja o
  [SECURITY.md](https://github.com/TALOSAPP/talos/blob/main/SECURITY.md).
- **Documentação:** [talos.app/docs](https://talos.app/docs).

## Licença e créditos

O TALOS é software livre sob a licença [AGPL-3.0](https://github.com/TALOSAPP/talos/blob/main/LICENSE). Baseado
no [agentes.chat](https://agentes.chat), da Codari Global, LLC
([NOTICE](https://github.com/TALOSAPP/talos/blob/main/NOTICE)).

<sub>[talos.app](https://talos.app) · [Termos](https://talos.app/termos) · [Privacidade](https://talos.app/privacidade)</sub>
