#!/bin/sh
# DougBot installer: a self-hosted DougBot on this computer, in one command.
#
#   curl -fsSL https://dougbot.app/install | sh
#   curl -fsSL https://dougbot.app/install | sh -s -- --plan      prints what it would do, does nothing
#
# --plan (--dry-run too) is this installer's own plan: it runs nothing, the setup included. The setup
# writes and starts nothing until its last question is answered: for its plan, stop it at its first
# question (Ctrl-C), then run the setup command this printed again with --dry-run (with sudo if this
# ran itself again with sudo).
#
# To read it before it runs: curl -fsSLo install.sh https://dougbot.app/install, then sh install.sh.
#
# It and the setup speak Brazilian Portuguese or English (docs/adr/doug-0044-dougbot-official-repo.md, addendum
# 2026-12-04): --lang pt|en, else DOUGBOT_LANG, else this computer's locale, Portuguese when the locale names none.
# Every line a person reads is written in both, side by side: pick "English" "Português".
#
# It gets this computer ready, then hands over to the setup (packages/setup, the build the server at INSTALL_URL
# serves as $INSTALL_URL/setup.js, so it always matches that server's image), which asks its few
# questions, writes .env and starts everything. On Linux it makes sure of Docker and its Compose
# plugin, and starts the engine when it's stopped. On a Mac it starts the Docker it finds (Docker
# Desktop, OrbStack or Colima), or installs Colima with Homebrew; each after asking (--yes doesn't
# ask). On both it fetches a pinned Bun to run the setup with. Downloads are HTTPS only, and the pinned ones are checked
# against the SHA-256 below before anything runs them.
#
# Everything is inside main, which the last line calls, so a download cut short runs nothing.

