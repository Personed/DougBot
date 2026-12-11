#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""aplicar.py — aplica e desfaz os ajustes que não pedem senha.

A skill aplica sozinha dois tipos de ajuste:

  claude   variáveis na chave "env" do settings.json do Claude Code
  auto     variáveis do Ollama, com 'launchctl setenv' (valem até reiniciar o Mac)

O resto (sudo, manual, instalar) é só mostrado: quem decide e executa é a pessoa.
Tudo o que muda fica anotado em ~/.calibrar-mac/aplicado.json com o valor que
havia antes, e o settings.json ganha uma cópia de segurança em
~/.calibrar-mac/backups/ antes de cada gravação. 'desfazer' devolve só as chaves
que a skill mudou, e só se ninguém mexeu nelas depois.

Este arquivo também instala e remove o aviso de primeiro acesso (um hook de
início de sessão do Claude Code).

Só biblioteca padrão; funciona a partir do Python 3.9.
"""

import datetime
import json
import os
import shutil
import stat
import subprocess
import sys

PASTA_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
CASA = os.path.expanduser(os.environ.get("CALIBRAR_MAC_HOME", "~/.calibrar-mac"))
ARQ_APLICADO = os.path.join(CASA, "aplicado.json")
PASTA_BACKUPS = os.path.join(CASA, "backups")
TIPOS_APLICAVEIS = ("claude", "auto")
ESQUEMA = 1


def agora():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def caminho_curto(caminho):
    casa = os.path.expanduser("~")
    return "~" + caminho[len(casa):] if caminho and caminho.startswith(casa) else caminho


# ---------------------------------------------------------------------------
# settings.json do Claude Code
# ---------------------------------------------------------------------------
def caminho_settings():
    """O settings.json da conta do Claude Code que está rodando a skill.
    CALIBRAR_MAC_CLAUDE_SETTINGS troca o arquivo (serve para testes)."""
    forcado = os.environ.get("CALIBRAR_MAC_CLAUDE_SETTINGS")
    if forcado:
        return os.path.expanduser(forcado)
    pasta = os.environ.get("CLAUDE_CONFIG_DIR")
    return os.path.join(os.path.expanduser(pasta) if pasta else os.path.expanduser("~/.claude"), "settings.json")


def ler_settings(caminho=None):
    """Devolve (dados, erro). Arquivo ausente é um settings vazio; arquivo que não
    é JSON válido é erro, e a skill não grava por cima."""
    caminho = caminho or caminho_settings()
    if not os.path.exists(caminho):
        return {}, None
    try:
        with open(caminho, "r", encoding="utf-8") as f:
            texto = f.read()
        dados = json.loads(texto) if texto.strip() else {}
    except (OSError, ValueError) as e:
        return None, "não foi possível ler %s (%s)" % (caminho_curto(caminho), e)
    if not isinstance(dados, dict):
        return None, "%s não tem o formato esperado" % caminho_curto(caminho)
    return dados, None


def _podar_backups(manter=30):
    """Fica com as cópias mais novas do settings.json; as antigas saem."""
    copias = sorted(f for f in os.listdir(PASTA_BACKUPS) if f.startswith("settings-") and f.endswith(".json"))
    for f in copias[:-manter]:
        try:
            os.remove(os.path.join(PASTA_BACKUPS, f))
        except OSError:
            pass


def gravar_settings(dados, caminho=None):
    """Grava o settings.json com cópia de segurança. Devolve o caminho da cópia
    (None quando o arquivo não existia)."""
    caminho = os.path.realpath(caminho or caminho_settings())
    copia = None
    modo = 0o600
    if os.path.exists(caminho):
        os.makedirs(PASTA_BACKUPS, mode=0o700, exist_ok=True)
        carimbo = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        copia = os.path.join(PASTA_BACKUPS, "settings-%s.json" % carimbo)
        shutil.copy2(caminho, copia)
        os.chmod(copia, 0o600)
        _podar_backups()
        modo = stat.S_IMODE(os.stat(caminho).st_mode)
    else:
        os.makedirs(os.path.dirname(caminho), exist_ok=True)
    temporario = caminho + ".calibrar-mac.tmp"
    with open(temporario, "w", encoding="utf-8") as f:
        f.write(json.dumps(dados, ensure_ascii=False, indent=2) + "\n")
    os.chmod(temporario, modo)
    os.replace(temporario, caminho)
    return copia


def env_do_claude(caminho=None):
    """As variáveis que já estão na chave "env" do settings.json."""
    dados, erro = ler_settings(caminho)
    if erro or not isinstance(dados.get("env"), dict):
        return {}
    return {k: str(v) for k, v in dados["env"].items()}


# ---------------------------------------------------------------------------
# Registro do que foi mudado
# ---------------------------------------------------------------------------
def ler_registro():
    try:
        with open(ARQ_APLICADO, "r", encoding="utf-8") as f:
            r = json.load(f)
    except (OSError, ValueError):
        r = {}
    r.setdefault("esquema", ESQUEMA)
    r.setdefault("claude", {})
    r["claude"].setdefault("chaves", {})
    r.setdefault("launchctl", {})
    r["launchctl"].setdefault("chaves", {})
    return r


def gravar_registro(registro):
    os.makedirs(CASA, mode=0o700, exist_ok=True)
    with open(ARQ_APLICADO, "w", encoding="utf-8") as f:
        f.write(json.dumps(registro, ensure_ascii=False, indent=2) + "\n")
    os.chmod(ARQ_APLICADO, 0o600)


def _anotar(chaves, chave, antes, depois):
    """Guarda o valor original da primeira vez; nas seguintes só atualiza o 'depois'."""
    if chave in chaves:
        chaves[chave]["depois"] = depois
    else:
        chaves[chave] = {"antes": antes, "depois": depois}


# ---------------------------------------------------------------------------
# launchctl (variáveis do Ollama)
# ---------------------------------------------------------------------------
def _launchctl(*args):
    try:
        r = subprocess.run(["/bin/launchctl"] + list(args), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True, timeout=10)
        return r.returncode, r.stdout.strip(), r.stderr.strip()
    except (OSError, subprocess.SubprocessError) as e:
        return 1, "", str(e)


def launchctl_ler(chave):
    rc, out, _ = _launchctl("getenv", chave)
    return out if rc == 0 and out != "" else None


# ---------------------------------------------------------------------------
# Aplicar
# ---------------------------------------------------------------------------
def aplicar(itens, simular=False, tipos=TIPOS_APLICAVEIS, nivel=None, area=None):
    """Aplica os itens dos tipos pedidos. Devolve um dict com:
      aplicados  [{id, titulo, tipo, mudancas: {chave: {antes, depois}}}]
      ja_estava  [{id, titulo}]
      mostrar    [item]   o que fica para a pessoa (sudo, manual, instalar)
      erros      [texto]
      settings, backup
    """
    saida = {"aplicados": [], "ja_estava": [], "mostrar": [], "erros": [], "simulado": bool(simular),
             "settings": caminho_curto(caminho_settings()), "backup": None}
    registro = ler_registro()
    pedir_claude = {}
    donos = {}
    for item in itens:
        tipo = item.get("tipo")
        if tipo not in TIPOS_APLICAVEIS or tipo not in tipos or not item.get("variaveis"):
            if not item.get("feito"):
                saida["mostrar"].append(item)
            continue
        if tipo == "claude":
            for k, v in item["variaveis"].items():
                pedir_claude[k] = str(v)
                donos[k] = item
        elif tipo == "auto":
            mudancas = {}
            for k, v in sorted(item["variaveis"].items()):
                antes = launchctl_ler(k)
                if antes == str(v):
                    continue
                if not simular:
                    rc, _, err = _launchctl("setenv", k, str(v))
                    if rc != 0:
                        saida["erros"].append("launchctl setenv %s falhou: %s" % (k, err or "erro desconhecido"))
                        continue
                    _anotar(registro["launchctl"]["chaves"], k, antes, str(v))
                mudancas[k] = {"antes": antes, "depois": str(v)}
            destino = saida["aplicados"] if mudancas else saida["ja_estava"]
            destino.append({"id": item["id"], "titulo": item["titulo"], "tipo": tipo, "mudancas": mudancas})

    if pedir_claude:
        dados, erro = ler_settings()
        if erro:
            saida["erros"].append("Claude Code: %s. Nada foi gravado nesse arquivo." % erro)
            for item in {id(i): i for i in donos.values()}.values():
                saida["mostrar"].append(item)
        else:
            env_existia = isinstance(dados.get("env"), dict)
            env = dados["env"] if env_existia else {}
            por_item = {}
            for k, v in sorted(pedir_claude.items()):
                antes = env.get(k)
                antes = None if antes is None else str(antes)
                if antes == v:
                    por_item.setdefault(id(donos[k]), (donos[k], {}))
                    continue
                por_item.setdefault(id(donos[k]), (donos[k], {}))[1][k] = {"antes": antes, "depois": v}
            total = {k: m for _, mud in por_item.values() for k, m in mud.items()}
            if total and not simular:
                for k, m in total.items():
                    env[k] = m["depois"]
                dados["env"] = env
                try:
                    saida["backup"] = caminho_curto(gravar_settings(dados))
                except OSError as e:
                    saida["erros"].append("Claude Code: não foi possível gravar o settings.json (%s)." % e)
                    for item, _ in por_item.values():
                        saida["mostrar"].append(item)
                    por_item = {}
                else:
                    for k, m in total.items():
                        _anotar(registro["claude"]["chaves"], k, m["antes"], m["depois"])
                    registro["claude"]["arquivo"] = os.path.realpath(caminho_settings())
                    registro["claude"].setdefault("env_existia", env_existia)
                    if saida["backup"]:
                        registro["claude"].setdefault("primeiro_backup", saida["backup"])
            for item, mud in por_item.values():
                destino = saida["aplicados"] if mud else saida["ja_estava"]
                destino.append({"id": item["id"], "titulo": item["titulo"], "tipo": "claude", "mudancas": mud})

    if not simular and (registro["claude"]["chaves"] or registro["launchctl"]["chaves"]):
        registro["quando"] = agora()
        registro["nivel"], registro["area"] = nivel, area
        gravar_registro(registro)
    return saida


def desfazer(simular=False):
    """Devolve as chaves que a skill mudou ao valor de antes. Uma chave que foi
    alterada depois (por outra pessoa ou outro programa) fica como está."""
    saida = {"desfeitos": [], "mantidos": [], "erros": [], "simulado": bool(simular), "backup": None}
    if not os.path.exists(ARQ_APLICADO):
        saida["erros"].append("Não há nada para desfazer: a skill não aplicou nenhum ajuste neste Mac.")
        return saida
    registro = ler_registro()

    chaves = registro["claude"]["chaves"]
    if chaves:
        arquivo = registro["claude"].get("arquivo") or caminho_settings()
        dados, erro = ler_settings(arquivo)
        if erro:
            saida["erros"].append("Claude Code: %s. Nada foi desfeito nesse arquivo." % erro)
        else:
            env = dados.get("env") if isinstance(dados.get("env"), dict) else {}
            mudou = False
            for k, m in sorted(chaves.items()):
                atual = env.get(k)
                atual = None if atual is None else str(atual)
                if atual != m["depois"]:
                    saida["mantidos"].append({"chave": k, "onde": "Claude Code", "atual": atual,
                                              "motivo": "o valor foi alterado depois; ficou como está"})
                    continue
                if m["antes"] is None:
                    env.pop(k, None)
                else:
                    env[k] = m["antes"]
                mudou = True
                saida["desfeitos"].append({"chave": k, "onde": "Claude Code", "de": m["depois"], "para": m["antes"]})
            if mudou and not simular:
                if env:
                    dados["env"] = env
                elif "env" in dados and not registro["claude"].get("env_existia", True):
                    del dados["env"]
                else:
                    dados["env"] = env
                try:
                    saida["backup"] = caminho_curto(gravar_settings(dados, arquivo))
                except OSError as e:
                    saida["erros"].append("Claude Code: não foi possível gravar o settings.json (%s)." % e)

    for k, m in sorted(registro["launchctl"]["chaves"].items()):
        atual = launchctl_ler(k)
        if atual != m["depois"]:
            saida["mantidos"].append({"chave": k, "onde": "launchctl", "atual": atual,
                                      "motivo": "o valor foi alterado depois ou o Mac foi reiniciado; ficou como está"})
            continue
        if not simular:
            rc, _, err = _launchctl("unsetenv", k) if m["antes"] is None else _launchctl("setenv", k, m["antes"])
            if rc != 0:
                saida["erros"].append("launchctl não conseguiu devolver %s: %s" % (k, err or "erro desconhecido"))
                continue
        saida["desfeitos"].append({"chave": k, "onde": "launchctl", "de": m["depois"], "para": m["antes"]})

    if not simular and not saida["erros"]:
        os.makedirs(PASTA_BACKUPS, mode=0o700, exist_ok=True)
        destino = os.path.join(PASTA_BACKUPS, "aplicado-%s.json" % datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
        os.replace(ARQ_APLICADO, destino)
    return saida


# ---------------------------------------------------------------------------
# Aviso de primeiro acesso (hook de início de sessão do Claude Code)
# ---------------------------------------------------------------------------
def python_estavel():
    """O Python que o hook vai chamar. Dentro de um ambiente virtual, usa o
    Python de base, que não some quando o ambiente é apagado."""
    if getattr(sys, "base_prefix", sys.prefix) != sys.prefix:
        base = getattr(sys, "_base_executable", None)
        if base and os.path.exists(base):
            return base
        return "/usr/bin/python3"
    exe = sys.executable or "/usr/bin/python3"
    # No macOS, /usr/bin/python3 é um atalho estável para o Python das ferramentas da
    # Apple; o endereço de dentro do Xcode muda quando o Xcode é atualizado ou movido.
    if ("/Xcode.app/" in exe or "/CommandLineTools/" in exe) and os.path.exists("/usr/bin/python3"):
        return "/usr/bin/python3"
    return exe


def comando_gancho():
    script = os.path.join(PASTA_SCRIPTS, "calibrar.py")
    # O teste de existência evita erro em toda sessão se a skill for removida.
    return 'test -f "%s" && "%s" "%s" gancho || true' % (script, python_estavel(), script)


def _eh_gancho(h):
    c = (h or {}).get("command") or ""
    return "calibrar.py" in c and " gancho" in c


def gancho_instalado(caminho=None):
    dados, erro = ler_settings(caminho)
    if erro or not dados:
        return False
    for entrada in (dados.get("hooks") or {}).get("SessionStart") or []:
        if any(_eh_gancho(h) for h in (entrada or {}).get("hooks") or []):
            return True
    return False


def instalar_gancho(simular=False):
    """Põe o aviso de primeiro acesso no settings.json. Devolve (mudou, texto)."""
    dados, erro = ler_settings()
    if erro:
        return False, "Claude Code: %s. O aviso não foi instalado." % erro
    hooks = dados.get("hooks")
    if hooks is None:
        hooks = {}
    if not isinstance(hooks, dict):
        return False, "A chave \"hooks\" do settings.json não tem o formato esperado. O aviso não foi instalado."
    lista = hooks.get("SessionStart")
    if lista is None:
        lista = []
    if not isinstance(lista, list):
        return False, "A chave \"hooks.SessionStart\" do settings.json não tem o formato esperado. O aviso não foi instalado."
    novo = {"type": "command", "command": comando_gancho(), "timeout": 10}
    for entrada in lista:
        for i, h in enumerate((entrada or {}).get("hooks") or []):
            if _eh_gancho(h):
                if h.get("command") == novo["command"]:
                    return False, "O aviso de primeiro acesso já estava instalado."
                if not simular:
                    entrada["hooks"][i] = novo
                    dados["hooks"] = hooks
                    gravar_settings(dados)
                return True, "O aviso de primeiro acesso foi atualizado para o endereço atual da skill."
    if not simular:
        lista.append({"matcher": "startup", "hooks": [novo]})
        hooks["SessionStart"] = lista
        dados["hooks"] = hooks
        gravar_settings(dados)
    return True, "Aviso de primeiro acesso instalado em %s." % caminho_curto(caminho_settings())


def remover_gancho(simular=False):
    dados, erro = ler_settings()
    if erro:
        return False, "Claude Code: %s. Nada foi removido." % erro
    hooks = dados.get("hooks")
    lista = (hooks or {}).get("SessionStart") if isinstance(hooks, dict) else None
    if not isinstance(lista, list) or not gancho_instalado():
        return False, "O aviso de primeiro acesso não estava instalado."
    novas = []
    for entrada in lista:
        if isinstance(entrada, dict) and isinstance(entrada.get("hooks"), list):
            resto = [h for h in entrada["hooks"] if not _eh_gancho(h)]
            if not resto:
                continue
            if len(resto) != len(entrada["hooks"]):
                entrada = dict(entrada)
                entrada["hooks"] = resto
        novas.append(entrada)
    if not simular:
        if novas:
            hooks["SessionStart"] = novas
        else:
            del hooks["SessionStart"]
        if not hooks:
            del dados["hooks"]
        gravar_settings(dados)
    return True, "Aviso de primeiro acesso removido de %s." % caminho_curto(caminho_settings())
