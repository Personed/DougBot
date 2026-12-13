# TALOS no seu servidor: guia para quem foi convidado

Você foi convidado para o TALOS, o workspace onde pessoas e agentes de IA trabalham juntos. Com este convite você pode
rodar o TALOS no seu próprio servidor e usar o app no celular. Para ver o código e mandar correções (PRs), aceite o
convite do GitHub para a organização **TALOSAPP**, se recebeu um.

Quer experimentar antes? O app para Mac e Windows (https://talos.app/download) roda o TALOS no seu computador na
hora. Ele para quando o computador dorme: para os agentes trabalharem a qualquer hora, instale num servidor, como abaixo.

## 1. Instale num servidor

O que você precisa:

- Um servidor Linux de 64 bits: amd64, ou arm64 (como a Ampere A1 da Oracle) quando a imagem publicada já trouxer as duas
  plataformas (`docker manifest inspect ghcr.io/talosapp/talos:latest` lista `arm64`). Para começar: 2 vCPUs, 4 GB de RAM e 20 GB de disco.
- Para usar do celular: uma conta grátis no [Tailscale](https://login.tailscale.com/start), para ter HTTPS privado sem
  domínio nem porta aberta. Ou um domínio apontado para o servidor, com as portas 80 e 443 abertas. Sem nenhum dos dois,
  o TALOS fica só no servidor, e você abre no seu computador por um túnel SSH.

No servidor, rode:

```sh
curl -fsSL https://talos.app/install | sh
```

Ele instala o Docker se faltar e faz algumas perguntas: Enter aceita o padrão em cada uma. Não precisa de conta no
GitHub: a imagem do TALOS é pública. A primeira pergunta é como as pessoas acessam: o padrão é **Só nesta máquina**.
Para o Tailscale, tecle 1 e Enter, e aperte Enter na pergunta da chave: aparece um link (e um QR code) para entrar na
sua conta e aprovar o servidor. Se o HTTPS da sua rede estiver desligado, o instalador mostra o link para ligar e
espera. Depois instale o [Tailscale](https://tailscale.com/download) no seu computador, na mesma conta. Se o Tailscale
não entrar (ninguém abriu o link, chave recusada), o TALOS liga só nesta máquina e o instalador diz como tentar de
novo.

Sem terminal interativo (cloud-init, por exemplo) não há quem abra o link: para o Tailscale, passe uma auth key dele.

```sh
curl -fsSL https://talos.app/install | sh -s -- --yes --tailscale-key tskey-auth-…
```

No fim ele mostra o endereço do seu TALOS (com Tailscale ou domínio, também um QR code). Para criar a primeira conta,
abra o link protegido de dono impresso no log do servidor (`docker compose logs talos`), ou antes configure
`TALOS_ADMIN_EMAIL` e `TALOS_ADMIN_PASSWORD`. A primeira conta vira a dona do servidor.

## 2. O app no celular

1. iPhone: entre no TestFlight pelo link que o instalador mostra no fim e instale o **TALOS**. Android: o APK
   do mesmo fim de instalação.
2. Se o seu servidor está no Tailscale, instale o app do Tailscale no celular e entre na mesma conta.
3. No app, em **Onde fica o seu TALOS?**, toque em **Meu servidor** e escaneie o QR code (ou digite o endereço do
   seu servidor). No site, **Abrir no celular** (no menu da sua conta) mostra um QR code que já entra logado.

## 3. Agentes, templates e o computador dos agentes

Já vêm no TALOS o Doug (o seu braço direito), o **time Doug** (os agentes da casa e as habilidades deles; a lista
de times mostra quantos vêm na sua imagem),
os bots e as integrações. Num workspace de empresa, o time Doug inteiro é o primeiro da lista de times prontos, e os
times por negócio são recortes dele; o workspace pessoal tem os times dele. Quem já tinha o servidor instalado passa a
ver o time depois da atualização, e os agentes criados antes continuam como estavam.

Os textos do time vão dentro da imagem, que é pública: quem a baixa, e quem administra o servidor, consegue lê-los no
disco. Dentro do TALOS eles não aparecem nas telas nem na API, e os agentes não os repassam. `DOUG_TEAM_TEXTS=off`
no `.env` desliga o time. Uma imagem que você monta do código não os traz.

As chaves de IA (Claude, OpenAI, Gemini e outras) você coloca em **Configurações › IA e uso**: ficam criptografadas no
seu servidor.

Os agentes trabalham num computador: o próprio servidor (o instalador oferece isso), uma outra VPS sua ou o seu Mac. Para
conectar outro, vá em **Configurações › Computadores › Conectar computador** e rode o comando que aparece.

## 4. Atualizar

O talos.app roda sempre a versão mais nova, e a imagem que você baixa é a mesma depois de ela já estar funcionando lá.
O seu servidor se atualiza sozinho: o serviço `updater` olha a cada 5 minutos, e quando sai uma versão nova ele a
instala, espera os agentes pararem no próximo passo e volta para a anterior se a nova não subir bem
([doug-0077](adr/doug-0077-self-host-updates.md)). `docker compose logs updater` mostra o que ele fez, e
`AUTO_UPDATE=off` no `.env` desliga. Vale para Linux, Mac (Docker Desktop, OrbStack, Colima) e Windows (Docker
Desktop, pelo WSL 2 ou pelo PowerShell). O servidor que roda dentro do app TALOS, no Mac ou no Windows, se atualiza
junto com o app, de madrugada.

Um servidor instalado antes do atualizador precisa de uma última atualização à mão, que já o traz. Na pasta da
instalação (`/opt/talos`, ou `~/talos`):

```sh
curl -fsSLO https://talos.app/install/docker-compose.yml
docker compose pull && docker compose up -d
```

Se responder "permission denied" (uma instalação feita com sudo deixa o `.env` só para o administrador), ponha `sudo`
antes do `curl` e de cada `docker compose`.

As suas configurações ficam no `.env` e não se perdem.

## 5. Mandar uma correção

Achou um problema ou quer melhorar algo? Faça um fork, mude, assine os commits com `git commit -s` e abra um PR para
`TALOSAPP/talos`. O passo a passo está em [.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md). Quando o PR entra,
a mudança chega no talos.app e em todo servidor que atualizar.

## Bom saber

- O TALOS é AGPL-3.0. Você recebe o código sob essa licença; o convite é para mantermos um grupo próximo, não um
  segredo.
- Problemas: abra uma issue em https://github.com/TALOSAPP/talos/issues.