main() {
  set -eu

  # The Bun the setup runs on, and the Compose plugin this installs
  # when Docker has none (or one older than the 2.23.1 the compose file needs).
  BUN_VERSION=1.4.4
  COMPOSE_VERSION=5.5.1
  MIN_COMPOSE=2.23.1
  INSTALL_URL=https://dougbot.app/install
  # DougBot's image is public (since 2026-11-23; the repository stays by invitation, docs/adr/doug-0044-dougbot-official-repo.md):
  # nobody signs in to pull it. 1 asks for a GitHub token first, as when the image was private; --github still signs in.
  REGISTRY=ghcr.io
  REGISTRY_PRIVATE=0
  GUIDE=https://dougbot.app/docs/install-on-a-server
  DOCKER_DOCS=https://docs.docker.com/engine/install/
  BREW_INSTALL=https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh

  # The language, before anything is said: the --lang among the options, wherever it is.
  LANG_FLAG='' prev=''
  for arg in "$@"; do
    case $prev in --lang) LANG_FLAG=$arg ;; esac
    case $arg in --lang=*) LANG_FLAG=${arg#--lang=} ;; esac
    prev=$arg
  done
  choose_language

  # Refusals below go to stderr, drawn for stdout until the options say where the rest goes.
  t_init 1
  case $LANG_ASKED in
    '' | [Pp][Tt] | [Pp][Tt][-_][A-Za-z][A-Za-z] | [Ee][Nn] | [Ee][Nn][-_][A-Za-z][A-Za-z]) ;;
    *)
      die "$(pick "--lang (or DOUGBOT_LANG) is pt or en, and it is $LANG_ASKED." \
        "--lang (ou DOUGBOT_LANG) é pt ou en, e veio $LANG_ASKED.")"
      ;;
  esac
  PLAN=0 YES=0 DIR='' DIR_FLAG='' OUT=1 COMPUTER='' prev=''
  GITHUB_LOGIN=${DOUGBOT_GITHUB:-}
  n=$#
  while [ "$n" -gt 0 ]; do
    arg=$1
    shift
    n=$((n - 1))
    # The setup's --computer, read here too: yes needs root on Linux (below). The last one given wins, as there.
    case $prev in --computer) COMPUTER=$arg ;; esac
    case $arg in --computer=*) COMPUTER=${arg#--computer=} ;; esac
    prev=$arg
    case $arg in
      --plan | --dry-run) PLAN=1 ;;
      --yes | -y) YES=1 ;;
      --native)
        die "$(pick "This installer can't run DougBot without Docker yet (--native)." \
          "Este instalador ainda não roda o DougBot sem Docker (--native).")" \
          "$(pick "On a Mac or Windows, the DougBot app runs it without Docker: open the app and it starts on that computer. Or use Docker: Docker Desktop, OrbStack or Colima on a Mac. On Linux, this installer sets it up." \
            "No Mac e no Windows, o app do DougBot roda sem Docker: abra o app e ele começa naquele computador. Ou use o Docker: Docker Desktop, OrbStack ou Colima no Mac. No Linux, este instalador prepara tudo.")"
        ;;
      --dir)
        [ "$n" -gt 0 ] || die "$(pick "--dir needs a folder, like --dir /srv/dougbot." \
          "--dir precisa de uma pasta, como --dir /srv/dougbot.")"
        DIR=$1 DIR_FLAG=$1
        shift
        n=$((n - 1))
        ;;
      --dir=*) DIR=${arg#--dir=} DIR_FLAG=${arg#--dir=} ;;
      --github)
        [ "$n" -gt 0 ] || die "$(pick "--github needs your GitHub user and token, like --github you:ghp_…" \
          "--github precisa do seu usuário e token do GitHub, como --github voce:ghp_…")"
        GITHUB_LOGIN=$1
        shift
        n=$((n - 1))
        ;;
      --github=*) GITHUB_LOGIN=${arg#--github=} ;;
      -h | --help)
        usage
        return 0
        ;;
      --lang)
        # Read above, and passed on: the setup speaks it too.
        [ "$n" -gt 0 ] || die "$(pick "--lang needs pt or en." "--lang precisa de pt ou en.")"
        set -- "$@" "$arg"
        ;;
      *)
        # The setup's own options, passed on in order. With --json its stdout is for the result
        # alone, so this installer talks on stderr.
        if [ "$arg" = --json ]; then OUT=2; fi
        set -- "$@" "$arg"
        ;;
    esac
  done
  t_init "$OUT"

  OS=$(uname -s)
  ARCH=$(uname -m)
  COMPOSE_ASSET='' COMPOSE_SHA256=''
  case "$OS-$ARCH" in
    Linux-x86_64 | Linux-amd64)
      PLATFORM=$(pick "Linux on x64" "Linux em x64")
      # Baseline: server CPUs may lack AVX2.
      BUN_TARGET=linux-x64-baseline
      BUN_SHA256=e0446eb55995772eb9894bebae9a6be368d985a8b9271ee124486f9946eedd76
      COMPOSE_ASSET=docker-compose-linux-x86_64
      COMPOSE_SHA256=db1889184726840f75c4f9c001048430d4f25b3be3cb084d3ddd762bc0aed576
      ;;
    Linux-aarch64 | Linux-arm64)
      PLATFORM=$(pick "Linux on arm64" "Linux em arm64")
      BUN_TARGET=linux-aarch64
      BUN_SHA256=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e
      COMPOSE_ASSET=docker-compose-linux-aarch64
      COMPOSE_SHA256=732e3a84c1a0f67256ce80bc2598a24546b10ca05f9faa97efceb1171ece2ef7
      ;;
    Darwin-x86_64)
      PLATFORM=$(pick "macOS on Intel" "macOS em Intel") BREW_AT=/usr/local/bin/brew
      BUN_TARGET=darwin-x64-baseline
      BUN_SHA256=d4a155adfbfd09155eb3ba05c9e3a544f39297d7a68616d3c7759f67ab5c47dc
      ;;
    Darwin-arm64)
      PLATFORM=$(pick "macOS on Apple silicon" "macOS em Apple silicon") BREW_AT=/opt/homebrew/bin/brew
      BUN_TARGET=darwin-aarch64
      BUN_SHA256=c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510
      ;;
    *)
      die "$(pick "DougBot installs on macOS or Linux, on x64 or arm64, and this is $OS on $ARCH." \
        "O DougBot é instalado em macOS ou Linux, em x64 ou arm64, e este computador é $OS em $ARCH.")" \
        "$(pick "On Windows, run it in WSL 2. Elsewhere, the manual steps: $GUIDE" \
          "No Windows, rode dentro do WSL 2. Em outros sistemas, siga o passo a passo manual: $GUIDE")"
      ;;
  esac
  if [ "$OS" = Linux ]; then
    case "$(ldd --version 2>&1 || :)" in
      *musl*)
        die "$(pick "This Linux uses musl (Alpine, say), which the installer doesn't support." \
          "Este Linux usa musl (o Alpine, por exemplo), que o instalador não atende.")" \
          "$(pick "The manual steps work there: $GUIDE" "O passo a passo manual funciona nele: $GUIDE")"
        ;;
    esac
  fi

  IS_ROOT=0
  if [ "$(id -u)" = 0 ]; then
    IS_ROOT=1
    # cloud-init can run scripts without HOME, and Bun keeps its downloads under it.
    if [ -z "${HOME:-}" ]; then
      HOME=/root
      export HOME
    fi
  fi

  # [ -r /dev/tty ] is true with no terminal at all (cloud-init, CI), where opening it fails, so
  # opening it is the test. Under curl | sh, stdin is the rest of this script: the setup reads the
  # terminal, or nothing (its defaults and the options given).
  TTY=/dev/null
  if (exec </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
  # The setup reads that terminal by its own name: Bun on macOS can't wait for keys on /dev/tty itself.
  # Only where the name opens: after su, the device still belongs to the first user, and only /dev/tty does.
  SETUP_IN=$TTY DEVICE=''
  if [ "$TTY" = /dev/tty ]; then
    if [ -t 2 ]; then
      DEVICE=$(tty <&2 2>/dev/null) || DEVICE=''
    elif [ -t 1 ]; then
      { DEVICE=$(tty <&3 2>/dev/null) || DEVICE=''; } 3>&1
    fi
    case $DEVICE in
      /dev/tty | '' | *[!/0-9A-Za-z]*) ;;
      *) if (exec <"$DEVICE") 2>/dev/null; then SETUP_IN=$DEVICE; fi ;;
    esac
  fi

  if [ "$PLAN" = 1 ]; then
    WORK='<tmp>'
  else
    WORK=$(mktemp -d "${TMPDIR:-/tmp}/dougbot-install.XXXXXX")
    T_LOGS=$WORK
    trap 'rm -rf "$WORK"' EXIT
  fi

  # Linux without root runs this again as root before drawing anything, so the root run is the one that shows
  # the logo: without access to Docker, and for --computer yes, whose users and service the setup makes as root
  # only. --plan runs nothing again: it draws first.
  DOCKER_VERSION='' ROOT_WHY='' ROOT_FIX=''
  if [ "$OS" = Linux ]; then
    if command -v docker >/dev/null 2>&1; then DOCKER_VERSION=$(docker_version) || DOCKER_VERSION=''; fi
    if [ "$IS_ROOT" = 0 ] && [ -z "$DOCKER_VERSION" ]; then
      ROOT_WHY=$(pick "Docker needs root here" "O Docker precisa de permissão de administrador (root) aqui")
      ROOT_FIX=$(pick "Run this as root, or install Docker yourself ($DOCKER_DOCS) and add your user to the docker group." \
        "Rode como root, ou instale o Docker você mesmo ($DOCKER_DOCS) e coloque o seu usuário no grupo docker.")
    elif [ "$IS_ROOT" = 0 ] && [ "$COMPUTER" = yes ]; then
      ROOT_WHY=$(pick "Making this machine your agents' computer (--computer yes) needs root" \
        "Para esta máquina virar o computador dos seus agentes (--computer yes) é preciso ser administrador (root)")
      ROOT_FIX=$(pick "Run this as root, or leave out --computer yes and connect a computer later in Settings › Devices." \
        "Rode como root, ou tire o --computer yes e ligue um computador depois em Configurações › Dispositivos.")
    fi
  fi
  if [ -n "$ROOT_WHY" ] && [ "$PLAN" = 0 ]; then as_root "$@"; fi

  if [ "$PLAN" = 1 ]; then
    t_intro "$(pick "install plan (--plan: nothing runs)" "plano de instalação (--plan: nada é executado)")"
  else
    t_intro "$(pick "install" "instalação")"
  fi
  if [ "$IS_ROOT" = 1 ]; then t_step "$(pick "$PLATFORM, as root" "$PLATFORM, como root")"; else t_step "$PLATFORM"; fi
  if [ "$TTY" = /dev/tty ]; then
    t_step "$(pick "A terminal: the setup asks its questions there" "Há um terminal: as perguntas aparecem aqui")"
  else
    t_step "$(pick "No terminal: the setup takes its defaults and the options given" \
      "Sem terminal: a instalação usa os padrões e as opções informadas")"
  fi
  if [ -n "$ROOT_WHY" ]; then as_root "$@"; fi

  if [ "$OS" = Linux ]; then
    linux_docker
  else
    mac_docker
  fi

  if [ -z "$DIR" ]; then
    # DougBot's folder; one installed before the rename keeps its own (docs/adr/doug-0044-dougbot-official-repo.md).
    if [ "$IS_ROOT" = 1 ]; then DIR=/opt/dougbot OLD_DIR=/opt/agentes; else DIR=$HOME/dougbot OLD_DIR=$HOME/agentes; fi
    if [ ! -f "$DIR/.env" ] && dougbot_folder "$OLD_DIR"; then
      DIR=$OLD_DIR
    elif [ -f "$OLD_DIR/.env" ] && ! dougbot_folder "$OLD_DIR"; then
      t_step "$(pick "$OLD_DIR is an install of agentes.chat, the original project: it stays as it is, and DougBot goes in $DIR" \
        "$OLD_DIR é uma instalação do agentes.chat, o projeto original: ela fica como está, e o DougBot vai para $DIR")"
    fi
  fi
  case $DIR in /*) ;; *) DIR=$PWD/$DIR ;; esac

  registry_login

  SETUP=''
  # AGENTES_INSTALL_SETUP: its name before DougBot's, still read.
  LOCAL_SETUP=${DOUGBOT_INSTALL_SETUP:-${AGENTES_INSTALL_SETUP:-}}
  if [ -n "$LOCAL_SETUP" ]; then
    case $LOCAL_SETUP in /*) ;; *) LOCAL_SETUP=$PWD/$LOCAL_SETUP ;; esac
    [ -f "$LOCAL_SETUP" ] ||
      die "$(pick "DOUGBOT_INSTALL_SETUP is $LOCAL_SETUP, which isn't a file." \
        "DOUGBOT_INSTALL_SETUP é $LOCAL_SETUP, que não é um arquivo.")" \
        "$(pick "Point it at a build of the setup (packages/setup/dist/index.js), or unset it." \
          "Aponte para um setup já construído (packages/setup/dist/index.js), ou apague a variável.")"
    SETUP=$LOCAL_SETUP
  fi

  get_bun

  if [ -z "$SETUP" ]; then
    SETUP=$DIR/.runtime/setup.js
    run mkdir -p "$DIR/.runtime"
    fetch "$INSTALL_URL/setup.js" "$SETUP" "$(pick "Downloading the setup" "Baixando o assistente de instalação")"
  fi
  # --no-env-file: Bun would load the folder's .env into the setup's environment, which Compose reads over the file
  # itself, so what a second run writes there (another way in) would change nothing.
  set -- "$BUN" --no-env-file "$SETUP" "$@"
  if [ "$PLAN" = 1 ]; then
    t_step "$(pick "The setup, in $DIR:" "O assistente de instalação, em $DIR:")"
    t_shell "mkdir -p $DIR"
    t_shell "cd $DIR"
    t_shell "$* <$TTY"
    t_gap
    t_end "$(pick "Nothing ran. For the setup's own plan, run its command above with --dry-run." \
      "Nada foi executado. Para ver o plano do assistente, rode o comando acima com --dry-run.")"
    return 0
  fi
  run mkdir -p "$DIR"
  t_gap
  t_step "$(pick "The setup, in $DIR:" "O assistente de instalação, em $DIR:")"
  t_cmd "$*"
  t_gap
  rm -rf "$WORK"
  trap - EXIT
  cd "$DIR"
  # The setup draws in this frame: no logo or ┌ of its own, and it closes the frame (packages/setup/src/term.ts).
  AGENTES_FRAME=1
  export AGENTES_FRAME
  exec "$@" <"$SETUP_IN"
}

# SAY, pt or en: LANG_FLAG (--lang), else DOUGBOT_SETUP_LANG or DOUGBOT_LANG (LANG_ASKED), else the locale as POSIX
# reads it (LC_ALL, LC_MESSAGES, LANG): English for a locale of another language, Portuguese for a Portuguese one and
# for one that names none (unset, C, POSIX). The setup chooses the same way (packages/setup/src/lang.ts).
choose_language() {
  LANG_ASKED=${LANG_FLAG:-${DOUGBOT_SETUP_LANG:-${DOUGBOT_LANG:-}}}
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in
    '' | C | C.* | POSIX | POSIX.* | [Pp][Tt]*) SAY=pt ;;
    *) SAY=en ;;
  esac
  case $LANG_ASKED in
    [Pp][Tt] | [Pp][Tt][-_]??) SAY=pt ;;
    [Ee][Nn] | [Ee][Nn][-_]??) SAY=en ;;
  esac
  # term.sh's own words.
  if [ "$SAY" = pt ]; then
    T_WORD_YES=Sim T_WORD_NO=Não T_WORD_HINT='(S/n)' T_WORD_YES_KEYS='[SsYy]'
    T_WORD_STOPPED=Interrompido T_WORD_CANCELED=Cancelado
  else
    T_WORD_YES=Yes T_WORD_NO=No T_WORD_HINT='(Y/n)' T_WORD_YES_KEYS='[Yy]'
    T_WORD_STOPPED=Stopped T_WORD_CANCELED=Canceled
  fi
}

# pick ENGLISH PORTUGUÊS: the one in this run's language.
pick() {
  if [ "$SAY" = pt ]; then printf '%s' "$2"; else printf '%s' "$1"; fi
}

# Signs Docker in to DougBot's registry with a GitHub token (--github, DOUGBOT_GITHUB, or asked for while the image is
# private), once: Docker keeps it in this user's ~/.docker/config.json for every pull after, updates included.
registry_login() {
  if [ "$REGISTRY_PRIVATE" != 1 ] && [ -z "$GITHUB_LOGIN" ]; then return 0; fi
  if [ -z "$GITHUB_LOGIN" ] && [ -f "${HOME:-}/.docker/config.json" ]; then
    # Shell built-ins only: Docker keeps the registry's name as a key of "auths" once it signed in there.
    while IFS= read -r line || [ -n "$line" ]; do
      case $line in
        *\"$REGISTRY\"*)
          t_step "$(pick "Docker is signed in to $REGISTRY" "O Docker já está conectado ao $REGISTRY")"
          return 0
          ;;
      esac
    done <"$HOME/.docker/config.json"
  fi
  if [ -z "$GITHUB_LOGIN" ] && [ "$TTY" = /dev/tty ] && [ "$PLAN" = 0 ]; then
    t_info "$(pick "DougBot's image is for invited people: your GitHub user and a token with read:packages (github.com/settings/tokens)" \
      "A imagem do DougBot é para convidados: informe o seu usuário do GitHub e um token com read:packages (github.com/settings/tokens)")"
    printf '%s  %s ' "$T_B" "$(pick "GitHub user:" "Usuário do GitHub:")" >/dev/tty
    read -r gh_user </dev/tty || gh_user=''
    printf '%s  %s ' "$T_B" "$(pick "Token (not shown):" "Token (não aparece):")" >/dev/tty
    stty -echo </dev/tty 2>/dev/null || :
    read -r gh_token </dev/tty || gh_token=''
    stty echo </dev/tty 2>/dev/null || :
    printf '\n' >/dev/tty
    GITHUB_LOGIN=$gh_user:$gh_token
  fi
  case $GITHUB_LOGIN in
    ?*:?*) ;;
    *)
      die "$(pick "DougBot's image needs a GitHub sign-in, and none was given." \
        "A imagem do DougBot precisa de uma entrada do GitHub, e nenhuma foi informada.")" \
        "$(pick "Run this again with --github you:ghp_… (a token with read:packages), or sign in yourself: docker login $REGISTRY" \
          "Rode de novo com --github voce:ghp_… (um token com read:packages), ou entre você mesmo: docker login $REGISTRY")"
      ;;
  esac
  if [ "$PLAN" = 1 ]; then
    t_shell "docker login $REGISTRY -u ${GITHUB_LOGIN%%:*} --password-stdin"
    return 0
  fi
  printf '%s' "${GITHUB_LOGIN#*:}" | docker login "$REGISTRY" -u "${GITHUB_LOGIN%%:*}" --password-stdin >"$WORK/login.log" 2>&1 || {
    t_tail "$WORK/login.log"
    die "$(pick "GitHub didn't accept that user and token for $REGISTRY." \
      "O GitHub não aceitou esse usuário e token no $REGISTRY.")" \
      "$(pick "Check that the token has read:packages and that your account was invited to DougBot, then run this again." \
        "Confira se o token tem read:packages e se a sua conta foi convidada para o DougBot, e rode de novo.")"
  }
  GITHUB_LOGIN=''
  t_step "$(pick "Docker signed in to $REGISTRY" "Docker conectado ao $REGISTRY")"
}

usage() {
  printf '%s\n' "$(pick "DougBot installer: a self-hosted DougBot on this computer, in one command.

Usage: curl -fsSL https://dougbot.app/install | sh -s -- [options] [setup options]
       sh install.sh [options] [setup options]

  --dir <folder>      Where DougBot lives: /opt/dougbot as root, ~/dougbot otherwise.
  --lang <pt|en>      The language of this installer and the setup. Without it: DOUGBOT_LANG, else this
                      computer's locale, Portuguese when the locale names none.
  --github <user:token>
                      Signs Docker in to DougBot's registry with your GitHub user and a token
                      that reads packages (read:packages); DOUGBOT_GITHUB does the same. Not
                      needed: the image is public.
  --yes               Start or install Docker without asking first: on Linux with Docker's own
                      script; on a Mac the Docker Desktop, OrbStack or Colima it finds, or
                      Colima with Homebrew.
  --plan              Print what it would do, and do nothing (--dry-run too). Not the setup's
                      plan: stop the setup at its first question (Ctrl-C), then run the setup
                      command this printed again with --dry-run (with sudo if this ran itself
                      again with sudo).
  -h, --help

Every other option goes to the setup, like --network local or --email skip (the setup's own
--help lists them). On Linux, --computer yes (this machine as your agents' computer) needs root:
without it, this runs itself again with sudo. The guide: $GUIDE

DOUGBOT_INSTALL_SETUP=<file> runs that build of the setup instead of the published one." \
    "Instalador do DougBot: o seu próprio DougBot neste computador, com um comando só.

Uso: curl -fsSL https://dougbot.app/install | sh -s -- [opções] [opções do assistente]
     sh install.sh [opções] [opções do assistente]

  --dir <pasta>       Onde o DougBot fica: /opt/dougbot como root, ~/dougbot nos outros casos.
  --lang <pt|en>      O idioma deste instalador e do assistente. Sem a opção: DOUGBOT_LANG, senão o
                      idioma deste computador, e português quando ele não diz nenhum.
  --github <usuario:token>
                      Conecta o Docker ao repositório do DougBot com o seu usuário do GitHub e um
                      token que lê pacotes (read:packages); DOUGBOT_GITHUB faz o mesmo. Não é
                      necessário: a imagem é pública.
  --yes               Liga ou instala o Docker sem perguntar antes: no Linux, com o script do
                      próprio Docker; no Mac, o Docker Desktop, OrbStack ou Colima que achar, ou o
                      Colima pelo Homebrew.
  --plan              Mostra o que faria, sem fazer nada (--dry-run também). Não é o plano do
                      assistente: pare o assistente na primeira pergunta (Ctrl-C) e rode de novo o
                      comando que foi mostrado, com --dry-run (com sudo, se este instalador se
                      rodou de novo com sudo).
  -h, --help

Todas as outras opções vão para o assistente, como --network local ou --email skip (o --help
dele mostra todas). No Linux, --computer yes (esta máquina como o computador dos seus agentes)
precisa de root: sem ele, este instalador se roda de novo com sudo. O guia: $GUIDE

DOUGBOT_INSTALL_SETUP=<arquivo> roda esse assistente no lugar do publicado.")"
}

die() {
  t_fail "$@"
  exit 1
}

# Runs a command, its output kept: a failure shows the command and the end of its output, and stops.
# With --plan it only shows the command.
run() {
  if [ "$PLAN" = 1 ]; then
    t_shell "$*"
    return 0
  fi
  "$@" >"$WORK/run.log" 2>&1 </dev/null || {
    t_shell "$*"
    t_tail "$WORK/run.log"
    die "$(pick "That command failed." "Esse comando falhou.")" \
      "$(pick "Fix what its last lines say, then run this again." "Resolva o que as últimas linhas dizem e rode de novo.")"
  }
}

# fetch URL FILE LABEL: an HTTPS download, under a spinner with LABEL; with --plan only the command.
fetch() {
  if [ "$PLAN" = 1 ]; then
    t_shell "curl -fsSL --proto =https --retry 3 -o $2 $1"
    return 0
  fi
  t_run "$3" curl -fsSL --proto =https --retry 3 -o "$2" "$1" || {
    t_shell "curl -fsSL --proto =https --retry 3 -o $2 $1"
    t_tail "$T_LOG"
    die "$(pick "Couldn't download $1." "Não consegui baixar $1.")" \
      "$(pick "Check this computer's internet connection, then run this again." \
        "Confira a internet deste computador e rode de novo.")"
  }
}

verify() {
  if [ "$PLAN" = 1 ]; then return 0; fi
  if command -v sha256sum >/dev/null 2>&1; then
    sum=$(sha256sum "$1")
  else
    sum=$(shasum -a 256 "$1")
  fi
  if [ "${sum%% *}" != "$2" ]; then
    rm -f "$1"
    die "$(pick "The download of ${1##*/} isn't the file this installer expects (its SHA-256 differs), so it was deleted, not run." \
      "O arquivo baixado ${1##*/} não é o que este instalador esperava (o SHA-256 é diferente), então foi apagado sem rodar.")" \
      "$(pick "Run this again. If it happens again, open an issue: https://github.com/DougBotAPP/dougbot/issues" \
        "Rode de novo. Se acontecer outra vez, abra um chamado: https://github.com/DougBotAPP/dougbot/issues")"
  fi
}

