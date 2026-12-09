/**
 * Everything the setup says, in Brazilian Portuguese: `en.ts` key for key. Written for someone who never set up a
 * server: short sentences, no jargon where a plain word does. What the person has to find on another screen keeps
 * that screen's own words ("Enable HTTPS" in Tailscale's console, "Trocar" in the phone app).
 */
import type { Text } from "./en";

export const pt: Text = {
  term: {
    yes: "Sim",
    no: "Não",
    yesKey: "s",
    canceled: "Cancelado",
    stopped: "Interrompido",
    answerNeeded: "É preciso responder.",
  },

  number: (value) => value.replace(".", ","),

  options: {
    unreadable: (message) => `Não entendi as opções (${message}). Rode com --help para ver as opções.`,
    unknown: (option) => `A opção '${option}' não existe. Rode com --help para ver as opções.`,
    value: (message) =>
      `Uma opção está sem valor, ou com um valor que ela não aceita (${message}). Rode com --help para ver as opções.`,
    unexpected: (message) => `Há um texto solto no comando (${message}). Rode com --help para ver as opções.`,
    lang: "--lang é pt ou en.",
    langEnv: "DOUGBOT_LANG é pt ou en.",
    network: "--network é tailscale, domain ou local.",
    email: "--email é skip, smtp ou api.",
    computer: "--computer é yes ou no.",
    computerCommands: "--computer-commands é yes ou no.",
    requirements: (list) => `--requirements é all, none ou alguns de ${list} (separados por vírgula).`,
    telemetry: "--telemetry é on ou off.",
    timeout: "--timeout é um número de segundos.",
    seeHelp: "Rode com --help para ver as opções.",
  },

  help: (guide, tag, hostname, apiUrl, sender, keys, simpleUser, requirements) =>
    `Instalação do DougBot: o seu próprio DougBot, com Docker, na pasta atual.

Uso: curl -fsSL https://dougbot.app/install | sh -s -- [opções]

Ele pergunta só o que precisa e preenche só o que falta, então rodar de novo não estraga nada.

  --lang <pt|en>                      O idioma da instalação. Sem a opção: DOUGBOT_LANG, senão o
                                      idioma deste computador, e português quando ele não diz nenhum.
  --network <tailscale|domain|local>  Como as pessoas acessam. local (o padrão): http://localhost, só
                                      nesta máquina (num servidor, por um túnel SSH). tailscale:
                                      endereço privado e seguro na sua rede do Tailscale, sem domínio
                                      nem porta aberta. domain: um domínio público, com o Caddy nas
                                      portas 80 e 443. Sem a opção, fica o que o .env já diz (um
                                      PUBLIC_URL seu, de nginx ou túnel, também); com só a
                                      --tailscale-key, tailscale.
  --tailscale-key <chave>             Chave de acesso (tskey-auth-…) ou segredo de cliente OAuth
                                      (tskey-client-…)
  --tailscale-tag <tag:nome>          A tag de um segredo de cliente OAuth (padrão ${tag})
  --hostname <nome>                   O nome do servidor na rede do Tailscale (padrão ${hostname})
  --domain <endereço>                 O domínio público, com --network domain
  --email <skip|smtp|api>             E-mail para convites e troca de senha (padrão skip: sem e-mail)
  --smtp-url <url>                    smtps://usuario:senha@smtp.exemplo.com:465
  --email-api-key <chave>             Chave de uma API compatível com a Resend (MillionSend, Resend)
  --email-api-url <url>               O endereço dessa API (padrão ${apiUrl})
  --email-from <remetente>            "${sender}"
  --computer <yes|no>                 Usar esta máquina como o computador dos seus agentes. O padrão é
                                      sim num Mac, e no Linux como root com systemd (feito com
                                      BPF_FRAMEWORK), apt-get e 4 GB de memória ou mais.
  --computer-commands <yes|no>        Se os agentes podem rodar comandos lá (padrão yes. Num Mac eles
                                      trabalham como você; no Linux cada agente tem o próprio usuário).
                                      Linux sem BPF_FRAMEWORK (Ubuntu) oferece o modo simples: todos
                                      os agentes como o usuário ${simpleUser}, sem sudo
  --requirements <all|none|lista>     O que instalar para os agentes quando faltar, sem perguntar:
                                      ${requirements} (padrão: pergunta uma vez, sim)
  --telemetry <on|off>                Enviar estatísticas de uso anônimas ao DougBot (padrão on)
  --typesafe-key <chave>              Chave da TypeSafe para o Jev, ou uma chave da OpenRouter
                                      (sk-or-…), opcional (${keys})
  --owner-claim <sha256>              Para um servidor que você monta para outra pessoa: o SHA-256
                                      (64 hex) do código do link do dono, como OWNER_CLAIM_SHA256. Só
                                      <endereço>/owner#claim=<código> cria a primeira conta.
  --invite <código>                   O código do convite do DougBot que trouxe esta instalação, como
                                      TELEMETRY_INVITE: o relatório diário de uso leva o código, e quem
                                      convidou vê as contagens deste servidor. Nunca nomes ou conteúdo.
  --operator-port <porta>             Liga a API de operador, para a sua própria automação: um
                                      OPERATOR_API_TOKEN no .env (criado uma vez, nunca mostrado) e um
                                      docker-compose.override.yml publicando em 127.0.0.1:<porta>.
  --no-start                          Grava o .env e o docker-compose.yml e não liga nada
  --timeout <segundos>                Quanto cada espera pode durar (padrão 300)
  --tailscale-status <arquivo|->      Termina a partir de \`tailscale status --json\` (instalação de
                                      dentro da imagem)
  --dry-run                           Mostra o plano e não muda nada
  --json                              Sem perguntas. O resultado em JSON na saída padrão, o andamento
                                      na saída de erro
  -h, --help

Toda opção também pode vir do ambiente: DOUGBOT_SETUP_<OPÇÃO>, como
DOUGBOT_SETUP_TAILSCALE_KEY=tskey-auth-… Sem um terminal, as respostas são lidas uma por linha da
entrada padrão, e uma linha vazia ou o fim da entrada fica com o padrão.

Guia: ${guide}`,

  answers: {
    tailscaleApiToken:
      "isso é um token de API. Cole uma chave de acesso (tskey-auth-…) ou um segredo de cliente OAuth (tskey-client-…).",
    tailscaleKey:
      "isso não é uma chave do Tailscale: ela começa com tskey-auth- (ou tskey-client-, no caso de um segredo de cliente OAuth) e não tem espaços.",
    tag: "uma tag é escrita assim: tag:dougbot.",
    hostname: "o nome do aparelho só tem letras minúsculas, números e hífens, como dougbot.",
    domainTailnet: "um nome ts.net vem do Tailscale: escolha Tailscale.",
    domainAddress: (localChoice) =>
      `um endereço IP não consegue certificado HTTPS, e o DougBot não abre sem ele. Use um domínio (um subdomínio de um que você já tem serve), ou pare aqui (Ctrl-C), rode a instalação de novo e escolha o Tailscale (HTTPS privado, sem precisar de domínio) ou "${localChoice}", que você acessa do seu computador por um túnel SSH.`,
    domain: "isso não é um domínio como chat.exemplo.com.",
    smtpUrl:
      "isso não é um endereço SMTP como smtps://usuario:senha@smtp.exemplo.com:465 (caracteres especiais no usuário e na senha vão codificados, com %).",
    httpUrl: "isso não é um endereço como https://api.resend.com.",
    emailFrom: (example) => `isso não é um remetente como "${example}".`,
    ownerClaim: "é o SHA-256 do código do link do dono, com 64 caracteres hexadecimais.",
    invite: "é o código do convite, de 8 a 64 letras, números, - ou _.",
    port: "é uma porta, de 1 a 65535.",
    jevKey: (keys, openRouterKeys) =>
      `a chave não está inteira. Copie de novo em ${keys}, ou em ${openRouterKeys} se for uma chave da OpenRouter.`,
  },

  envHeader: (guide) => `# Configurações do DougBot, gravadas pelo instalador (pode rodar de novo sem medo). O guia:
# ${guide}. O DOUGBOT_SECRET protege as chaves guardadas no
# banco de dados: faça uma cópia dele separada do banco e nunca o troque.
`,

  tailscale: {
    magicDnsError:
      "O MagicDNS está desligado na sua rede do Tailscale, então os aparelhos não acham este servidor pelo nome.",
    magicDnsFix: (dns) => `Abra ${dns} e clique em "Enable MagicDNS".`,
    httpsError: "Os certificados HTTPS estão desligados na sua rede do Tailscale.",
    httpsFix: (dns) => `Abra ${dns}, em "HTTPS Certificates" clique em "Enable HTTPS" e confirme.`,
    keyError: "O Tailscale recusou a chave: ela venceu, foi cancelada ou era de uso único e já foi usada.",
    keyFix: (keys) =>
      `Crie uma nova em ${keys} (botão "Generate auth key") e rode a instalação de novo com ela: --network tailscale --tailscale-key tskey-auth-….`,
    keyMissingError: "O Tailscale precisa de uma chave para colocar este servidor na sua rede.",
    keyMissingFix: (keys) =>
      `Crie uma em ${keys} (botão "Generate auth key") e passe para a instalação: --tailscale-key tskey-auth-… (ou DOUGBOT_SETUP_TAILSCALE_KEY). Num terminal, a instalação também entra por um link.`,
    approvalError: "Este servidor está esperando aprovação na sua rede do Tailscale.",
    approvalFix: (machines) =>
      `Abra ${machines}, ache o servidor marcado como "Needs approval" e escolha Approve no menu … dele. Uma chave já pré-aprovada pula este passo.`,
    tagError: (tag) => `O Tailscale recusou a tag ${tag} para esta chave.`,
    tagFix: (policy) =>
      `Passe a tag com que o cliente OAuth foi criado (--tailscale-tag) e liste essa tag em "tagOwners", em ${policy}.`,

    introTitle: "Tailscale (grátis)",
    intro: (hostname) =>
      `Seu servidor ganha um endereço privado, https://${hostname}.<sua rede>.ts.net, com cadeado de segurança. Só os seus aparelhos (a sua rede do Tailscale) chegam nele: sem comprar domínio e sem abrir porta.`,
    twoWays: "Dois jeitos de ligar este servidor",
    byLink:
      "O mais fácil: aperte Enter. Aparecem um link e um QR code: abra, entre (ou crie a conta) e aprove este servidor.",
    byKey: (keys) => `Com uma chave: crie em ${keys} (botão "Generate auth key") e cole aqui.`,
    console: "No painel do Tailscale (em inglês)",
    consoleDns: (dns) =>
      `Página DNS, ${dns}: se aparecer "Enable MagicDNS", clique. Em "HTTPS Certificates", clique em "Enable HTTPS" e confirme.`,
    consoleKeys: (keys) =>
      `Página Keys, ${keys}: clique em "Generate auth key", copie a chave (tskey-auth-…) e cole abaixo.`,
    consoleKeysFlag: (keys) =>
      `Página Keys, ${keys}: clique em "Generate auth key", copie a chave (tskey-auth-…) e passe para a instalação com --tailscale-key.`,
    orLocal: (command) => `Ou instale sem o Tailscale, em "Só nesta máquina" (--network local):\n$ ${command}`,
    askKeyOrLink: "Cole uma chave do Tailscale, ou aperte Enter para entrar por um link",
    askNewKeyOrLink: "Cole uma chave nova, ou aperte Enter para entrar por um link",
    askKey: "Cole a chave do Tailscale",
    enterIsLink: "Enter = entrar por um link",
    withLink: "Entrar por um link",
    starting: "Ligando o Tailscale (docker compose up -d tailscale)",
    joined: (host) => `Na sua rede do Tailscale como ${host}`,
    renamed: (host) => `Nome trocado na sua rede do Tailscale: ${host}`,
    certificateReady: "Certificado HTTPS pronto",
    linkError: (why) => `O Tailscale não deu um link de entrada: ${why}`,
    linkFix: (keys) =>
      `Rode a instalação de novo e escolha Tailscale, ou crie uma chave em ${keys} e passe assim: --network tailscale --tailscale-key tskey-auth-….`,
    gettingLink: "Buscando o seu link de entrada do Tailscale",
    linkReady: "Link de entrada pronto",
    linkHeading: "Entre no Tailscale (grátis) para ligar este servidor: abra este link, ou leia o QR code",
    linkNote: "Crie a conta ou entre por lá e aperte Connect. Aqui continua sozinho.",
    waitingSignIn: (minutes) => `Esperando você entrar (até ${minutes} minutos)`,
    nobodySignedIn: (minutes) => `Ninguém entrou no Tailscale em ${minutes} minutos.`,
    newLinkFix: "Rode a instalação de novo e escolha Tailscale: aparece um link novo.",
    signedIn: "Você entrou no Tailscale",
    goingOn: (why) => `${why} O DougBot vai ligar sem o Tailscale.`,
    laterTitle: "O Tailscale ficou para depois",
    upHere: (url, tunnel) =>
      `O DougBot está no ar só nesta máquina, em ${url}. Se isto é um servidor, abra no seu computador por um túnel SSH:\n$ ${tunnel}`,
    upBefore: (url) => `O DougBot está no ar pelo acesso de antes, em ${url}.`,
    again: (command) => `Para tentar o Tailscale de novo, rode a instalação e escolha Tailscale:\n$ ${command}`,
    endsWithout: "O DougBot está no ar, sem o Tailscale",
    canceledWithout: (command) =>
      `Para instalar sem o Tailscale, rode a instalação de novo e escolha "Só nesta máquina" (--network local):\n$ ${command}`,
    canceledBefore: (command) =>
      `O acesso de antes continua no .env. Para voltar a ele, rode a instalação de novo:\n$ ${command}`,
    settingGoesOn: "A instalação continua assim que isso for ligado.",
    waitingSetting: "Esperando você ligar essa opção",
    waitingApproval: "Esperando a aprovação",
    approvalStep: (machines) =>
      `Abra ${machines}, ache o servidor marcado como "Needs approval" e escolha Approve no menu … dele.`,
    waitingJoin: "Esperando o Tailscale entrar na sua rede",
    joinTimeout: "O Tailscale não entrou na sua rede a tempo.",
    joinTimeoutFix:
      "O comando docker compose logs tailscale mostra o motivo. Depois de resolver, rode a instalação de novo (--timeout espera mais).",
    applyingProxy: "Ligando o acesso por HTTPS (docker compose restart tailscale)",
    serveError: "O Tailscale não ligou o acesso por HTTPS deste servidor.",
    serveFix:
      'O comando docker compose logs tailscale mostra o motivo (as linhas com "serve proxy"). Depois de resolver, rode a instalação de novo.',
    gettingCertificate: (host) => `Buscando o certificado HTTPS de ${host}`,
    certificateError: (host, why) => `O Tailscale não conseguiu um certificado HTTPS para ${host}: ${why}`,
    certificateFix: (dns) =>
      `Confira se o HTTPS está ligado (${dns}, "HTTPS Certificates") e rode a instalação de novo. O Let's Encrypt limita quantas vezes um nome ganha certificado: depois de muitas tentativas, espere algumas horas.`,
    notYet: "O Tailscale ainda não entrou na sua rede.",
    notYetFix:
      "Espere um minuto e rode o mesmo comando de novo. Para ver o que ele está fazendo, rode docker compose logs tailscale.",
    noEnvError: "Não há um arquivo .env aqui.",
    noEnvFix: 'Rode na pasta onde estão o seu .env e o docker-compose.yml (é para isso que serve o -v "$PWD":/work).',
    statusPlan: (url) => `.env: PUBLIC_URL=${url}`,
    statusPlanKey: (url) => `.env: PUBLIC_URL=${url}, TS_AUTHKEY esvaziada`,
    statusStart: "Rode docker compose up -d: isso liga o app com este endereço.",
  },

  docker: {
    missingError: "O Docker não está instalado.",
    missingFixLinux:
      "Instale com o script do próprio Docker, curl -fsSL https://get.docker.com | sudo sh, e rode a instalação de novo.",
    missingFixDesktop: (url) => `Instale o Docker Desktop (${url}), abra o programa e rode a instalação de novo.`,
    composeError: "O Docker Compose v2 (docker compose) não está instalado.",
    composeFixLinux:
      "Instale com o script do próprio Docker, curl -fsSL https://get.docker.com | sudo sh (ele já traz o Compose), ou veja https://docs.docker.com/compose/install/linux/. Depois rode a instalação de novo.",
    composeFixMac:
      "O Docker Desktop e o OrbStack já trazem o Compose: atualize o que você usa. Com o Colima: brew install docker-compose, depois mkdir -p ~/.docker/cli-plugins e ln -sfn $(brew --prefix)/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose. Depois rode a instalação de novo.",
    composeFixWindows: "Atualize o Docker Desktop, que já traz o Compose, e rode a instalação de novo.",
    oldError: (version, min) =>
      `O Docker Compose ${version} é antigo demais: este arquivo precisa da versão ${min} ou mais nova.`,
    oldFixLinux:
      "Atualize o Docker (no Debian ou Ubuntu com o repositório do Docker: sudo apt-get update && sudo apt-get install docker-compose-plugin) e rode a instalação de novo.",
    oldFixWindows: "Atualize o Docker Desktop e rode a instalação de novo.",
    downError: "O Docker está instalado, mas não está ligado.",
    downFixLinux: "Ligue com sudo systemctl start docker e rode a instalação de novo.",
    downFixMac: "Abra o Docker Desktop ou o OrbStack, ou rode colima start, espere ligar e rode a instalação de novo.",
    downFixWindows: "Abra o Docker Desktop, espere ele dizer que está rodando e rode a instalação de novo.",
    permissionError: "O seu usuário não tem permissão para usar o Docker (permission denied em /var/run/docker.sock).",
    permissionFix:
      "Coloque o seu usuário no grupo docker, sudo usermod -aG docker $USER, saia e entre de novo na máquina e rode a instalação.",
    portWebError: (port) =>
      `A porta ${port} desta máquina está sendo usada por outro programa, e um domínio público precisa das portas 80 e 443.`,
    portWebFix: (who) => `Feche esse programa (o comando ${who} mostra qual é) e rode a instalação de novo.`,
    portError: (port) => `A porta ${port} desta máquina está sendo usada por outro programa.`,
    portFix: (who) =>
      `Escolha uma porta livre no .env (HOST_PORT=3001), ou feche esse programa (o comando ${who} mostra qual é), e rode a instalação de novo.`,
    anImage: "uma imagem",
    refusedError: (image) => `O Docker não conseguiu baixar ${image}: o repositório recusou.`,
    refusedFix: (registry) =>
      `A imagem pode ser privada: entre com docker login ${registry} (com um token que pode ler pacotes), ou coloque em DOUGBOT_IMAGE, no .env, uma imagem que este computador consiga baixar. Depois rode a instalação de novo.`,
    found: (engine, compose) => `Docker ${engine} com Compose ${compose}`,
    runAgain: "Rode a instalação de novo.",
    upFailed: (why) => `O comando docker compose up falhou: ${why}`,
    upFix: "Resolva o que as linhas acima dizem e rode a instalação de novo.",
  },

  disk: {
    roomLinux:
      "Libere espaço (docker system prune apaga imagens sem uso) ou aumente o disco desta máquina (20 GB ou mais é confortável)",
    roomDesktop:
      "Aqui o Docker tem um disco só dele. Docker Desktop: aumente em Settings › Resources › Virtual disk limit. Colima: colima stop e depois colima start --disk 40. OrbStack: libere espaço neste computador. docker system prune apaga imagens sem uso",
    lowError: (free, need) =>
      `Falta espaço em disco: o Docker tem ${free} GB livres, e baixar o DougBot precisa de uns ${need} GB.`,
    lowFix: (room) => `${room}. Depois rode a instalação de novo: suas respostas ficam guardadas no .env.`,
    fullError: "Esta máquina ficou sem espaço em disco (No space left on device).",
    fullFix: (room) => `${room}. Depois rode a instalação de novo.`,
    checking: "Conferindo o espaço em disco do Docker",
    free: (free) => `Espaço em disco: ${free} GB livres para o Docker`,
  },

  app: {
    configError: "O app recusou a configuração.",
    configErrorWith: (issues) => `O app recusou a configuração: ${issues}.`,
    configFix: (service) =>
      `Corrija esses valores no .env e rode a instalação de novo. O comando docker compose logs ${service} mostra a mensagem inteira.`,
    passwordError: "O banco de dados daqui é de uma instalação anterior e recusa a senha (POSTGRES_PASSWORD) do .env.",
    passwordFix: (user, service) =>
      `Seus dados continuam aí. O melhor: coloque de volta nesta pasta o .env da instalação anterior (ele também tem o DOUGBOT_SECRET que abre as suas chaves salvas) e rode a instalação de novo. Se esse arquivo se perdeu, passe a senha nova para o banco: docker compose exec postgres psql -U ${user} -d postgres -c '\\password ${user}' (digite o POSTGRES_PASSWORD do .env) e depois docker compose up -d --force-recreate ${service}. As chaves de IA salvas antes disso precisam ser digitadas de novo.`,
    upstreamFolderError: (dir) =>
      `${dir} é uma instalação do projeto original (github.com/agentes-chat/agentes-chat), e o DougBot não abre o banco de dados dela: os bancos dos dois projetos se separaram em novembro de 2026.`,
    upstreamFolderFix:
      "Nada aqui foi mudado, e essa instalação continua funcionando como está. Instale o DougBot numa pasta só dele: rode o instalador de novo sem --dir (ele instala em ~/dougbot, ou /opt/dougbot como root), ou com --dir e uma pasta vazia.",
    otherBuildError:
      "O banco de dados desta pasta foi criado por outra versão (o projeto original, github.com/agentes-chat/agentes-chat, ou um fork dele), e o DougBot não consegue abri-lo: os bancos se separaram.",
    otherBuildFix: (service) =>
      `Seus dados continuam intactos. Libere as portas com docker compose stop ${service} nesta pasta e instale o DougBot numa pasta só dele: rode o instalador de novo com --dir ~/dougbot (ou outra pasta vazia). Para voltar a rodar o projeto original aqui, recoloque o arquivo do compose dele: curl -fsSLO https://agentes.chat/install/docker-compose.yml e depois docker compose up -d.`,
    healthError: (seconds) => `O app não respondeu em /api/health depois de ${seconds} segundos.`,
    healthFix: (service) =>
      `O comando docker compose logs ${service} mostra o motivo. Depois de resolver, rode a instalação de novo (--timeout espera mais).`,
    starting: "Ligando o DougBot (docker compose up -d)",
    startingDetail: "Na primeira vez ele baixa cerca de 1,5 GB, que ocupam uns 6 GB de disco.",
    startingPrivately: "Ligando o DougBot primeiro só para você (docker compose up -d)",
    up: (version) => `DougBot ${version} está no ar`,
    upHere: (version) => `DougBot ${version} está no ar, por enquanto só neste servidor`,
    waiting: "Esperando o DougBot responder",
  },

  telemetry: {
    text: [
      "Enviar estatísticas de uso anônimas ao DougBot: contagens como pessoas, agentes,",
      "tamanho das máquinas, tokens de IA usados e o volume de dados que os navegadores dos agentes enviam e",
      "recebem. Nunca mensagens, arquivos, nomes ou sites.",
    ],
    title: "Estatísticas de uso",
    ask: "Enviar?",
    listed: "estatísticas de uso",
  },

  jev: {
    refused: (who) => `A ${who} não aceitou a chave de --typesafe-key.`,
    refusedFix: (keys) =>
      `Copie a chave de novo em ${keys}, ou tire a opção e coloque depois em Configurações › Contas de IA.`,
    ok: "Jev: chave conferida",
    noCredit: (where) =>
      `Jev: a chave funciona, mas está sem crédito. Coloque crédito em ${where} e o Jev começa sozinho.`,
    unchecked: (who) => `Jev: a ${who} não respondeu, então a chave não foi conferida. O DougBot confere quando usar.`,
  },

  computer: {
    later: "ligue um computador depois em Configurações › Dispositivos",
    imageError: "De dentro da imagem, a instalação não consegue transformar esta máquina no computador dos agentes.",
    imageFix: (guide) =>
      `Em vez disso, rode o instalador no servidor para esta pasta, com --dir <pasta> --computer yes: ${guide}#computers`,
    signupError:
      "O cadastro está aberto aqui (ALLOW_SIGNUP=true), e esta máquina só trabalha para os agentes quando as pessoas entram por convite.",
    signupFix: (later) => `Coloque ALLOW_SIGNUP=false no .env, ou ${later}.`,
    provisionedError:
      "Aqui cada espaço de trabalho ganha um computador próprio de um provisionador (MACHINE_PROVISIONING=external), e nenhum outro computador entra.",
    provisionedFix: "Coloque MACHINE_PROVISIONING=off no .env para usar esta máquina.",
    platformError: "O computador dos agentes roda em Linux ou num Mac.",
    laterFix: (later) => `Então ${later}.`,
    rootError:
      "Para esta máquina virar o computador dos seus agentes é preciso ser administrador (root): a instalação cria usuários e um serviço para eles.",
    rootFix: (url, dir, later) =>
      `Rode como root, nesta pasta (curl -fsSL ${url} | sudo sh -s -- --dir ${dir} --computer yes), ou ${later}.`,
    systemdError: "O computador dos agentes roda como um serviço do sistema, e o systemd não está rodando aqui.",
    connectedError:
      "Esta máquina já está ligada a um DougBot como computador, então não pode ser também o computador deste servidor.",
    connectedFix: (later) => `A ligação atual continua como está. Então ${later}.`,
    noApt: "Esta máquina não tem apt-get, então os programas de tela e navegador dos agentes ficariam por sua conta.",
    smallMemory: (gb) =>
      `Esta máquina tem ${gb} GB de memória. A tela de cada agente usa uns 0,2 GB, e o navegador dele mais 0,6 GB.`,
    conflictError: (setting) =>
      `O DougBot não liga com o código desta máquina (HOST_COMPUTER_TOKEN no .env) e ${setting} ao mesmo tempo.`,
    conflictFix: (setting) => `Coloque ${setting} no .env, ou rode a instalação de novo com --computer no.`,
    simpleWhy: (user) => [
      "Esta máquina não consegue dar um usuário próprio a cada agente: o systemd dela não foi feito com BPF_FRAMEWORK (o do Ubuntu não é; o do Debian 13 é).",
      `No modo simples, todos os agentes trabalham como um único usuário, ${user}, sem sudo: eles veem as pastas uns dos outros, mas não as suas nem as do servidor.`,
    ],
    offError: "O DougBot está rodando sem o código desta máquina (HOST_COMPUTER_TOKEN no .env).",
    offFix: "Rode docker compose up -d --force-recreate e depois a instalação de novo.",
    tokenRefusedError:
      "O DougBot recusou o código desta máquina: o arquivo host-computer-token e o HOST_COMPUTER_TOKEN do .env são diferentes.",
    tokenRefusedFix: "Rode a instalação de novo: ela grava o arquivo a partir do .env.",
    noTokenError: "O computador dos agentes não consegue ler o código dele, no arquivo host-computer-token.",
    skipped: (why) => `Computador dos agentes: pulado. ${why}`,

    title: "Computador dos agentes",
    thisMac: "este Mac",
    thisMachine: "esta máquina",
    listed: (what) => `usar ${what} como o computador dos seus agentes`,
    listedSimple: (what, user) =>
      `usar ${what} como o computador dos seus agentes (modo simples: todos os agentes como o usuário ${user})`,
    askMac: "Usar este Mac como o computador dos seus agentes? Eles trabalham como você, em pastas só deles.",
    askSimple: "Usar esta máquina como o computador dos seus agentes, no modo simples?",
    ask: "Usar esta máquina como o computador dos seus agentes?",
    whyMac:
      "Os agentes precisam de um computador para trabalhar: um navegador e uma pasta para cada um. Pode ser este Mac.",
    why: "Os agentes precisam de um computador para trabalhar: tela própria, um navegador e uma pasta para cada um. Pode ser esta máquina. Cada agente ganha um usuário próprio aqui, com uns 0,2 GB de memória para a tela (mais 0,6 GB com o navegador aberto).",
    commandsListed: "se os agentes podem rodar comandos neste Mac",
    commandsTitle: "Comandos neste Mac",
    commandsAsk: "Eles também podem rodar comandos aqui?",
    commandsWhy: "Os comandos rodam como você e alcançam os seus arquivos.",
    removing:
      "Esta máquina deixa de ser o computador dos agentes quando o DougBot reiniciar. Para apagar o que rodava os agentes aqui:",

    userError: (user, why) => `Não consegui criar o usuário ${user}: ${why}`,
    userFix: (user) =>
      `Crie você mesmo (useradd -m -s /bin/bash ${user}) e rode a instalação de novo: o DougBot já está no ar.`,
    servicesError: (user, why) => `Os serviços do usuário ${user} não ligaram (loginctl enable-linger ${user}): ${why}`,
    noBus: (bus) => `não existe ${bus}`,
    servicesFix: "Confira se o systemd-logind roda aqui e rode a instalação de novo: o DougBot já está no ar.",
    downloadError: (url, why) => `Não consegui baixar o instalador do computador dos agentes em ${url}: ${why}`,
    downloadFix: "Rode a instalação de novo: o DougBot já está no ar.",
    installing: (list) => `Instalando para os agentes: ${list}`,
    installingDetail: "Na primeira vez leva alguns minutos.",
    installError: (why) => `Não consegui instalar o que os agentes precisam: ${why}`,
    installFix: (command) =>
      `Resolva o que as linhas acima dizem e rode a instalação de novo (ou ${command}): o DougBot já está no ar.`,
    installed: (list) => `Instalado para os agentes: ${list}`,
    checking: (what) => `Conferindo ${what} como computador dos seus agentes`,
    ready: (what) => `Computador dos agentes: ${what}`,
    readySimple: (what, user) => `Computador dos agentes: ${what} (modo simples, como ${user})`,
    settingUp: (what) => `Preparando ${what} para os seus agentes`,
    settingUpSimple: (user) => `No modo simples, como o usuário ${user}.`,
    settingUpDetail:
      "Um usuário e uma tela para cada um, e os programas que eles precisam: na primeira vez leva alguns minutos.",
    setupError: (why) => `Não consegui preparar o computador dos agentes: ${why}`,
    setupFix: "Resolva o que as linhas acima dizem e rode a instalação de novo: o DougBot já está no ar.",
    waiting: (what) => `Esperando ${what} responder ao DougBot`,
    silent: (where) =>
      `Computador dos agentes: preparado, mas ainda não respondeu ao DougBot. Ele continua tentando. O registro dele: ${where}`,
  },

  requirements: {
    claude: "Claude Code (para agentes que pensam com um plano do Claude)",
    codex: "Codex (para agentes que pensam com um plano do ChatGPT)",
    chromium: "Chromium (o navegador dos agentes; o Google não faz Chrome para Linux em ARM)",
    chrome: "Google Chrome (o navegador dos agentes)",
    desktop: "Uma tela para cada agente (Xtigervnc e XFCE, uns 300 MB)",
    box: "Uma caixa de proteção para o computador dos agentes (bubblewrap, passt e nftables: as ferramentas de programação deles trabalham com acesso total lá dentro, com segurança)",
    missingApt: (names) =>
      `Não foi instalado: ${names}. O instalador de programas do sistema não conseguiu (veja acima). O DougBot funciona, e os agentes daqui ficam sem isso até você instalar o que falta e rodar a instalação de novo.`,
    missingAptMany: (names) =>
      `Não foram instalados: ${names}. O instalador de programas do sistema não conseguiu (veja acima). O DougBot funciona, e os agentes daqui ficam sem esses itens até você instalar o que falta e rodar a instalação de novo.`,
    missingNoApt: (names) =>
      `Não foi instalado: ${names}. O instalador dos computadores usa o apt, que esta máquina não tem. O DougBot funciona, e os agentes daqui ficam sem isso: o Debian ou o Ubuntu trazem tudo.`,
    missingNoAptMany: (names) =>
      `Não foram instalados: ${names}. O instalador dos computadores usa o apt, que esta máquina não tem. O DougBot funciona, e os agentes daqui ficam sem esses itens: o Debian ou o Ubuntu trazem tudo.`,
    noBox:
      "Sem a caixa de proteção (que não é usada com SELinux, o padrão do Fedora e do AlmaLinux), as ferramentas de programação deles continuam com a proteção própria.",
    present: (names) => `Já existe aqui para os agentes: ${names}`,
    listed: (names) => `instalar ${names}`,
    title: "Para os agentes",
    ask: "Instalar o que falta?",
  },

  agentsBox: {
    checking: "Conferindo a caixa de proteção do computador dos agentes",
    restarting: "Reiniciando o computador dos agentes para ligar a caixa",
    on: "Caixa de proteção do computador dos agentes: ligada (conferida agora)",
    offNow: "Caixa de proteção do computador dos agentes: desligada. O motivo e o que digitar estão no fim.",
    off: (why) =>
      `A caixa ficou desligada porque ${why}. O DougBot funciona; as ferramentas de programação dos agentes continuam com a proteção própria.`,
    turnOn: (command) => `Para ligar:\n$ ${command}`,
    look: (command) => `Para ver o que falta:\n$ ${command}`,
    noWay: "Neste computador ainda não há como ligar.",
    why: {
      apparmor: () =>
        "o AppArmor não deixa o programa de rede da caixa (pasta) criar o espaço isolado dela (user namespace): é o padrão do Ubuntu 23.10 em diante",
      tools: (p) => `faltam neste computador ${p.names || "programas de que a caixa é feita"}`,
      userns: () => "este sistema não deixa um usuário comum criar um espaço isolado (user namespace)",
      off: () => "ela foi desligada neste computador",
      selinux: () => "o SELinux está ativo aqui, e com ele o computador dos agentes não fica de pé dentro da caixa",
      paused: (p) =>
        `ela caiu várias vezes seguidas e foi posta de lado${p.until ? ` até ${p.until}` : " por uma hora"}`,
      ineligible: (p) => `este computador dos agentes não é dos que usam a caixa (${p.said})`,
      mount: () =>
        "este sistema não deixa a caixa montar as pastas dela (um contêiner sem permissão, ou um kernel reforçado)",
      "pasta-old": () => "o passt deste computador é antigo demais (precisa ser de 2023 ou mais novo)",
      "bwrap-old": () => "o bubblewrap deste computador é antigo demais (precisa ser o 0.4.1 ou mais novo)",
      firewall: () => "o firewall da caixa (nftables) não pôde ser carregado",
      proxy: () => "este computador sai para a internet por um proxy, que a caixa não usa",
      reach: (p) => `de dentro da caixa não se chega a ${p.names || "internet"}, e deste computador sim`,
      programs: (p) => `${p.names || "um programa"} não rodou dentro da caixa`,
      server: () => "o DougBot não responde de dentro da caixa",
      "not-running": () => "a caixa funciona, mas o computador dos agentes está rodando fora dela",
      failed: (p) => `a conferência dela falhou${p.said ? ` (${p.said})` : ""}`,
      unchecked: () => "não foi possível conferir",
    },
  },

  ssh: {
    server: "<endereço-do-servidor>",
    user: "<usuário>",
  },

  next: {
    tunnel: (command) => `No seu computador, abra um túnel até este servidor:\n$ ${command}`,
    tunnelAccount: (port, domain) =>
      `Abra http://localhost:${port} e crie a sua conta: a primeira é a dona desta instalação. No seu computador a porta também precisa ser ${port}: até ${domain} entrar no ar, o cadastro só funciona nesse endereço.`,
    signIn: "entre com a sua conta",
    claim: "crie a conta do dono com o link do dono (/owner#claim=…), o único jeito de entrar até lá",
    create: "crie a sua conta: a primeira é a dona desta instalação",
    iphone: (url, code) =>
      `iPhone: instale o TestFlight pela App Store, depois abra ${url} no iPhone ou digite o código ${code} no TestFlight`,
    android: (url) => `Android: baixe ${url}`,
    phoneApp: "instale o app do DougBot",
    phoneAppFrom: (stores) => `instale o app do DougBot (${stores})`,
    desktop: (url) =>
      `Mac ou Windows: instale o app do DougBot em ${url} e abra, nesse computador, o link "App" que está acima.`,
    scan: `toque em "Trocar" ao lado do servidor e depois em "Escanear QR code" ("Change" e "Scan QR code" em inglês)`,
    tailnetComputer: (download, url, account) =>
      `No seu computador, instale o Tailscale (${download}) e entre com a mesma conta. Depois abra ${url} e ${account}.`,
    tailnetPhone: (download, phoneApp, scan) =>
      `Celular: instale o Tailscale (${download}), entre na sua rede e ${phoneApp}. Depois aponte a câmera para o QR code acima, ou, na tela de entrada do app, ${scan}.`,
    tailnetPeople: (users, machines) =>
      `Quem você convidar também precisa estar na sua rede do Tailscale: convide a pessoa para a rede (${users}, "Invite users"), ou compartilhe este servidor com a rede dela (menu … dele em ${machines}, "Share").`,
    keyExpiry: (machines, date) =>
      `Em ${machines}, abra o menu … deste servidor e escolha "Disable Key Expiry", senão ele sai da sua rede em ${date}.`,
    open: (url, account) => `Abra ${url} e ${account}.`,
    phone: (phoneApp, scan) =>
      `Celular: ${phoneApp}. Depois aponte a câmera para o QR code acima, ou, na tela de entrada do app, ${scan}.`,
    localTunnel: (command) => `Se isto é um servidor, abra no seu computador por um túnel SSH:\n$ ${command}`,
    localPhone: "Para entrar pelo celular, rode a instalação de novo e escolha Tailscale ou um domínio.",
  },

  plan: {
    title: "O plano (--dry-run: nada é gravado nem ligado)",
    image: "Docker: não conferido aqui (instalação de dentro da imagem)",
    asks: (list) => `pergunta: ${list}`,
    reach: (current) => `como as pessoas vão acessar (${current}, se você não escolher outra opção)`,
    domain: "o domínio",
    email: "e-mail para convites e troca de senha (sem e-mail, se você não escolher)",
    unlessYes: (what) => `${what} (sim, se você não escolher outra resposta)`,
    unlessNo: (what) => `${what} (não, se você não escolher outra resposta)`,
    envKeep: ".env: manter e acrescentar só o que falta",
    envKeepAdd: (names) => `.env: manter e acrescentar só o que falta (${names})`,
    envCreate: (names) => `.env: criar, legível só por você, com ${names} gerado`,
    and: " e ",
    tailscale: (hostname) => `rede: Tailscale, COMPOSE_PROFILES=tailscale, nome do aparelho ${hostname}`,
    tailscaleGiven: "Tailscale: entrar na rede com a chave informada",
    tailscaleEnv: "Tailscale: entrar na rede com a chave do .env",
    tailscaleJoined: "Tailscale: já está na rede, não precisa de chave",
    tailscaleAsk: "Tailscale: entrar por um link (ou colar uma chave)",
    tailscaleMissing: "Tailscale: parar, falta uma chave (--tailscale-key)",
    asked: "(será perguntado)",
    publicDomain: (domain) => `rede: domínio público ${domain}, HTTPS pelo Caddy nas portas 80 e 443`,
    proxy: (url) => `rede: o seu próprio proxy ou túnel em ${url} (PUBLIC_URL e COMPOSE_PROFILES ficam como estão)`,
    local: "rede: só nesta máquina, http://localhost",
    url: (next) => `PUBLIC_URL: ${next}`,
    urlReplacing: (next, now) => `PUBLIC_URL: ${next}, no lugar de ${now}`,
    emailSkip: "e-mail: nenhum por enquanto (configure SMTP_URL ou MILLIONSEND_API_KEY depois)",
    emailSmtp: "e-mail: um servidor SMTP",
    emailApi: "e-mail: uma API compatível com a Resend",
    emailSet: "e-mail: manter o que o .env já tem",
    computerStops: (file) =>
      `computador dos agentes: esta máquina deixa de ser (HOST_COMPUTER_TOKEN esvaziado, ${file} apagado)`,
    computerOff: "computador dos agentes: não é esta máquina (ligue um depois em Configurações › Dispositivos)",
    computerSkipped: (why) => `computador dos agentes: pulado. ${why}`,
    computerMac: "este Mac, com os agentes trabalhando como você em pastas só deles, comandos ligados",
    computerMacNoCommands: "este Mac, com os agentes trabalhando como você em pastas só deles, comandos desligados",
    computerSimple: (user) =>
      `esta máquina no modo simples, todos os agentes como o usuário ${user} (sem sudo), comandos ligados`,
    computerSimpleNoCommands: (user) =>
      `esta máquina no modo simples, todos os agentes como o usuário ${user} (sem sudo), comandos desligados`,
    computerSystem: "esta máquina, cada agente com um usuário próprio e uma tela",
    computerOn: (who, file) => `computador dos agentes: ${who} (HOST_COMPUTER_TOKEN, também em ${file})`,
    present: (list) => `já existe aqui para os agentes: ${list}`,
    telemetryKept: (value) => `estatísticas de uso: manter o que o .env já tem (TELEMETRY=${value})`,
    telemetryOn: "estatísticas de uso: enviadas ao DougBot (TELEMETRY=on)",
    telemetryOff: "estatísticas de uso: não enviadas (TELEMETRY=off)",
    jevKept: "Jev: manter o que o .env já tem (TYPESAFE_API_KEY)",
    jevGiven: "Jev: TYPESAFE_API_KEY vinda de --typesafe-key, conferida quando a instalação rodar",
    composeUse: (file) => `compose: usar ${file}`,
    composeDownload: (url) => `compose: baixar o docker-compose.yml de ${url}`,
    printCommands: "ligar: mostrar os comandos para rodar (docker compose up -d) e como terminar",
    stop: (command) => `desligar: docker ${command}, o jeito de acesso que não é mais usado`,
    startTailscale: "ligar: docker compose up -d tailscale e esperar entrar na rede do Tailscale com HTTPS",
    tailnetUrl: "PUBLIC_URL: gravar o endereço que o Tailscale der (https://<aparelho>.<rede>.ts.net)",
    startCertificate: "ligar: docker compose up -d e esperar o certificado HTTPS e o /api/health",
    startDomain: (domain) => `ligar: docker compose up -d e esperar https://${domain}`,
    startPrivately: "ligar: docker compose up -d primeiro só em localhost e esperar o /api/health",
    owner: "dono: esperar a primeira conta (por um túnel SSH), para ninguém mais tomar a instalação",
    domainLive: (domain) => `PUBLIC_URL: https://${domain}, COMPOSE_PROFILES=https, e esperar o certificado`,
    anyDomain: "<domínio>",
    start: "ligar: docker compose up -d e esperar o /api/health",
    install: (command) => `instalar para os agentes: ${command}`,
    simpleUser: (user, file) =>
      `usuário ${user}: criar se não existir (sem sudo), manter os serviços dele ligados (loginctl enable-linger) e entregar ${file}`,
    runComputer: (command, seconds) => `computador dos agentes: ${command}, e esperar até ${seconds} s pela resposta`,
    keptComputer: (command, seconds) =>
      `computador dos agentes: se não estiver ligado e atualizado, ${command}, e esperar até ${seconds} s pela resposta`,
    finishLinked:
      "fim: o endereço, o link que abre o app do DougBot (celular ou computador) nele, com o QR code, e o que fazer depois",
    finish: "fim: o endereço e o que fazer depois",
    ownerClaim: "OWNER_CLAIM_SHA256: só o link do dono cria a primeira conta",
    invite: "TELEMETRY_INVITE: o código do convite, enviado no relatório diário de uso",
    operatorKept: (port, file) =>
      `API de operador: OPERATOR_API_TOKEN no .env (mantido), publicada em 127.0.0.1:${port} por ${file}`,
    operatorMade: (port, file) =>
      `API de operador: OPERATOR_API_TOKEN no .env (criado), publicada em 127.0.0.1:${port} por ${file}`,
  },

  ui: {
    setupTitle: "configuração",
    done: "Pronto",
    unexpectedFix: (issues) => `Rode de novo. Se der o mesmo erro, abra um chamado com estas linhas: ${issues}`,
    answerNeeded: "é preciso responder.",
    choose: "Escolha",
    chooseNumber: (count) => `digite um número de 1 a ${count}.`,
    yesNoHint: "[S/n]",
    noYesHint: "[s/N]",
    answerYesNo: (prompt) => `${prompt}: responda s ou n.`,
    answerYesNoAgain: "Responda s ou n.",
    portMoved: (port) =>
      `A porta 3000 desta máquina está ocupada por outro programa: o DougBot fica na porta ${port} (HOST_PORT no .env).`,
    found: (files, dir) => `Encontrei ${files} em ${dir}: só o que falta será preenchido.`,
    and: " e ",
    settingUp: (dir) => `Instalando em ${dir}.`,
    envWriteError: (where, why) => `Não consegui gravar ${where}: ${why}`,
    envIn: (dir) => `o arquivo .env em ${dir}`,
    envWriteFix: "Rode a instalação com o usuário dono desta pasta e do .env dela (ls -l mostra quem é).",
    envWritten: (keys) => `.env gravado: ${keys} (só você consegue ler)`,
    envKept: ".env mantido como estava (só você consegue ler)",
    reach: "Como as pessoas vão acessar o seu DougBot?",
    reachTailscale: "Tailscale: acesso privado e seguro, só para os seus aparelhos, sem domínio",
    reachDomain: "Um domínio público (um endereço seu na internet), com HTTPS nas portas 80 e 443",
    reachLocal: "Só nesta máquina (http://localhost)",
    reachProxy: (url) => `Manter ${url}: o seu próprio proxy ou túnel`,
    domainMissing: "Falta um domínio público.",
    domainMissingFix: "Passe --domain chat.exemplo.com.",
    domainAsk: "Qual é o domínio público?",
    domainLabel: "Domínio",
    domainKept: (domain) => `Enter mantém ${domain}. Para trocar, digite o novo.`,
    domainRecord: (address) =>
      `Aponte um registro DNS do tipo A dele (e AAAA, se este servidor tem IPv6) para ${address}.`,
    domainPorts:
      "Abra as portas 80 e 443 no firewall do servidor: é por elas que o Caddy consegue o certificado gratuito do Let's Encrypt.",
    removing: (command) => `Removendo o jeito de acesso que o .env não usa mais (docker ${command})`,
    removed: (command) => `Removido o jeito de acesso que o .env não usa mais (docker ${command})`,
    removeError: (command, why) => `O comando docker ${command} falhou: ${why}`,
    removeFix: (command) => `Resolva isso, rode você mesmo docker ${command} e depois a instalação de novo.`,
    overrideError: (file) => `O arquivo ${file} é seu, então a instalação não mexe nele.`,
    overrideFix: (port, service) =>
      `Acrescente "${port}" em services.${service}.ports nele e rode a instalação de novo sem --operator-port.`,
    override: (file, port) => `${file}: a API de operador em 127.0.0.1:${port}`,
    email: "E-mail para convites e troca de senha (opcional)",
    emailSkip: "Pular por enquanto: os links de convite podem ser copiados no app",
    emailSmtp: "Um servidor de e-mail (SMTP)",
    emailApi: "Um serviço de envio compatível com a Resend (MillionSend, Resend)",
    emailMissing: (what, kind) => `Falta preencher "${what}" para o e-mail do tipo ${kind}.`,
    pass: (flag) => `Passe ${flag}.`,
    smtpUrl: "Endereço SMTP (smtps://usuario:senha@servidor:465)",
    apiKey: "Chave da API",
    apiAddress: "Endereço da API",
    sender: "Remetente",
    senderMoved: (from: string, was: string) => `Os e-mails agora saem de ${from} (antes: ${was}), no domínio novo.`,
    senderKept: (from: string, domain: string) =>
      `Os e-mails continuam saindo de ${from}, que você escolheu. Para enviar de ${domain}, passe --email-from.`,
    senderBack: (from: string) => `O remetente voltou a ser ${from}.`,
    outdatedError: (file, service) => `O arquivo ${file} não tem o serviço ${service}: ele é de uma versão antiga.`,
    outdatedFix: (url) =>
      `Baixe o atual (suas configurações ficam no .env): curl -fsSLO ${url} e rode a instalação de novo.`,
    outdatedAsk: "Baixar o atual por cima dele? As configurações continuam no .env.",
    downloading: (file) => `Baixando ${file}`,
    notCompose: "o que chegou não é um arquivo do Docker Compose",
    composeError: (why) => `Não consegui baixar o docker-compose.yml: ${why}`,
    composeFix: (url) => `Baixe você mesmo nesta pasta, curl -fsSLO ${url}, e rode a instalação de novo.`,
    downloaded: (file) => `${file} baixado`,
    commandsTitle: "Próximos passos, nesta pasta",
    stopCommand: (command) => `docker ${command} (o jeito de acesso que o .env não usa mais)`,
    startTailscale: "docker compose up -d tailscale",
    writeAddress: (command) =>
      `Quando o Tailscale entrar na sua rede (cerca de um minuto), grave o endereço dele no .env:\n$ ${command}`,
    startWithAddress: "docker compose up -d (liga o app com esse endereço)",
    thenDomain: (domain) =>
      `Depois, no .env, coloque PUBLIC_URL=https://${domain}, acrescente https em COMPOSE_PROFILES e rode docker compose up -d.`,
    againComputer:
      "Rode a instalação de novo: ela espera o DougBot ligar, transforma esta máquina no computador dos agentes e mostra o endereço.",
    again: "Rode a instalação de novo: ela espera o DougBot ligar e mostra o endereço.",
    isUp: "O DougBot está no ar",
    address: "Endereço do DougBot",
    appLabel: "App:",
    appNote: 'Abra o link "App" onde o app do DougBot estiver instalado, ou aponte a câmera do celular para cá.',
    afterwards: "Depois",
    now: "Faça isto agora",
  },

  domain: {
    dnsError: (domain) => `O domínio ${domain} ainda não aponta para nenhum endereço.`,
    dnsFix: (domain) =>
      `No provedor do seu domínio, crie um registro DNS do tipo A para ${domain} apontando para o IP público deste servidor (a sua hospedagem mostra qual é; AAAA para IPv6), espere alguns minutos e rode a instalação de novo. Digitou o domínio errado? Rode de novo e digite o certo quando ela perguntar.`,
    dnsFixAt: (domain, record, address) =>
      `No provedor do seu domínio, crie um registro DNS: tipo ${record}, nome ${domain}, valor ${address} (o IP público deste servidor). Espere alguns minutos e rode a instalação de novo. Digitou o domínio errado? Rode de novo e digite o certo quando ela perguntar.`,
    points: (domain, addresses) => `${domain} aponta para ${addresses}: precisa ser o IP público deste servidor`,
    againComputer: (domain) =>
      `Rode a instalação de novo: ela liga o HTTPS de ${domain} e transforma esta máquina no computador dos agentes.`,
    again: (domain) => `Rode a instalação de novo: ela liga o HTTPS de ${domain}.`,
    nextTitle: "Próximos passos",
    createFirst: (domain) => `Crie a sua conta antes de ${domain} entrar no ar`,
    waitingAccount: (minutes) => `Esperando a conta ser criada (até ${minutes} minutos)`,
    noAccount: (minutes) => `Nenhuma conta foi criada em ${minutes} minutos.`,
    noAccountFix: (domain) =>
      `Crie a conta pelo túnel (os passos acima) e rode a instalação de novo: ela liga o HTTPS de ${domain}.`,
    accountCreated: "Conta criada",
    live: (url) => `.env: PUBLIC_URL=${url}, https em COMPOSE_PROFILES`,
    waiting: (url) => `Esperando ${url} (o Caddy está conseguindo o certificado)`,
    answers: (url) => `${url} responde com um certificado válido`,
    notFromHere: (url) =>
      `O Caddy já tem o certificado, mas este servidor não consegue abrir ${url} sozinho (alguns roteadores não deixam). Abra de outro aparelho.`,
    goingBack: "O domínio não entrou no ar: voltando ao modo de acesso de antes",
    endsWithout: "O DougBot está no ar, sem o domínio",
  },

  /** O Time Doug num servidor que não consegue oferecê-lo agora (docs/adr/doug-0136). */
  dougTeam: {
    ready: "Time Doug: pronto",
    withAccount: "Time Doug: pronto para abrir. Ele entra assim que você criar a conta",
    unreachable:
      "Time Doug: ainda não abriu. Confira o acesso a https://dougbot.app (porta 443). O resto funciona. Ele segue tentando sozinho. Detalhes: docker compose logs dougbot",
    refused:
      "Time Doug: ainda não abriu, porque o dougbot.app não o liberou para este servidor. O resto funciona. O motivo está em: docker compose logs dougbot",
    off: "O Time Doug precisa do dougbot.app, e essa conexão está desligada aqui (WALLET_RELAY_URL no .env). Tire essa linha, ou preencha DOUG_TEAM_TEXTS_KEY, e rode o instalador de novo.",
  },

  smtp: {
    error: (server, reason) => `O servidor de e-mail ${server} não passou no teste: ${reason}`,
    host: {
      reason: (_said) => "não existe servidor com esse nome.",
      fix: (_host) => "Confira o nome do servidor nas configurações de SMTP do seu provedor de e-mail.",
    },
    connect: {
      reason: (_said) => "nada respondeu nesse endereço.",
      fix: (_host) =>
        "Confira o nome e a porta nas configurações de SMTP do provedor. Muitas hospedagens bloqueiam a porta 25: use a 465 (smtps://) ou a 587 (smtp://).",
    },
    useTls: {
      reason: (_said) => "a porta 465 usa TLS desde o começo, e smtp:// não.",
      fix: (host) => `Escreva com smtps://: smtps://usuario:senha@${host}:465`,
    },
    useStarttls: {
      reason: (_said) => "essa porta começa sem TLS, e smtps:// espera TLS desde o começo.",
      fix: (host) => `Escreva com smtp:// (STARTTLS): smtp://usuario:senha@${host}:587`,
    },
    noStarttls: {
      reason: (_said) => "smtp:// exige STARTTLS, e esse servidor não oferece.",
      fix: (host) =>
        `Use smtps://usuario:senha@${host}:465. Só para um servidor dentro da sua própria rede, acrescente ?requireTLS=false no final: aí o e-mail viaja sem criptografia.`,
    },
    certificate: {
      reason: (said) => `o certificado dele não é válido (${said}).`,
      fix: (_host) =>
        "Use o nome do servidor exatamente como está no certificado, como mostram as configurações de SMTP do provedor.",
    },
    auth: {
      reason: (_said) => "ele recusou o usuário ou a senha.",
      fix: (_host) =>
        "Use o usuário e a senha de SMTP que o provedor fornece (muitas vezes uma senha de app ou uma chave de API), codificando os caracteres especiais: @ vira %40.",
    },
    refused: {
      reason: (said) => `ele respondeu: ${said}`,
      fix: (_host) => "Confira as configurações de SMTP que o provedor fornece.",
    },
    testing: "Testando o servidor de e-mail",
    passed: "O servidor de e-mail respondeu e aceitou o acesso",
    again: "Digite outro endereço SMTP, ou só Enter para configurar o e-mail depois",
    skipped: "sem e-mail por enquanto",
    skipFix: "Ou deixe o e-mail de fora com --email skip e preencha SMTP_URL no .env depois.",
    kept: (error, fix) => `${error} ${fix} Convites e e-mails de senha não chegam até o SMTP_URL do .env estar certo.`,
  },

  certificate: {
    thisAddress: (address) => (address ? `o IP público deste servidor (${address})` : "o IP público deste servidor"),
    error: (domain, reason) => `O HTTPS de ${domain} não ligou: ${reason}`,
    fix: (fix, localChoice) =>
      `${fix} Depois rode a instalação de novo. Para usar outro domínio, rode de novo, escolha o domínio público e digite o novo quando ela perguntar (ou passe --domain). Ou rode de novo e escolha "${localChoice}": o domínio pode esperar, e o DougBot continua funcionando enquanto isso.`,
    dns: {
      reason: "o registro DNS dele ainda não aponta para este servidor.",
      fix: (address) => `Crie um registro DNS do tipo A (AAAA para IPv6) com ${address}, e espere alguns minutos.`,
    },
    ports: {
      reason: "o Let's Encrypt, que emite o certificado, não conseguiu chegar neste servidor pela porta 80 ou 443.",
      fix: (address) =>
        `Abra as portas TCP 80 e 443 no firewall da sua hospedagem (e no deste servidor, como o ufw) e confira se o registro DNS aponta para ${address}.`,
    },
    elsewhere: {
      reason: "outro servidor respondeu ao Let's Encrypt no lugar deste.",
      fix: (address) =>
        `Aponte o registro DNS para ${address}. Atrás de um proxy como o da Cloudflare, deixe o registro em "Somente DNS".`,
    },
    ratelimit: {
      reason:
        "o Let's Encrypt está recusando certificados novos para ele por um tempo, depois de tentativas demais (limite de uso, rate limit).",
      fix: (_address) =>
        "Espere antes de tentar de novo (uma hora depois de tentativas que falharam, até uma semana depois de certificados demais), ou use outro nome, como um subdomínio novo.",
    },
    refused: {
      reason: "o Let's Encrypt não emite certificado para este nome.",
      fix: (_address) => "Use um domínio registrado por você, como chat.suaempresa.com.br.",
    },
    caa: {
      reason: "um registro CAA do domínio não permite o Let's Encrypt.",
      fix: (_address) => 'Crie o registro DNS CAA 0 issue "letsencrypt.org", ou apague os registros CAA do domínio.',
    },
    unknown: {
      reason: "o certificado não chegou a tempo.",
      fix: (address) =>
        `Confira se o registro DNS aponta para ${address}, e se as portas TCP 80 e 443 estão abertas para a internet (docker compose logs caddy mostra o que o Let's Encrypt respondeu).`,
    },
  },
};