# Whether version $1 is $2 or newer, number by number ("v" and anything after "-" or "+" ignored).
version_at_least() {
  va=${1#v} vb=${2#v}
  va=${va%%[-+]*} vb=${vb%%[-+]*}
  while [ -n "$va$vb" ]; do
    xa=${va%%.*} xb=${vb%%.*}
    case $xa in '' | *[!0-9]*) xa=0 ;; esac
    case $xb in '' | *[!0-9]*) xb=0 ;; esac
    if [ "$xa" -ne "$xb" ]; then
      [ "$xa" -gt "$xb" ]
      return
    fi
    case $va in *.*) va=${va#*.} ;; *) va='' ;; esac
    case $vb in *.*) vb=${vb#*.} ;; *) vb='' ;; esac
  done
}

# The Docker engine's version, when it answers within 5 seconds: a Docker Desktop that is still
# starting can hang without ever answering.
docker_version() {
  command -v docker >/dev/null 2>&1 || return 1
  docker info --format '{{.ServerVersion}}' </dev/null 2>/dev/null &
  probe=$!
  (sleep 5 && kill "$probe") </dev/null >/dev/null 2>&1 &
  watchdog=$!
  status=0
  wait "$probe" || status=$?
  kill "$watchdog" 2>/dev/null || :
  return "$status"
}

docker_engine() {
  pick "the Docker engine" "o motor do Docker"
}

# As root here: a non-root run without Docker ran itself again as root before this.
linux_docker() {
  if [ -n "$DOCKER_VERSION" ]; then
    t_step "Docker $DOCKER_VERSION"
    compose_plugin
    return 0
  fi
  if command -v docker >/dev/null 2>&1; then
    agree "$(pick "Docker is installed, but its engine isn't running. Start it now (systemctl enable --now docker)?" \
      "O Docker está instalado, mas desligado. Ligar agora (systemctl enable --now docker)?")" \
      "$(pick "Docker is installed, but its engine doesn't answer." "O Docker está instalado, mas não responde.")" \
      "$(pick "Start it (systemctl start docker) and run this again, or pass --yes to start it." \
        "Ligue com systemctl start docker e rode de novo, ou passe --yes para o instalador ligar.")"
    start_engine "$(docker_engine)" systemctl enable --now docker
    compose_plugin
    return 0
  fi

  if [ "$YES" = 1 ]; then
    t_step "$(pick "Docker isn't installed: installing it with Docker's own script (--yes)" \
      "O Docker não está instalado: instalando com o script do próprio Docker (--yes)")"
  elif [ "$TTY" = /dev/null ]; then
    stop_or_note "$(pick "Docker isn't installed, and with no terminal to ask, this installer won't install it on its own." \
      "O Docker não está instalado e, sem um terminal para perguntar, o instalador não instala por conta própria.")" \
      "$(pick "Pass --yes to install it with Docker's script (get.docker.com), or install Docker yourself: $DOCKER_DOCS" \
        "Passe --yes para instalar com o script do Docker (get.docker.com), ou instale você mesmo: $DOCKER_DOCS")"
  elif [ "$PLAN" = 1 ]; then
    t_step "$(pick "Docker isn't installed: installing it with Docker's own script, once you say yes (--yes doesn't ask)" \
      "O Docker não está instalado: instala com o script do próprio Docker, depois que você disser sim (com --yes não pergunta)")"
  else
    t_gap
    t_ask "$(pick "Docker isn't installed. Install it now with Docker's own script (get.docker.com)?" \
      "O DougBot precisa do Docker, um programa gratuito que ainda não está aqui. Instalar agora com o script do próprio Docker (get.docker.com)?")" ||
      die "$(pick "DougBot runs on Docker here." "Aqui o DougBot roda em cima do Docker.")" \
        "$(pick "Install Docker yourself ($DOCKER_DOCS) and run this again." \
          "Instale o Docker você mesmo ($DOCKER_DOCS) e rode de novo.")"
  fi
  fetch https://get.docker.com "$WORK/get-docker.sh" \
    "$(pick "Downloading Docker's install script" "Baixando o script de instalação do Docker")"
  if [ "$PLAN" = 1 ]; then
    t_shell "sh $WORK/get-docker.sh"
    t_step "$(pick "Compose comes with it" "O Compose vem junto")"
    return 0
  fi
  t_run "$(pick "Installing Docker with Docker's own script" "Instalando o Docker (leva alguns minutos)")" sh "$WORK/get-docker.sh" || {
    t_tail "$T_LOG"
    die "$(pick "Docker's install script failed (its last lines above)." \
      "O script de instalação do Docker falhou (veja as últimas linhas acima).")" \
      "$(pick "Install Docker by hand ($DOCKER_DOCS), then run this again." \
        "Instale o Docker à mão ($DOCKER_DOCS) e rode de novo.")"
  }
  if DOCKER_VERSION=$(docker_version); then
    t_step "$(pick "Docker $DOCKER_VERSION, installed with Docker's own script" \
      "Docker $DOCKER_VERSION, instalado com o script do próprio Docker")"
  else
    start_engine "$(docker_engine)" systemctl enable --now docker
  fi
  compose_plugin
}

# stop_or_note ERROR FIX: where a real run stops. --plan says so and goes on, so a script or an agent reading the plan
# sees the rest of it.
stop_or_note() {
  if [ "$PLAN" = 0 ]; then die "$1" "$2"; fi
  t_warn "$(pick "A real run stops here." "Uma instalação de verdade para aqui.") $1 $2"
}

# agree QUESTION ERROR FIX: yes with --yes, asked on a terminal (no stops with ERROR and FIX), ERROR and FIX with no
# terminal to ask. --plan asks nothing: the caller shows what it would do.
agree() {
  if [ "$YES" = 1 ]; then return 0; fi
  if [ "$TTY" = /dev/null ]; then
    stop_or_note "$2" "$3"
    return 0
  fi
  if [ "$PLAN" = 1 ]; then return 0; fi
  t_gap
  t_ask "$1" || die "$2" "$3"
}

# start_engine NAME COMMAND…: COMMAND starts Docker's engine (NAME), then the wait until it answers, up to 3 minutes:
# Docker Desktop and a new Colima take a while the first time. With --plan only the command.
start_engine() {
  e_name=$1
  shift
  if [ "$PLAN" = 1 ]; then
    t_shell "$*"
    t_step "$(pick "Then waits for Docker to answer" "Depois espera o Docker responder")"
    return 0
  fi
  t_run "$(pick "Starting $e_name" "Ligando $e_name")" "$@" || {
    t_tail "$T_LOG"
    die "$(pick "Starting $e_name failed (its last lines above)." "Não consegui ligar $e_name (veja as últimas linhas acima).")" \
      "$(pick "Start it yourself, then run this again." "Ligue você mesmo e rode de novo.")"
  }
  t_run "$(pick "Waiting for Docker to answer" "Esperando o Docker responder")" wait_docker ||
    die "$(pick "$e_name started, but Docker still doesn't answer after 3 minutes." \
      "Liguei $e_name, mas o Docker continua sem responder depois de 3 minutos.")" \
      "$(pick "Open $e_name and see what it says, then run this again." "Abra $e_name, veja o que aparece e rode de novo.")"
  DOCKER_VERSION=$(docker_version) || DOCKER_VERSION='?'
  if [ "$e_name" = "$(docker_engine)" ]; then
    t_step "$(pick "Docker $DOCKER_VERSION, started" "Docker $DOCKER_VERSION, ligado")"
  else
    t_step "$(pick "Docker $DOCKER_VERSION, started ($e_name)" "Docker $DOCKER_VERSION, ligado ($e_name)")"
  fi
}

# Up to 3 minutes for the engine to answer.
wait_docker() {
  w_i=0
  while [ "$w_i" -lt 90 ]; do
    if docker_version >/dev/null; then return 0; fi
    sleep 2
    w_i=$((w_i + 1))
  done
  return 1
}

# A Mac's Docker: the engine this Mac has (Docker Desktop, OrbStack or Colima), started when it isn't running; with
# none, Colima (open source, no window to keep open) installed with Homebrew, and Homebrew first when it's missing.
# Each change after asking (--yes doesn't ask).
mac_docker() {
  # Where those put the docker command, often not on the PATH a piped script gets.
  for d in /opt/homebrew/bin /usr/local/bin "$HOME/.orbstack/bin" /Applications/Docker.app/Contents/Resources/bin; do
    if [ -d "$d" ]; then PATH=$PATH:$d; fi
  done
  export PATH
  if DOCKER_VERSION=$(docker_version); then
    t_step "Docker $DOCKER_VERSION"
    mac_compose
    return 0
  fi
  if [ -d /Applications/OrbStack.app ] || [ -d "$HOME/Applications/OrbStack.app" ]; then
    mac_start OrbStack open -g -a OrbStack
  elif [ -d /Applications/Docker.app ] || [ -d "$HOME/Applications/Docker.app" ]; then
    mac_start "Docker Desktop" open -g -a Docker
  elif command -v colima >/dev/null 2>&1; then
    mac_start Colima colima start
  elif command -v docker >/dev/null 2>&1; then
    die "$(pick "Docker is on this Mac, but it doesn't answer." "O Docker está neste Mac, mas não responde.")" \
      "$(pick "Start it (Docker Desktop, OrbStack or Colima) and run this again." \
        "Abra o programa (Docker Desktop, OrbStack ou Colima) e rode de novo.")"
  else
    mac_colima
    return 0
  fi
  # Compose answers for a Docker that was started just now; --plan started nothing.
  if [ "$PLAN" = 0 ]; then mac_compose; fi
}

# Docker Desktop and OrbStack bring Compose; Docker's command line from Homebrew (Colima's) doesn't: there Homebrew
# installs the plugin, after asking.
mac_compose() {
  have=$(compose_version)
  if [ -n "$have" ] && version_at_least "$have" "$MIN_COMPOSE"; then
    t_step "Compose $have"
    return 0
  fi
  if [ -n "$have" ]; then
    c_what=$(pick "Compose $have is older than the $MIN_COMPOSE DougBot needs." \
      "O Compose $have é mais antigo que o $MIN_COMPOSE que o DougBot precisa.")
  else
    c_what=$(pick "This Mac's Docker has no Compose." "O Docker deste Mac não tem o Compose.")
  fi
  c_how=$(pick "Docker Desktop and OrbStack include it: update the one you use. With Colima: brew install docker-compose, then mkdir -p ~/.docker/cli-plugins and ln -sfn \$(brew --prefix)/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose. Then run this again." \
    "O Docker Desktop e o OrbStack já trazem o Compose: atualize o que você usa. Com o Colima: brew install docker-compose, depois mkdir -p ~/.docker/cli-plugins e ln -sfn \$(brew --prefix)/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose. Depois rode de novo.")
  find_brew
  if ! command -v colima >/dev/null 2>&1 || [ -z "$BREW" ]; then
    stop_or_note "$c_what" "$c_how"
    return 0
  fi
  agree "$c_what $(pick "Install it with Homebrew (brew install docker-compose)?" \
    "Instalar pelo Homebrew (brew install docker-compose)?")" "$c_what" "$c_how"
  brew_docker "Compose" docker-compose
  if [ "$PLAN" = 1 ]; then return 0; fi
  version_at_least "$(compose_version)" "$MIN_COMPOSE" || die "$c_what" "$c_how"
}

find_brew() {
  BREW=$(command -v brew 2>/dev/null) || BREW=''
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -z "$BREW" ] && [ -x "$b" ]; then BREW=$b; fi
  done
}

# brew_docker WHAT FORMULA…: Homebrew installs the formulae, and Docker is pointed at its Compose plugin.
brew_docker() {
  b_what=$1
  shift
  if [ "$PLAN" = 1 ]; then
    t_shell "$BREW install $*"
    t_shell "ln -sfn <brew>/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose"
    return 0
  fi
  t_run "$(pick "Installing $b_what (Homebrew)" "Instalando $b_what (Homebrew)")" "$BREW" install "$@" || {
    t_tail "$T_LOG"
    die "$(pick "Homebrew couldn't install $b_what (its last lines above)." \
      "O Homebrew não conseguiu instalar $b_what (veja as últimas linhas acima).")" \
      "$(pick "Fix what it says, then run this again." "Resolva o que ele diz e rode de novo.")"
  }
  # Docker finds Compose among its plugins.
  mkdir -p "${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins"
  ln -sfn "$("$BREW" --prefix)/opt/docker-compose/bin/docker-compose" \
    "${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins/docker-compose"
  t_step "$(pick "$b_what, installed with Homebrew" "$b_what, instalado pelo Homebrew")"
}

# mac_start NAME COMMAND…: a Docker this Mac has but isn't running, started after asking.
mac_start() {
  m_name=$1
  agree "$(pick "$m_name is on this Mac, but it isn't running. Start it now?" "O $m_name está neste Mac, mas desligado. Ligar agora?")" \
    "$(pick "Docker is on this Mac, but it doesn't answer." "O Docker está neste Mac, mas não responde.")" \
    "$(pick "Start it ($m_name) and run this again, or pass --yes to start it." \
      "Abra o $m_name e rode de novo, ou passe --yes para o instalador ligar.")"
  if [ "$PLAN" = 1 ]; then
    t_step "$(pick "$m_name isn't running: starting it, once you say yes (--yes doesn't ask)" \
      "O $m_name está desligado: liga depois que você disser sim (com --yes não pergunta)")"
  fi
  start_engine "$@"
}

# No Docker at all: Colima, its docker command and Compose with Homebrew (Homebrew first), then Colima started.
mac_colima() {
  agree "$(pick "This Mac has no Docker. Install Colima (Docker's engine, open source, no window) with Homebrew and start it?" \
    "Este Mac não tem o Docker. Instalar o Colima (o motor do Docker, de código aberto, sem janela) pelo Homebrew e ligar?")" \
    "$(pick "This installer runs DougBot on Docker, and this Mac doesn't have it." \
      "Este instalador roda o DougBot em cima do Docker, e este Mac não tem o Docker.")" \
    "$(pick "Install Docker Desktop, OrbStack or Colima, start it, and run this again (--yes installs Colima with Homebrew). Or, with no Docker, open the DougBot app: Use your own server, then Run DougBot on this Mac." \
      "Instale o Docker Desktop, o OrbStack ou o Colima, abra e rode de novo (com --yes o Colima é instalado pelo Homebrew). Ou, sem Docker, abra o app do DougBot e escolha rodar o DougBot neste Mac.")"
  find_brew
  if [ "$PLAN" = 1 ]; then
    t_step "$(pick "No Docker: installing Colima with Homebrew and starting it, once you say yes (--yes doesn't ask)" \
      "Sem Docker: instala o Colima pelo Homebrew e liga, depois que você disser sim (com --yes não pergunta)")"
  fi
  if [ -z "$BREW" ]; then
    if [ "$TTY" = /dev/null ]; then
      stop_or_note "$(pick "Installing Colima needs Homebrew, and Homebrew's installer needs a terminal to ask for your password." \
        "Instalar o Colima precisa do Homebrew, e o instalador do Homebrew precisa de um terminal para pedir a sua senha.")" \
        "$(pick "Run this in Terminal, or install Homebrew (https://brew.sh) or Docker Desktop, OrbStack or Colima, then run this again." \
          "Rode isto no Terminal, ou instale o Homebrew (https://brew.sh), o Docker Desktop, o OrbStack ou o Colima e rode de novo.")"
    fi
    fetch "$BREW_INSTALL" "$WORK/brew-install.sh" \
      "$(pick "Downloading Homebrew's install script" "Baixando o script de instalação do Homebrew")"
    if [ "$PLAN" = 1 ]; then
      t_shell "/bin/bash $WORK/brew-install.sh"
      BREW=$BREW_AT
    else
      t_info "$(pick "Homebrew first: its installer asks for your password, and may install Apple's command line tools" \
        "Primeiro o Homebrew: o instalador dele pede a sua senha e pode instalar as ferramentas de linha de comando da Apple")"
      /bin/bash "$WORK/brew-install.sh" </dev/tty >&"$T_FD" 2>&1 ||
        die "$(pick "Homebrew's installer stopped (its output above)." "O instalador do Homebrew parou (veja acima).")" \
          "$(pick "Install Homebrew (https://brew.sh), then run this again." "Instale o Homebrew (https://brew.sh) e rode de novo.")"
      find_brew
      [ -n "$BREW" ] || BREW=$BREW_AT
      [ -x "$BREW" ] || die "$(pick "Homebrew's installer ended, but brew isn't there." \
        "O instalador do Homebrew terminou, mas o comando brew não apareceu.")" \
        "$(pick "Open a new Terminal and run this again." "Abra um Terminal novo e rode de novo.")"
      t_step "$(pick "Homebrew, installed" "Homebrew, instalado")"
    fi
  fi
  PATH=${BREW%/brew}:$PATH
  export PATH
  brew_docker "$(pick "Colima, Docker's command line and Compose" "Colima, a linha de comando do Docker e o Compose")" \
    colima docker docker-compose
  start_engine Colima colima start
}

# Docker's install script includes Compose, but distribution packages often don't (Debian 13's
# docker.io), or ship one older than the compose file needs.
compose_plugin() {
  have=$(compose_version)
  if [ -n "$have" ] && version_at_least "$have" "$MIN_COMPOSE"; then
    t_step "Compose $have"
    return 0
  fi
  if [ "$IS_ROOT" = 1 ]; then
    plugins=/usr/local/lib/docker/cli-plugins
  else
    plugins=${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins
  fi
  if [ "$PLAN" = 0 ]; then
    if [ -n "$have" ]; then
      t_warn "$(pick "Compose $have is older than the $MIN_COMPOSE DougBot needs" \
        "O Compose $have é mais antigo que o $MIN_COMPOSE que o DougBot precisa")"
    fi
  elif [ -n "$have" ]; then
    t_step "$(pick "Compose $have is older than $MIN_COMPOSE: installing Compose $COMPOSE_VERSION (SHA-256 checked) in $plugins" \
      "O Compose $have é mais antigo que o $MIN_COMPOSE: instalando o Compose $COMPOSE_VERSION (SHA-256 conferido) em $plugins")"
  else
    t_step "$(pick "Docker has no Compose plugin: installing Compose $COMPOSE_VERSION (SHA-256 checked) in $plugins" \
      "O Docker está sem o Compose: instalando o Compose $COMPOSE_VERSION (SHA-256 conferido) em $plugins")"
  fi
  fetch "https://github.com/docker/compose/releases/download/v$COMPOSE_VERSION/$COMPOSE_ASSET" "$WORK/docker-compose" \
    "$(pick "Downloading Compose $COMPOSE_VERSION" "Baixando o Compose $COMPOSE_VERSION")"
  verify "$WORK/docker-compose" "$COMPOSE_SHA256"
  run chmod 755 "$WORK/docker-compose"
  run mkdir -p "$plugins"
  run mv "$WORK/docker-compose" "$plugins/docker-compose"
  if [ "$PLAN" = 1 ]; then return 0; fi
  version_at_least "$(compose_version)" "$MIN_COMPOSE" ||
    die "$(pick "Compose doesn't answer after installing it in $plugins." "O Compose não responde depois de instalado em $plugins.")" \
      "$(pick "See what docker compose version says, then run this again." "Veja o que diz o comando docker compose version e rode de novo.")"
  t_step "$(pick "Compose $COMPOSE_VERSION, installed in $plugins (SHA-256 checked)" \
    "Compose $COMPOSE_VERSION, instalado em $plugins (SHA-256 conferido)")"
}

compose_version() {
  version=$(docker compose version --short </dev/null 2>/dev/null || :)
  version=${version#v}
  # Without the plugin, docker answers with its own usage.
  case $version in [0-9]*.[0-9]*) printf '%s' "$version" ;; esac
}

# Docker, or the agents' computer, needs root (ROOT_WHY, and ROOT_FIX without sudo): the same install again, as
# root. Under curl | sh, $0 is the shell and there is no file to run again, so it downloads the published installer.
as_root() {
  command -v sudo >/dev/null 2>&1 ||
    die "$ROOT_WHY$(pick ", and this computer has no sudo." ", e este computador não tem o sudo.")" "$ROOT_FIX"
  script=$0
  if is_installer "$script"; then
    t_info "$ROOT_WHY: $(pick "running this installer again as root" "rodando o instalador de novo como root")"
  else
    script=$WORK/install.sh
    t_info "$ROOT_WHY: $(pick "downloading this installer to run it again as root" \
      "baixando o instalador para rodar de novo como root")"
    fetch "$INSTALL_URL" "$script" "$(pick "Downloading this installer" "Baixando o instalador")"
  fi
  # The root run speaks the same language: sudo may drop the locale, and DOUGBOT_LANG with it.
  if [ -z "$LANG_FLAG" ]; then set -- --lang "$SAY" "$@"; fi
  # An install this user has keeps its folder: as root, the default folder is another one.
  if [ -z "$DIR_FLAG" ] && [ -f "${HOME:-}/dougbot/.env" ]; then DIR_FLAG=$HOME/dougbot; fi
  if [ -z "$DIR_FLAG" ] && dougbot_folder "${HOME:-}/agentes"; then DIR_FLAG=$HOME/agentes; fi
  if [ -n "$DIR_FLAG" ]; then set -- --dir "$DIR_FLAG" "$@"; fi
  if [ "$YES" = 1 ]; then set -- --yes "$@"; fi
  t_shell "sudo sh $script $*${GITHUB_LOGIN:+ --github ${GITHUB_LOGIN%%:*}:…}"
  # Docker's sign-in goes on with it, to the root run that uses Docker (the token itself is never printed).
  if [ -n "$GITHUB_LOGIN" ]; then set -- "$@" --github "$GITHUB_LOGIN"; fi
  if [ "$PLAN" = 1 ]; then
    t_gap
    t_end "$(pick "With --plan it stops here. As root, --plan shows the rest." \
      "Com --plan ele para aqui. Como root, o --plan mostra o resto.")"
    exit 0
  fi
  # The setup's options given in the environment go along, which sudo otherwise drops. By name only: their values,
  # a Tailscale key say, never show in a process list.
  # Shell built-ins only: export -p prints "export NAME=…", one line per name.
  kept=''
  while IFS= read -r line; do
    name=${line#export }
    name=${name#declare -x }
    case $name in DOUGBOT_SETUP_*=* | DOUGBOT_INSTALL_SETUP=*) kept=${kept:+$kept,}${name%%=*} ;; esac
  done <<NAMES
$(export -p)
NAMES
  # Waited for rather than exec'd: a downloaded copy lives in this run's temporary folder, which it then removes.
  status=0
  if [ -n "$kept" ]; then
    sudo --preserve-env="${kept%,}" sh "$script" "$@" || status=$?
  else
    sudo sh "$script" "$@" || status=$?
  fi
  exit "$status"
}

# Whether $1 is a DougBot install from before the rename, which keeps its folder: one the original project (agentes.chat)
# made names that project's image in its compose file, and DougBot never opens its database (the two migration histories
# split in 2026-11), so it is left as it is (docs/adr/doug-0044-dougbot-official-repo.md, addendum of 2026-12-08).
dougbot_folder() {
  [ -f "$1/.env" ] || return 1
  for compose in compose.yaml compose.yml docker-compose.yml docker-compose.yaml; do
    [ -f "$1/$compose" ] || continue
    if grep -Eq 'agentes-chat/agentes([^-/[:alnum:]_]|$)' "$1/$compose"; then
      return 1
    fi
    return 0
  done
  return 1
}

# Whether $1 is this file (sh install.sh) rather than the shell reading it from a pipe.
is_installer() {
  [ -f "$1" ] || return 1
  { IFS= read -r _ && IFS= read -r second; } <"$1" || return 1
  [ "$second" = "# DougBot installer: a self-hosted DougBot on this computer, in one command." ]
}

get_bun() {
  if command -v bun >/dev/null 2>&1; then
    have=$(bun --version </dev/null 2>/dev/null || :)
    if version_at_least "$have" "$BUN_VERSION"; then
      BUN=$(command -v bun)
      t_step "Bun $have ($BUN)"
      return 0
    fi
  fi
  BUN=$DIR/.runtime/bun
  if [ -x "$BUN" ] && [ "$("$BUN" --version </dev/null 2>/dev/null || :)" = "$BUN_VERSION" ]; then
    t_step "Bun $BUN_VERSION ($BUN)"
    return 0
  fi
  if [ "$PLAN" = 1 ]; then
    t_step "$(pick "Bun $BUN_VERSION, to run the setup: downloading it (SHA-256 checked) into $DIR/.runtime" \
      "Bun $BUN_VERSION, para rodar o assistente: baixa (SHA-256 conferido) em $DIR/.runtime")"
  fi
  fetch "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-$BUN_TARGET.zip" "$WORK/bun.zip" \
    "$(pick "Downloading Bun $BUN_VERSION" "Baixando o Bun $BUN_VERSION")"
  verify "$WORK/bun.zip" "$BUN_SHA256"
  if [ "$PLAN" = 1 ] || command -v unzip >/dev/null 2>&1; then
    run unzip -q -o "$WORK/bun.zip" -d "$WORK"
  elif command -v python3 >/dev/null 2>&1; then
    run python3 -m zipfile -e "$WORK/bun.zip" "$WORK"
  else
    die "$(pick "Unpacking Bun needs unzip or python3, and this computer has neither." \
      "Para abrir o Bun é preciso o unzip ou o python3, e este computador não tem nenhum dos dois.")" \
      "$(pick "Install unzip (apt-get install unzip, say) and run this again." \
        "Instale o unzip (apt-get install unzip, por exemplo) e rode de novo.")"
  fi
  run chmod 755 "$WORK/bun-$BUN_TARGET/bun"
  run mkdir -p "$DIR/.runtime"
  run mv "$WORK/bun-$BUN_TARGET/bun" "$BUN"
  if [ "$PLAN" = 1 ]; then return 0; fi
  [ "$("$BUN" --version </dev/null 2>/dev/null || :)" = "$BUN_VERSION" ] ||
    die "$(pick "Bun $BUN_VERSION doesn't start on this computer." "O Bun $BUN_VERSION não funciona neste computador.")" \
      "$(pick "The manual steps don't need it: $GUIDE" "O passo a passo manual não precisa dele: $GUIDE")"
  t_step "$(pick "Bun $BUN_VERSION for the setup, in $DIR/.runtime (SHA-256 checked)" \
    "Bun $BUN_VERSION para o assistente, em $DIR/.runtime (SHA-256 conferido)")"
}

# --- term.sh: packages/setup/src/term-sh.ts, kept equal by a test ---
# The DougBot look for the POSIX installers, as packages/setup/src/term.ts draws it: plain where a
# terminal can't take it (no color with NO_COLOR or TERM=dumb, ASCII marks and no logo on the Linux console), and
# no line, logo or animation when the output isn't a terminal (cloud-init, CI, the setup reading it). Only
# function definitions, so a download cut short runs nothing.
#
# Its own few words are English; a script that speaks another language sets T_WORD_YES, T_WORD_NO, T_WORD_HINT (what
# t_ask shows), T_WORD_YES_KEYS (the first letters that mean yes, as a pattern), T_WORD_STOPPED and T_WORD_CANCELED.

# t_init FD: everything goes to FD (1, or 2 when stdout is for --json), drawn for what that terminal shows.
t_init() {
  T_FD=$1 T_FRAME=0 T_OPEN=0 T_DEPTH=0 T_UNI=1 T_COLS=80 T_FOLD=0 T_LOG=''
  # A link in prose, without the punctuation after it.
  T_URL='https?://[^ <>"]*[^ <>".,:;)]'
  E=$(printf '\033')
  if [ "${TERM:-}" = linux ]; then T_UNI=0; fi
  if [ -t "$T_FD" ] && [ "${TERM:-dumb}" != dumb ]; then
    # A log keeps each line whole, for grep; a terminal gets them wrapped at its width.
    if command -v fold >/dev/null 2>&1; then T_FOLD=1; fi
    T_FRAME=1
    if [ -z "${NO_COLOR+x}" ]; then
      case ${COLORTERM:-} in
        truecolor | 24bit) T_DEPTH=24 ;;
        *) case ${TERM:-} in *256color*) T_DEPTH=256 ;; *) T_DEPTH=16 ;; esac ;;
      esac
    fi
    # tput only reads the terminal. uutils' stty (Ubuntu 26.04) writes it back even for `size`, and a write from
    # outside the foreground stops the installer for good: `curl ... | sudo sh` under sudo-rs runs it there.
    if command -v tput >/dev/null 2>&1; then
      { T_COLS=$(tput cols <&4 2>/dev/null) || :; } 4<&"$T_FD"
    else
      T_COLS=$( (stty size </dev/tty | cut -d ' ' -f 2) 2>/dev/null) || :
    fi
  fi
  case $T_COLS in '' | *[!0-9]*) T_COLS=80 ;; esac
  if [ "$T_COLS" -gt 80 ]; then T_COLS=80; fi
  if [ "$T_COLS" -lt 20 ]; then T_COLS=20; fi
  t_style
}

# The marks and the SGR codes for what t_init found; the line (T_B) once t_intro opens the frame.
t_style() {
  if [ "$T_UNI" = 1 ]; then
    M_START=┌ M_BAR=│ M_END=└ M_DONE=◇ M_ASK=◆ M_INFO=● M_WARN=▲ M_FAIL=■ M_SPIN=◒
  else
    M_START=+ M_BAR='|' M_END=+ M_DONE=o M_ASK='?' M_INFO='*' M_WARN='!' M_FAIL=x M_SPIN=-
  fi
  C_BOLD='' C_DIM='' C_ACC='' C_OK='' C_WARN='' C_FAIL='' C_OFF='' C_BADGE=''
  if [ "$T_DEPTH" != 0 ]; then
    C_BOLD="${E}[1m" C_DIM="${E}[2m" C_OK="${E}[32m" C_WARN="${E}[33m" C_FAIL="${E}[31m" C_OFF="${E}[0m"
    case $T_DEPTH in
      24) C_ACC="${E}[38;2;63;127;0m" C_BADGE="${E}[48;2;156;250;5;38;2;10;10;10m" ;;
      256) C_ACC="${E}[38;5;64m" C_BADGE="${E}[48;5;118;38;5;16m" ;;
      *) C_ACC="${E}[32m" C_BADGE="${E}[102;30m" ;;
    esac
  fi
  T_B=' '
  if [ "$T_OPEN" = 1 ]; then T_B="$C_DIM$M_BAR$C_OFF"; fi
}

# t_say MARK STYLE TEXT…: the mark, then the text wrapped under the line, in STYLE, its URLs in the accent.
t_say() {
  t_m=$1 t_s=$2
  shift 2
  printf '%s\n' "$*" | t_fold | while IFS= read -r t_l; do
    t_l=${t_l% }
    if [ -n "$C_ACC" ] && t_k=$( (printf '%s\n' "$t_l" | sed -E "s#$T_URL#$C_ACC&$C_OFF$t_s#g") 2>/dev/null); then
      t_l=$t_k
    fi
    if [ -z "$t_l" ]; then printf '%s\n' "$t_m"; else printf '%s  %s%s%s\n' "$t_m" "$t_s" "$t_l" "${t_s:+$C_OFF}"; fi
    t_m=$T_B
  done >&"$T_FD"
}

# t_fold [LEFT]: lines onto the width left beside the line, or beside LEFT columns (as they are, on a computer
# without fold).
t_fold() {
  if [ "$T_FOLD" = 1 ]; then
    fold -s -w $((T_COLS - ${1:-3}))
  else
    while IFS= read -r t_l; do printf '%s\n' "$t_l"; done
  fi
}

t_step() { t_say "$C_OK$M_DONE$C_OFF" '' "$*"; }   # ◇ done or checked
t_info() { t_say "$C_ACC$M_INFO$C_OFF" "$C_BOLD" "$*"; }   # ● to read or do
t_warn() { t_say "$C_WARN$M_WARN$C_OFF" '' "$*"; }   # ▲ not as hoped, but it goes on
t_line() { t_say "$T_B" '' "$*"; }   # prose under the line
t_note() { t_say "$T_B" "$C_DIM" "$*"; }   # quieter prose
# t_cmd COMMAND [LABEL]: a command or a link to copy, on a line of its own, never wrapped.
t_cmd() { printf '%s    %s%s%s%s\n' "$T_B" "${2:+$C_DIM$2$C_OFF  }" "$C_ACC" "$1" "$C_OFF" >&"$T_FD"; }
# t_shell COMMAND: a command this runs (--plan, a failure), whole.
t_shell() { printf '%s  %s$ %s%s\n' "$T_B" "$C_DIM" "$*" "$C_OFF" >&"$T_FD"; }
t_gap() { if [ "$T_OPEN" = 1 ]; then printf '%s\n' "$T_B"; else printf '\n'; fi >&"$T_FD"; }

# t_fail ERROR [FIX]: ■ what failed, then how to fix it, and the end of the frame. On stderr.
t_fail() {
  t_fd=$T_FD T_FD=2
  t_say "$C_FAIL$M_FAIL$C_OFF" "$C_BOLD" "$1"
  if [ $# -gt 1 ]; then t_say "$T_B" '' "$2"; fi
  t_stop
  T_FD=$t_fd
}

# └ Stopped where the frame is drawn. A log ends on the failure itself, so whatever reads its last line for
# the reason (the setup, a provisioner) finds it there.
t_stop() { if [ "$T_OPEN" = 1 ]; then t_end "${T_WORD_STOPPED:-Stopped}"; fi; }

# t_end [TEXT]: └ and TEXT once the frame is open, which closes it; a log gets TEXT alone.
t_end() {
  if [ "$T_OPEN" = 1 ]; then
    T_OPEN=0 T_B=' '
    t_say "$C_DIM$M_END$C_OFF" '' "${1:-}"
  elif [ "$T_FRAME" = 0 ] && [ -n "${1:-}" ]; then
    printf '%s\n' "$1" >&"$T_FD"
  fi
}

# t_intro TITLE: the logo where it fits, then ┌ and the badge, and the line from here on. A log gets the title.
t_intro() {
  if [ "$T_FRAME" = 0 ]; then
    printf 'DougBot %s\n' "$1" >&"$T_FD"
    return 0
  fi
  if [ "$T_UNI" = 1 ] && [ "$T_COLS" -ge 64 ]; then t_logo; fi
  t_b=DougBot
  if [ "$T_DEPTH" != 0 ]; then t_b="$C_BADGE DougBot $C_OFF"; fi
  T_OPEN=1
  t_style
  # The title beside the badge's columns, its wrap under the line.
  t_m="$C_DIM$M_START$C_OFF  $t_b"
  printf '%s\n' "$1" | t_fold 18 | while IFS= read -r t_l; do
    printf '%s %s\n' "$t_m" "${t_l% }"
    t_m="$T_B "
  done >&"$T_FD"
  printf '%s\n' "$T_B" >&"$T_FD"
}

# The logo. The mark: the Doug's head on the 12×12 grid of term.ts's LOGO_MARK, rows of pixels where 0-4 are its
# greens (deep to light), w its eyes and . nothing. Beside it, "DougBot" in pixels as term.ts's wordLines draws it,
# "Bot" muted. Two rows of pixels make one line of ▀▄█.
t_logo() {
  printf '\n' >&"$T_FD"
  set -- .....4343... ....434343.. '▄▄▄▄                    ' '▄▄▄▄         ▄' \
    .....434343. ....3232323. '█   █  ▄▄▄  ▄   ▄  ▄▄▄▄ ' '█   █  ▄▄▄  ▄█▄▄' \
    ..232323232. .1212121212. '█   █ █   █ █   █ █   █ ' '█▀▀▀▄ █   █  █' \
    .21ww21ww21. .12ww12ww12. '█   █ █   █ █   █ █   █ ' '█   █ █   █  █' \
    .10ww10ww10. .0101010101. '▀▀▀▀   ▀▀▀   ▀▀▀▀  ▀▀▀█ ' '▀▀▀▀   ▀▀▀    ▀▀' \
    .0000000000. ...000000... '                   ▀▀▀' ''
  while [ $# -ge 4 ]; do
    t_top=$1 t_bot=$2 t_doug=$3 t_botw=$4
    shift 4
    t_line=''
    while [ -n "$t_top" ]; do
      t_cell "${t_top%"${t_top#?}"}" "${t_bot%"${t_bot#?}"}"
      t_line=$t_line$t_c
      t_top=${t_top#?} t_bot=${t_bot#?}
    done
    if [ -n "$t_botw" ]; then
      printf '  %s%s   %s%s%s%s\n' "$t_line" "$C_OFF" "$t_doug" "$C_DIM" "$t_botw" "$C_OFF" >&"$T_FD"
    else
      printf '  %s%s   %s\n' "$t_line" "$C_OFF" "$t_doug" >&"$T_FD"
    fi
  done
  printf '\n' >&"$T_FD"
}

# t_cell TOP BOTTOM: two pixels as one character, in $t_c.
t_cell() {
  if [ "$T_DEPTH" = 0 ]; then
    # One color: the body, its eyes left out (the mono logo).
    case $1$2 in
      [0-4][0-4]) t_c='█' ;;
      [0-4]?) t_c='▀' ;;
      ?[0-4]) t_c='▄' ;;
      *) t_c=' ' ;;
    esac
    return 0
  fi
  case $1$2 in
    ..) t_c=' ' ;;
    ?.) t_tone 38 "$1" && t_c="${E}[0;${t_n}m▀" ;;
    .?) t_tone 38 "$2" && t_c="${E}[0;${t_n}m▄" ;;
    *)
      t_tone 38 "$1"
      t_f=$t_n
      t_tone 38 "$2"
      if [ "$t_n" = "$t_f" ]; then
        t_c="${E}[0;${t_f}m█"
      else
        t_tone 48 "$2"
        t_c="${E}[0;$t_f;${t_n}m▀"
      fi
      ;;
  esac
}

# t_tone LAYER PIXEL: the SGR parameter of a pixel's tone as foreground (38) or background (48), in $t_n.
t_tone() {
  case $T_DEPTH in
    24)
      case $2 in
        0) t_n='62;120;0' ;; 1) t_n='100;180;0' ;; 2) t_n='132;228;7' ;; 3) t_n='156;250;5' ;;
        4) t_n='197;255;82' ;; *) t_n='10;10;10' ;;
      esac
      t_n="$1;2;$t_n"
      ;;
    256)
      case $2 in 0) t_n=64 ;; 1) t_n=70 ;; 2) t_n=112 ;; 3) t_n=118 ;; 4) t_n=155 ;; *) t_n=16 ;; esac
      t_n="$1;5;$t_n"
      ;;
    *)
      # Green for the deep tones, bright green for the light ones, black for the eyes.
      case $1$2 in
        380 | 381) t_n=32 ;; 38w) t_n=30 ;; 38?) t_n=92 ;; 480 | 481) t_n=42 ;; 48w) t_n=40 ;; *) t_n=102 ;;
      esac
      ;;
  esac
}

# t_ask QUESTION: yes or no on the terminal (Enter is yes); it stays as ◇ QUESTION Yes or No.
t_ask() {
  t_fd=$T_FD T_FD=3
  {
    t_say "$C_ACC$M_ASK$C_OFF" "$C_BOLD" "$1"
    printf '%s  %s%s%s ' "$C_ACC$M_BAR$C_OFF" "$C_DIM" "${T_WORD_HINT:-(Y/n)}" "$C_OFF" >&3
  } 3>/dev/tty
  T_FD=$t_fd
  read -r t_a </dev/tty || t_a=n
  case $t_a in '' | ${T_WORD_YES_KEYS:-[Yy]}*) t_a=${T_WORD_YES:-Yes} ;; *) t_a=${T_WORD_NO:-No} ;; esac
  if [ "$T_FRAME" = 1 ]; then
    t_n=$(printf '%s\n' "$1" | t_fold | wc -l) || t_n=1
    printf '%s[%dA\r%s[J' "$E" $((t_n + 1)) "$E" >/dev/tty
  fi
  t_say "$C_OK$M_DONE$C_OFF" '' "$1 $t_a"
  [ "$t_a" = "${T_WORD_YES:-Yes}" ]
}

# t_run LABEL COMMAND…: COMMAND under a spinner with the seconds beside LABEL, its output kept in $T_LOG (in
# $T_LOGS when set) for t_tail; its exit status. The spinner turns beside COMMAND, not COMMAND beside it: a
# command sent to the background ignores Ctrl-C, which this way reaches COMMAND as from the terminal, then stops
# this with "Canceled". Without a terminal: LABEL once, and COMMAND's output in the log as it comes.
t_run() {
  t_label=$1
  shift
  if [ "$T_FRAME" = 0 ]; then
    t_say "$M_SPIN" '' "$t_label"
    "$@" >&"$T_FD" 2>&1 </dev/null
    return
  fi
  T_LOG=$(mktemp "${T_LOGS:-${TMPDIR:-/tmp}}/dougbot-log.XXXXXX" 2>/dev/null) || T_LOG=/dev/null
  t_spin "$$" "$t_label" &
  t_sp=$!
  trap 't_unspin; t_say "$C_FAIL$M_FAIL$C_OFF" "" "${T_WORD_CANCELED:-Canceled}"; t_end; exit 130' INT TERM HUP
  t_rc=0
  "$@" >"$T_LOG" 2>&1 </dev/null || t_rc=$?
  trap - INT TERM HUP
  t_unspin
  if [ "$t_rc" = 0 ] && [ "$T_LOG" != /dev/null ]; then rm -f "$T_LOG"; fi
  return "$t_rc"
}

t_unspin() {
  kill "$t_sp" 2>/dev/null || :
  wait "$t_sp" 2>/dev/null || :
  printf '\r%s[2K' "$E" >&"$T_FD"
}

# t_spin PID LABEL: the spinner, drawn every 0.2 s while PID (the installer) runs.
t_spin() {
  t_i=0 t_t0=$(date +%s)
  t_lab=$(printf '%s' "$2" | cut -c "1-$((T_COLS - 12))")
  while kill -0 "$1" 2>/dev/null; do
    case $T_UNI$((t_i % 4)) in
      10) t_f=◒ ;; 11) t_f=◐ ;; 12) t_f=◓ ;; 13) t_f=◑ ;; 00) t_f=- ;; 01) t_f=\\ ;; 02) t_f='|' ;; *) t_f=/ ;;
    esac
    t_s=$(($(date +%s) - t_t0)) t_time=''
    if [ "$t_s" -ge 60 ]; then
      t_time="  $C_DIM$((t_s / 60))m $((t_s % 60 / 10))$((t_s % 10))s$C_OFF"
    elif [ "$t_s" -ge 3 ]; then
      t_time="  $C_DIM${t_s}s$C_OFF"
    fi
    printf '\r%s[2K%s  %s%s' "$E" "$C_ACC$t_f$C_OFF" "$t_lab" "$t_time" >&"$T_FD"
    sleep 0.2 2>/dev/null || sleep 1
    t_i=$((t_i + 1))
  done
}

# t_tail FILE: the last lines of a failed command's output, quiet, under the line.
t_tail() {
  if [ -f "$1" ]; then tail -n 12 "$1" | tr -d '\r' | while IFS= read -r t_l; do t_note "$t_l"; done; fi
}
# --- end of term.sh ---

main "$@"
