#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""calibrar.py — a porta de entrada da skill calibrar-mac.

  estado                 o que já existe (perfil, última medição) e a lista de áreas
  analisar               mede o Mac, monta a recomendação e o painel
  recomendar             refaz a recomendação e o painel com a última medição
  resumo                 mostra de novo o resumo em texto
  painel                 refaz o painel com outra área ou outro nível selecionado
  aplicar NIVEL [AREA]   aplica o nível, grava o perfil e mostra o que falta
  desfazer               devolve o que o último 'aplicar' mudou
  perfil                 mostra o perfil salvo (o contrato que outras skills leem)
  comparar               compara duas medições, antes e depois
  gancho                 aviso de primeiro acesso (chamado pelo hook de início de sessão)
  instalar-gancho        liga o aviso de primeiro acesso no Claude Code
  remover-gancho         desliga o aviso
  dispensar              não avisar mais no primeiro acesso

Tudo fica em ~/.calibrar-mac (ou em CALIBRAR_MAC_HOME). O resumo em texto sai no
stdout; o progresso da medição, no stderr.

Só biblioteca padrão; funciona a partir do Python 3.9.
"""

import argparse
import datetime
import glob
import json
import math
import os
import re
import statistics
import sys

PASTA_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
if PASTA_SCRIPTS not in sys.path:
    sys.path.insert(0, PASTA_SCRIPTS)

CASA = os.path.expanduser(os.environ.get("CALIBRAR_MAC_HOME", "~/.calibrar-mac"))
PASTA_MEDICOES = os.path.join(CASA, "medicoes")
ARQ_REC = os.path.join(CASA, "recomendacao.json")
ARQ_PAINEL = os.path.join(CASA, "painel.html")
ARQ_PAINEL_EMBUTIDO = os.path.join(CASA, "painel_embutido.html")
ARQ_PERFIL = os.path.join(CASA, "perfil.json")
ARQ_COMPARACAO = os.path.join(CASA, "comparacao.json")
ARQ_DISPENSADO = os.path.join(CASA, "dispensado")
ARQ_AVISOS = os.path.join(CASA, "primeiro_acesso.json")
SECOES_EMBUTIDO = ["cabecalho", "areas", "niveis", "tempos", "config", "ajustes", "comparacao"]
NIVEIS = ["leve", "equilibrado", "desempenho", "maximo"]
MAX_AVISOS = 3
DIAS_DA_OUTRA_MEDICAO = 90
ROTULO_TIPO = {"sudo": "pede senha de administrador", "auto": "a skill aplica", "claude": "a skill aplica no Claude Code",
               "manual": "você faz", "instalar": "instalação"}
NOME_MODO_MEDICAO = {"rapido": "rápida", "padrao": "padrão", "completo": "completa"}
UNIDADE = {"Miter/s": "milhões de operações/s", "GFLOPS": "bilhões de contas/s"}


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def agora():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def curto(caminho):
    casa = os.path.expanduser("~")
    return "~" + caminho[len(casa):] if caminho and caminho.startswith(casa) else caminho


def ler_json(caminho, padrao=None):
    try:
        with open(caminho, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return padrao


def gravar_json(caminho, dados):
    os.makedirs(os.path.dirname(caminho), mode=0o700, exist_ok=True)
    temporario = caminho + ".tmp"
    with open(temporario, "w", encoding="utf-8") as f:
        f.write(json.dumps(dados, ensure_ascii=False, indent=2) + "\n")
    os.replace(temporario, caminho)


def data_curta(iso):
    try:
        d = datetime.datetime.fromisoformat(iso)
    except (TypeError, ValueError):
        return iso or "data desconhecida"
    return d.strftime("%d/%m/%Y às %H:%M")


def dias_desde(iso):
    try:
        d = datetime.datetime.fromisoformat(iso)
    except (TypeError, ValueError):
        return None
    if d.tzinfo is None:
        d = d.astimezone()
    return (datetime.datetime.now().astimezone() - d).total_seconds() / 86400.0


def falha(texto):
    sys.stderr.write(texto.rstrip() + "\n")
    return 2


def n(v, casas=1):
    import recomendar as R
    return R.n(v, casas)


def texto_energia(e, com_bateria=True):
    import estimar as E
    if not e:
        return "energia não lida"
    fonte = "na bateria" if e.get("fonte") == "bateria" else "na tomada"
    modo = E.NOME_MODO.get(e.get("modo_agora") or "automatico", "Automático")
    extra = ""
    if com_bateria and e.get("tem_bateria") and e.get("bateria_pct") is not None:
        extra = " · bateria em %d%%" % e["bateria_pct"]
    return "%s, em %s%s" % (fonte, modo, extra)


def plural(quantos, um, varios):
    return "%d %s" % (quantos, um if quantos == 1 else varios)


# ---------------------------------------------------------------------------
# Medições guardadas
# ---------------------------------------------------------------------------
def lista_medicoes(limite=60):
    """[(caminho, medição)] da mais nova para a mais antiga."""
    arquivos = sorted(glob.glob(os.path.join(PASTA_MEDICOES, "*.json")), key=os.path.getmtime, reverse=True)[:limite]
    itens = []
    for c in arquivos:
        m = ler_json(c)
        if isinstance(m, dict) and m.get("sistema"):
            itens.append((c, m))
    itens.sort(key=lambda x: x[1].get("quando") or "", reverse=True)
    return itens


def tem_medidas(m):
    return bool((m.get("cpu") or {}).get("escala"))


def em_pouca_energia(m):
    return (m.get("energia") or {}).get("modo_agora") == "pouca_energia"


def medicao_disputada(m):
    """Outro programa ocupava a CPU durante a medição (no começo, no fim ou na carga longa)."""
    c = m.get("concorrencia")
    if isinstance(c, dict):
        return bool(c.get("no_inicio") or c.get("no_fim") or c.get("na_carga_longa"))
    return ((m.get("ocupacao") or {}).get("cpu_pct") or 0) >= 25   # medições feitas antes da segunda leitura


def ultima_medicao():
    for c, m in lista_medicoes():
        if tem_medidas(m):
            return c, m
    return None, None


def outra_medicao(medicao, proprio=None):
    """A medição mais recente deste mesmo Mac no outro modo de energia (com ou sem
    Pouca Energia). Serve para mostrar o outro modo com números medidos aqui."""
    import recomendar as R
    for c, m in lista_medicoes():
        if (proprio and os.path.abspath(c) == os.path.abspath(proprio)) or not tem_medidas(m):
            continue
        idade = dias_desde(m.get("quando"))
        if idade is None or idade > DIAS_DA_OUTRA_MEDICAO:
            continue
        if R.mesma_maquina(medicao, m) and em_pouca_energia(m) != em_pouca_energia(medicao):
            return m
    return None


def salvar_medicao(medicao):
    os.makedirs(PASTA_MEDICOES, mode=0o700, exist_ok=True)
    nome = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    rotulo = re.sub(r"[^A-Za-z0-9_-]+", "-", medicao.get("rotulo") or "").strip("-")[:40]
    if rotulo:
        nome += "_" + rotulo
    caminho = os.path.join(PASTA_MEDICOES, nome + ".json")
    gravar_json(caminho, medicao)
    return caminho


def achar_medicao(referencia):
    """Aceita um caminho de arquivo ou um rótulo dado na hora de medir."""
    caminho = os.path.expanduser(referencia)
    if os.path.isfile(caminho):
        m = ler_json(caminho)
        return (caminho, m) if isinstance(m, dict) and m.get("sistema") else (None, None)
    for c, m in lista_medicoes():
        if (m.get("rotulo") or "") == referencia and tem_medidas(m):
            return c, m
    return None, None


# ---------------------------------------------------------------------------
# Recomendação e painel
# ---------------------------------------------------------------------------
def estado_externo():
    """O que não está na medição: variáveis já postas no Claude Code e no launchctl."""
    import aplicar as A
    import estimar as E
    import recomendar as R
    estado = {"claude_env": A.env_do_claude(), "launchctl_env": {}}
    try:
        referencias = E.carregar_json(os.path.join(R.PASTA_DADOS, "referencias.json"))
        chaves = list((referencias.get("ollama") or {}).get("variaveis") or {}) + ["OLLAMA_CONTEXT_LENGTH"]
        estado["launchctl_env"] = {k: A.launchctl_ler(k) for k in chaves}
    except (OSError, ValueError):
        pass
    return estado


def atualizar_modos_configurados(medicao):
    """Relê só o modo de energia escolhido para a tomada e para a bateria, que a
    pessoa pode ter trocado depois da medição. O modo em que o Mac foi medido
    não muda: é ele que diz a que regime os números medidos pertencem."""
    if sys.platform != "darwin":
        return
    try:
        import medir as M
        fresco = M.medir_energia()
    except Exception:  # a leitura é um extra; sem ela fica o que foi medido
        return
    e = medicao.setdefault("energia", {})
    for k in ("modo_tomada", "modo_bateria"):
        if fresco.get(k):
            e[k] = fresco[k]


def paineis(rec, area=None, nivel=None, comparacao=None):
    import painel as P
    perfil = ler_json(ARQ_PERFIL)
    if comparacao is None:
        guardada = ler_json(ARQ_COMPARACAO)
        if guardada and (guardada.get("depois") or {}).get("arquivo") == (rec.get("medicao") or {}).get("arquivo"):
            comparacao = guardada
    P.gravar(P.montar(rec, area, nivel, perfil, comparacao, embutido=False), ARQ_PAINEL)
    P.gravar(P.montar(rec, area, nivel, perfil, comparacao, embutido=True, secoes=SECOES_EMBUTIDO,
                      completo=curto(ARQ_PAINEL)), ARQ_PAINEL_EMBUTIDO)


def montar_tudo(caminho_medicao, medicao, area=None, nivel=None, comparacao=None):
    import recomendar as R
    rec = R.recomendar(medicao, area, estado=estado_externo(), outra_medicao=outra_medicao(medicao, caminho_medicao))
    rec["medicao"]["arquivo"] = curto(caminho_medicao)
    gravar_json(ARQ_REC, rec)
    paineis(rec, area, nivel, comparacao)
    return rec


def medicao_da_recomendacao(rec):
    arquivo = os.path.expanduser((rec.get("medicao") or {}).get("arquivo") or "")
    if arquivo and os.path.isfile(arquivo):
        m = ler_json(arquivo)
        if isinstance(m, dict) and m.get("sistema"):
            return arquivo, m
    return ultima_medicao()


def area_em_uso(rec, pedida=None):
    perfil = ler_json(ARQ_PERFIL) or {}
    area = pedida or rec.get("area") or perfil.get("area")
    return area if area in (rec.get("areas") or {}) else None


# ---------------------------------------------------------------------------
# Resumo em texto
# ---------------------------------------------------------------------------
def linha_tarefa(t):
    if t.get("segundos") is None:
        return "- %s: não se aplica (%s)" % (t["rotulo"], t.get("motivo") or "sem dados")
    faixa = (" (%s)" % t["faixa"]) if t.get("faixa") and t["faixa"] != t["tempo"] else ""
    linha = "- %s: %s%s, %s" % (t["rotulo"], t["tempo"], faixa, t.get("origem") or "estimado")
    extras = [x for x in (t.get("detalhe"), t.get("nota")) if x]
    if t.get("outro_regime"):
        o = t["outro_regime"]
        extras.append("%s: %s" % (o["nome"], o["tempo"]))
    if extras:
        linha += "\n    " + "; ".join(extras)
    return linha


def linhas_ajuste(a, com_porque=True):
    linhas = ["- %s" % a["titulo"]]
    if com_porque and a.get("porque"):
        linhas.append("    Por quê: %s" % a["porque"])
    if a.get("caminho"):
        linhas.append("    Onde: %s" % a["caminho"])
    if a.get("comando"):
        linhas.append("    %s: %s" % ("Exemplo" if a["tipo"] == "manual" else "Comando", a["comando"]))
    elif a.get("variaveis"):
        linhas.append("    Variáveis: %s" % ", ".join("%s=%s" % kv for kv in sorted(a["variaveis"].items())))
    if a.get("desfazer"):
        linhas.append("    Desfazer: %s" % a["desfazer"])
    return linhas


def blocos_de_ajustes(ajustes, com_porque=True):
    """Os ajustes agrupados por quem executa: a skill, a pessoa com senha, a pessoa, instalação."""
    saida = []
    grupos = [("claude", "A skill aplica (variáveis no settings.json do Claude Code; valem nas próximas sessões):"),
              ("auto", "A skill aplica (variáveis do Ollama; valem até reiniciar o Mac):"),
              ("sudo", "Pede senha de administrador (mostre o comando e o caminho nos Ajustes; não execute sem a pessoa pedir):"),
              ("manual", "A pessoa faz, no programa que ela usa:"),
              ("instalar", "Instalação (só se a pessoa quiser):")]
    pendentes = [a for a in ajustes if not a.get("feito")]
    for tipo, titulo in grupos:
        do_tipo = [a for a in pendentes if a.get("tipo") == tipo]
        if do_tipo:
            saida.append(titulo)
            for a in do_tipo:
                saida += linhas_ajuste(a, com_porque)
    feitos = [a["titulo"] for a in ajustes if a.get("feito")]
    if feitos:
        saida.append("Já está assim: " + "; ".join(feitos) + ".")
    if not ajustes:
        saida.append("Nada para aplicar neste nível.")
    return saida


def texto_resumo(rec, area_id=None, nivel_id=None, titulo="resultado da análise"):
    m, e, med = rec["maquina"], rec["estado"], rec["medicao"]
    L = ["CALIBRAR MAC · %s" % titulo, ""]
    tela = "MacBook de %s polegadas" % n(m["tela_polegadas"], 0) if m.get("tela_polegadas") else "Mac"
    L.append("Mac: %s · %s · %s GB · macOS %s · %s%s" % (
        tela, m["chip"], m["memoria_gib"], m["macos"], m["cpu"],
        " · GPU de %s núcleos" % m["gpu_nucleos"] if m.get("gpu_nucleos") else ""))
    L.append("Medição %s de %s, em %s s" % (NOME_MODO_MEDICAO.get(med.get("modo"), med.get("modo") or ""),
                                            data_curta(med.get("quando")), n(med.get("duracao_s") or 0, 0)))
    mem = e["memoria"]
    texto = e["energia"]["texto"] or ""
    estado = "Estado na medição: %s" % (texto[:1].lower() + texto[1:])
    if e["energia"].get("tem_bateria") and e["energia"].get("bateria_pct") is not None:
        estado += " · bateria em %d%%" % e["energia"]["bateria_pct"]
    estado += " · memória livre %s de %s GiB · pressão de memória %s" % (n(mem["disponivel_gib"]), n(mem["total_gib"], 0), mem["pressao"])
    if e.get("disco") and e["disco"].get("livre_gb") is not None:
        estado += " · disco livre %s de %s GB" % (n(e["disco"]["livre_gb"], 0), n(e["disco"]["total_gb"], 0))
    L.append(estado)
    idade = dias_desde(med.get("quando"))
    if idade is not None and idade > 7:
        L.append("Atenção: esta medição tem %d dias. Energia e memória livre são as daquele momento." % round(idade))
    if rec.get("avisos"):
        L.append("Avisos:")
        L += ["- " + a for a in rec["avisos"]]

    L += ["", "Componentes medidos (comparados com %s):" % (
        "a calibração feita num Mac do mesmo modelo" if m.get("igual_a_referencia") else "a máquina de referência, " + m["referencia"])]
    for c in rec["componentes"]:
        relativo = " (%s%%)" % n(c["relativo"] * 100, 0) if c.get("relativo") is not None else ""
        L.append("- %s · %s: %s %s%s" % (c["grupo"], c["nome"], c["texto"], c["unidade"], relativo))

    area_id = area_id if area_id in rec["areas"] else None
    if not area_id:
        L += ["", "Falta escolher a área de trabalho. Nível recomendado em cada uma:"]
        for i in rec["ordem_das_areas"]:
            a = rec["areas"][i]
            L.append("- %s (%s): %s" % (a["nome"], i, a["niveis"][a["nivel_recomendado"]]["nome"]))
        L += ["", "Para ver os tempos de uma área: calibrar.py recomendar --area ID"]
    else:
        a = rec["areas"][area_id]
        rec_id = a["nivel_recomendado"]
        nivel_id = nivel_id if nivel_id in a["niveis"] else rec_id
        nv = a["niveis"][nivel_id]
        L += ["", "Área: %s (%s)" % (a["nome"], area_id), "Nível recomendado: %s" % a["niveis"][rec_id]["nome"]]
        L += ["- " + x for x in a["motivos"]]
        L += ["", "Os quatro níveis:"]
        for i in NIVEIS:
            marca = " (recomendado)" if i == rec_id else ""
            L.append("- %s%s: %s. %s" % (a["niveis"][i]["nome"], marca, a["niveis"][i]["resumo"].rstrip("."),
                                         "; ".join(a["niveis"][i]["linhas"])))
        L += ["", "Tempos estimados no nível %s:" % nv["nome"]]
        L += [linha_tarefa(t) for t in nv["tarefas"]]
        mudam = a.get("tarefas_que_mudam_com_o_nivel") or []
        if not mudam:
            L.append("Nesta área, do jeito que o Mac está agora, o nível não muda estes tempos.")
        elif len(mudam) < len(nv["tarefas"]):
            fixos = [t["rotulo"] for t in nv["tarefas"] if t["rotulo"] not in mudam]
            L.append("%d de %d tempos %s com o nível. Não mudam (dependem do chip de vídeo, do disco ou da rede): %s." %
                     (len(mudam), len(nv["tarefas"]), "muda" if len(mudam) == 1 else "mudam", "; ".join(fixos)))
        if nivel_id != rec_id:
            L += ["", "No nível recomendado (%s) os mesmos tempos seriam:" % a["niveis"][rec_id]["nome"]]
            L += ["- %s: %s" % (t["rotulo"], t["tempo"] if t.get("segundos") is not None else "não se aplica")
                  for t in a["niveis"][rec_id]["tarefas"]]
        L += ["", "Para aplicar o nível %s:" % nv["nome"]]
        L += blocos_de_ajustes(nv["ajustes"])

    if rec.get("achados"):
        L += ["", "O que as medições mostraram:"]
        L += ["- %s. %s (%s)" % (x["titulo"], x["texto"], x.get("origem") or "") for x in rec["achados"]]
    conf = rec.get("conferencia_local") or {}
    if conf.get("modelos"):
        partes = []
        if (conf.get("geracao") or {}).get("razao") is not None:
            partes.append("geração em %s%% do previsto" % n(conf["geracao"]["razao"] * 100, 0))
        if (conf.get("leitura_prompt") or {}).get("razao") is not None:
            partes.append("leitura do prompt em %s%%" % n(conf["leitura_prompt"]["razao"] * 100, 0))
        L += ["", "Conferência das previsões de IA local com os modelos instalados (%s): %s." %
              (", ".join(conf["modelos"]), " e ".join(partes) or "sem modelos comparáveis")]
    if rec.get("outra_medicao"):
        L.append("Os tempos no outro modo de energia vêm de uma medição deste mesmo Mac feita em %s." %
                 data_curta(rec["outra_medicao"]["quando"]))

    L += ["", "Painel completo (abrir no navegador): %s" % ARQ_PAINEL,
          "Painel para mostrar dentro da conversa: %s" % ARQ_PAINEL_EMBUTIDO]
    if area_id:
        L.append("Para aplicar: calibrar.py aplicar %s %s" % (nivel_id, area_id))
    return "\n".join(L)


# ---------------------------------------------------------------------------
# Comandos
# ---------------------------------------------------------------------------
def carregar_areas():
    import estimar as E
    import recomendar as R
    return E.carregar_json(os.path.join(R.PASTA_DADOS, "areas.json"))["areas"]


def decidir_ia(a):
    if a.ia == "sim":
        return True
    if a.ia == "nao" or a.modo == "rapido":
        return False
    try:
        import ia_local
        d = ia_local.detectar(a.python_ia, a.pasta_modelos)
        return bool(d["mlx_lm"]["modelos"] or d["ollama"]["modelos"] or d["mlx_whisper"]["modelos"])
    except Exception:  # detectar é um extra; sem ele a análise segue só com a estimativa
        return False


def cmd_estado(a):
    L = ["CALIBRAR MAC · estado", "", "Pasta de trabalho: %s" % curto(CASA)]
    perfil = ler_json(ARQ_PERFIL)
    if perfil:
        L.append("Perfil: área %s (%s), nível %s, escolhido em %s%s" % (
            perfil.get("area_nome"), perfil.get("area"), perfil.get("nivel_nome"), data_curta(perfil.get("escolhido_em")),
            " (ajustes desfeitos em %s)" % data_curta(perfil["desfeito_em"]) if perfil.get("desfeito_em") else ""))
    else:
        L.append("Perfil: ainda não existe. É o primeiro acesso deste Mac.")
    caminho, med = ultima_medicao()
    if med:
        idade = dias_desde(med.get("quando"))
        L.append("Última medição: %s de %s (%s)%s · %s" % (
            NOME_MODO_MEDICAO.get(med.get("modo"), med.get("modo")), data_curta(med.get("quando")),
            texto_energia(med.get("energia")), ", há %d dias" % round(idade) if idade and idade >= 1 else "", curto(caminho)))
    else:
        L.append("Última medição: nenhuma.")
    if sys.platform == "darwin":
        try:
            import medir as M
            L.append("Agora: %s." % texto_energia(M.medir_energia()))
        except Exception:
            pass
        try:
            import aplicar as A
            instalado = A.gancho_instalado()
        except Exception:
            instalado = False
        L.append("Aviso de primeiro acesso: %s." % ("dispensado" if os.path.exists(ARQ_DISPENSADO) else
                                                    "instalado" if instalado else "não instalado"))
        tem_ia = False
        try:
            import ia_local
            d = ia_local.detectar()
            partes = []
            if d["mlx_lm"]["modelos"]:
                partes.append("mlx-lm com %d modelo(s)" % len(d["mlx_lm"]["modelos"]))
            if d["ollama"]["modelos"]:
                partes.append("Ollama com %d modelo(s)" % len(d["ollama"]["modelos"]))
            if d["mlx_whisper"]["modelos"]:
                partes.append("mlx-whisper com %d modelo(s)" % len(d["mlx_whisper"]["modelos"]))
            tem_ia = bool(partes)
            L.append("IA local instalada: %s." % (", ".join(partes) if partes else "nenhum programa com modelo foi encontrado"))
        except Exception:
            pass
        try:
            import estimar as E
            import medir as M
            L.append("Tempo previsto da análise: rápida %s · padrão %s · completa %s%s." % (
                E.duracao_humana(M.previsao_segundos("rapido")), E.duracao_humana(M.previsao_segundos("padrao", ia=tem_ia)),
                E.duracao_humana(M.previsao_segundos("completo", ia=tem_ia)),
                " (as duas últimas incluem medir os modelos de IA instalados)" if tem_ia else ""))
        except Exception:
            pass
    else:
        L.append("Este computador não usa macOS: a skill só mede Macs.")
    L += ["", "Áreas de trabalho:"]
    for area in carregar_areas():
        L.append("- %s — %s: %s" % (area["id"], area["nome"], area["descricao"]))
    print("\n".join(L))
    return 0


def cmd_analisar(a):
    if sys.platform != "darwin":
        return falha("Esta skill só mede computadores com macOS.")
    areas = carregar_areas()
    ids = [x["id"] for x in areas]
    if a.area and a.area not in ids:
        return falha("Área desconhecida: %s. Áreas: %s" % (a.area, ", ".join(ids)))
    import medir as M
    ia = decidir_ia(a)
    # A rede só entra sozinha quando a área tem tarefa que depende dela (envio ou download).
    rede = a.rede
    if not rede and not a.sem_rede and a.area:
        tarefas = next(x for x in areas if x["id"] == a.area)["tarefas"]
        rede = any(t["tipo"] in ("envio", "download_modelo") for t in tarefas)
    medicao = M.medir(a.modo, rede=rede, rotulo=a.rotulo, progresso=not a.quieto, ia=ia,
                      opcoes_ia={"python": a.python_ia, "pasta_modelos": a.pasta_modelos})
    caminho = salvar_medicao(medicao)
    rec = montar_tudo(caminho, medicao, a.area)
    print(texto_resumo(rec, a.area))
    return 0


def cmd_recomendar(a):
    if a.medicao:
        caminho, medicao = achar_medicao(a.medicao)
        if not medicao:
            return falha("Não encontrei a medição '%s'." % a.medicao)
    else:
        caminho, medicao = ultima_medicao()
        if not medicao:
            return falha("Ainda não há medição neste Mac. Rode primeiro: calibrar.py analisar")
    anterior = ler_json(ARQ_REC) or {}
    perfil = ler_json(ARQ_PERFIL) or {}
    area = a.area or anterior.get("area") or perfil.get("area")
    atualizar_modos_configurados(medicao)
    try:
        rec = montar_tudo(caminho, medicao, area, a.nivel)
    except ValueError as e:
        return falha(str(e))
    print(texto_resumo(rec, area, a.nivel, titulo="recomendação"))
    return 0


def cmd_resumo(a):
    rec = ler_json(ARQ_REC)
    if not rec:
        return falha("Ainda não há recomendação neste Mac. Rode primeiro: calibrar.py analisar")
    print(texto_resumo(rec, area_em_uso(rec, a.area), a.nivel, titulo="recomendação"))
    return 0


def cmd_painel(a):
    rec = ler_json(ARQ_REC)
    if not rec:
        return falha("Ainda não há recomendação neste Mac. Rode primeiro: calibrar.py analisar")
    try:
        paineis(rec, area_em_uso(rec, a.area), a.nivel)
    except ValueError as e:
        return falha(str(e))
    print("Painel completo (abrir no navegador): %s\nPainel para mostrar dentro da conversa: %s" % (ARQ_PAINEL, ARQ_PAINEL_EMBUTIDO))
    return 0


def montar_perfil(rec, area, nivel, resultado):
    a = rec["areas"][area]
    nv = a["niveis"][nivel]
    c = nv["config"]
    m = c.get("modelo")
    modelo = None
    if m:
        modelo = {"id": m["id"], "nome": m["nome"], "formato": m.get("formato"), "como_obter": m.get("como_obter"),
                  "memoria_gib": m["memoria_gib"], "tokens_por_segundo": m["tok_s"]["valor"],
                  "tokens_por_segundo_faixa": [m["tok_s"]["min"], m["tok_s"]["max"]], "origem": m["tok_s"]["origem"],
                  "instalado": m.get("instalado"), "cabia_na_medicao": m.get("cabe_agora")}
    return {
        "esquema": 1,
        "nota": "Perfil da skill calibrar-mac. Outras skills podem ler este arquivo para decidir quantos trabalhos "
                "rodar juntos, quantos agentes abrir e que modelo local usar. Os números valem para o Mac e o estado medidos.",
        "area": area, "area_nome": a["nome"], "nivel": nivel, "nivel_nome": nv["nome"],
        "nivel_recomendado": a["nivel_recomendado"], "escolhido_em": agora(),
        "medicao": rec["medicao"],
        "maquina": {k: rec["maquina"].get(k) for k in ("modelo", "chip", "memoria_gib", "macos", "cpu", "gpu_nucleos")},
        "config": {"trabalhos_paralelos": c["trabalhos_paralelos"], "ganho_paralelo": c["ganho_paralelo"],
                   "agentes_claude": c["agentes_claude"], "contexto_tokens": c["contexto_tokens"], "kv_bits": c["kv_bits"],
                   "memoria_ia_gib": c["memoria_ia_gib"], "energia": c["energia"], "modelo_local": modelo},
        "aplicado_pela_skill": [x["id"] for x in resultado["aplicados"] + resultado["ja_estava"]],
        "pendentes": [{"id": x["id"], "titulo": x["titulo"], "tipo": x["tipo"], "comando": x.get("comando"),
                       "caminho": x.get("caminho")} for x in resultado["mostrar"]],
    }


def cmd_aplicar(a):
    import aplicar as A
    rec = ler_json(ARQ_REC)
    if not rec:
        return falha("Ainda não há recomendação neste Mac. Rode primeiro: calibrar.py analisar")
    area = area_em_uso(rec, a.area)
    if not area:
        return falha("Diga a área: calibrar.py aplicar NIVEL AREA. Áreas: %s" % ", ".join(rec["ordem_das_areas"]))
    nivel = rec["areas"][area]["nivel_recomendado"] if a.nivel == "recomendado" else a.nivel
    if nivel not in NIVEIS:
        return falha("Nível desconhecido: %s. Níveis: %s, ou 'recomendado'." % (a.nivel, ", ".join(NIVEIS)))
    bloco = rec["areas"][area]["niveis"][nivel]
    tipos = tuple(t for t in A.TIPOS_APLICAVEIS if t not in (a.sem or []))
    r = A.aplicar(bloco["ajustes"], simular=a.simular, tipos=tipos, nivel=nivel, area=area)

    L = ["CALIBRAR MAC · %s: nível %s, área %s" % ("simulação (nada foi alterado)" if a.simular else "nível aplicado",
                                                    bloco["nome"], rec["areas"][area]["nome"]), ""]
    if nivel != rec["areas"][area]["nivel_recomendado"]:
        L += ["O nível recomendado para esta área agora é %s; %s foi uma escolha da pessoa." %
              (rec["areas"][area]["niveis"][rec["areas"][area]["nivel_recomendado"]]["nome"], bloco["nome"]), ""]
    if r["aplicados"]:
        L.append("A skill aplicaria:" if a.simular else "Aplicado pela skill:")
        for x in r["aplicados"]:
            mud = "; ".join("%s = %s (antes: %s)" % (k, v["depois"], v["antes"] if v["antes"] is not None else "não definido")
                            for k, v in sorted(x["mudancas"].items()))
            onde = ("no settings.json do Claude Code (%s); vale nas próximas sessões" % r["settings"] if x["tipo"] == "claude"
                    else "com launchctl; vale até reiniciar o Mac, e o Ollama precisa ser fechado e aberto de novo")
            L.append("- %s: %s. Gravado %s." % (x["titulo"], mud, onde))
        if r.get("backup"):
            L.append("Cópia de segurança do settings.json: %s" % r["backup"])
    elif not r["erros"]:
        L.append("Não havia nada novo para a skill aplicar sozinha.")
    if r["ja_estava"]:
        L.append("Já estava assim: %s." % "; ".join(x["titulo"] for x in r["ja_estava"]))
    if r["erros"]:
        L += ["", "Não deu certo:"] + ["- " + x for x in r["erros"]]
    if r["mostrar"]:
        L += ["", "Falta fazer (a skill não executa estes):"]
        L += blocos_de_ajustes(r["mostrar"], com_porque=False)
    m = bloco["config"].get("modelo")
    if m and not m.get("cabe_agora") and rec["areas"][area].get("ia_local") != "opcional":
        L += ["", "Atenção: o modelo deste nível (%s) não cabia na memória livre na hora da medição. Faltavam %s GiB." %
              (m["nome"], n(m["falta_gib"]))]

    if not a.simular:
        gravar_json(ARQ_PERFIL, montar_perfil(rec, area, nivel, r))
        caminho, medicao = medicao_da_recomendacao(rec)
        if medicao:
            atualizar_modos_configurados(medicao)
            montar_tudo(caminho, medicao, area, nivel)
        else:
            paineis(rec, area, nivel)
        L += ["", "Perfil salvo em %s" % ARQ_PERFIL, "Painel atualizado: %s" % ARQ_PAINEL,
              "Painel para mostrar dentro da conversa: %s" % ARQ_PAINEL_EMBUTIDO]
        if r["aplicados"]:
            L.append("Para desfazer o que a skill aplicou: calibrar.py desfazer")
    print("\n".join(L))
    return 1 if r["erros"] else 0


def cmd_desfazer(a):
    import aplicar as A
    if not os.path.exists(A.ARQ_APLICADO):
        print("Não há nada para desfazer: a skill não tem ajustes aplicados neste Mac.")
        return 0
    r = A.desfazer(simular=a.simular)
    L = ["CALIBRAR MAC · %s" % ("simulação de desfazer (nada foi alterado)" if a.simular else "ajustes desfeitos"), ""]
    for x in r["desfeitos"]:
        L.append("- %s (%s): %s voltou para %s" % (x["chave"], x["onde"], x["de"], x["para"] if x["para"] is not None else "não definido"))
    for x in r["mantidos"]:
        L.append("- %s (%s): %s" % (x["chave"], x["onde"], x["motivo"]))
    if r.get("backup"):
        L.append("Cópia de segurança do settings.json: %s" % r["backup"])
    if r["erros"]:
        L += ["- " + x for x in r["erros"]]
    if not (r["desfeitos"] or r["mantidos"] or r["erros"]):
        L.append("Não havia nada para desfazer.")
    L.append("Os ajustes que pediram senha ou foram feitos em outros programas não são desfeitos aqui; "
             "o comando de desfazer de cada um está no painel.")
    if not a.simular and r["desfeitos"]:
        perfil = ler_json(ARQ_PERFIL)
        if perfil:
            perfil["desfeito_em"] = agora()
            perfil["aplicado_pela_skill"] = []
            gravar_json(ARQ_PERFIL, perfil)
        rec = ler_json(ARQ_REC)
        if rec:
            caminho, medicao = medicao_da_recomendacao(rec)
            if medicao:
                montar_tudo(caminho, medicao, area_em_uso(rec))
    print("\n".join(L))
    return 1 if r["erros"] else 0


def cmd_perfil(a):
    perfil = ler_json(ARQ_PERFIL)
    if not perfil:
        return falha("Ainda não há perfil neste Mac (%s)." % curto(ARQ_PERFIL))
    print(json.dumps(perfil, ensure_ascii=False, indent=2))
    return 0


# ---------------------------------------------------------------------------
# Comparação de duas medições
# ---------------------------------------------------------------------------
def valor_do_teste(med, ident):
    """(melhor repetição, unidade) de um teste da medição, ou (None, None)."""
    import estimar as E

    def resumo(r):
        if isinstance(r, dict) and r.get("valor") is not None:
            return (r["melhor"] if r.get("melhor") is not None else r["valor"]), r.get("unidade")
        return None, None

    cpu, sis = med.get("cpu") or {}, med.get("sistema") or {}
    if ident.startswith("cpu_int_") or ident.startswith("cpu_fp_"):
        campo = "inteiro" if ident.startswith("cpu_int_") else "fp"
        papel = ident.rsplit("_", 1)[1]
        c = sis.get("cpu") or {}
        nucleos = c.get("nucleos") or 1
        papeis = E.papeis_cpu(nucleos, c.get("nucleos_rapidos") or nucleos)
        for p in cpu.get("escala") or []:
            if papeis.get(p.get("threads")) == papel:
                return resumo(p.get(campo))
        return None, None
    if ident == "compactacao_um":
        return resumo((cpu.get("compactacao") or {}).get("um_thread"))
    if ident.startswith("gpu_calculo_"):
        return resumo((med.get("gpu") or {}).get(ident[4:]))
    if ident == "gpu_leitura":
        return resumo((med.get("gpu") or {}).get("leitura"))
    if ident.startswith("disco_"):
        return resumo((med.get("disco") or {}).get(ident[6:]))
    if ident.startswith("banda_"):
        return resumo(((med.get("banda") or {}).get("todos") or {}).get(ident[6:]))
    if ident.startswith("video_"):
        for t in (med.get("video") or {}).get("testes") or []:
            if t.get("nome") == ident[6:]:
                return resumo(t.get("velocidade"))
    return None, None


def comparar(antes, depois, calibracao):
    """antes e depois são listas de medições (uma ou mais de cada lado)."""
    regra = calibracao["comparacao"]
    piso = regra["piso_pct"]
    testes = []
    for t in regra["testes"]:
        va = [v for v, _ in (valor_do_teste(m, t["id"]) for m in antes) if v]
        vd = [v for v, _ in (valor_do_teste(m, t["id"]) for m in depois) if v]
        if not va or not vd:
            continue
        unidade = next((u for _, u in (valor_do_teste(m, t["id"]) for m in depois) if u), "")
        a, d = statistics.median(va), statistics.median(vd)
        limiar = max(piso, t["limiar_pct"] / math.sqrt(min(len(va), len(vd))))
        dif = (d / a - 1.0) * 100.0
        testes.append({"id": t["id"], "nome": t["nome"], "grupo": t["grupo"], "antes": round(a, 2), "depois": round(d, 2),
                       "unidade": UNIDADE.get(unidade, unidade), "diferenca_pct": round(dif, 1), "limiar_pct": round(limiar, 1),
                       "veredito": "melhorou" if dif > limiar else ("piorou" if dif < -limiar else "igual")})
    return testes


def descricao_lado(caminhos, medicoes):
    m = medicoes[-1]
    return {"arquivo": curto(caminhos[-1]), "quando": m.get("quando"), "modo": m.get("modo"), "rotulo": m.get("rotulo"),
            "energia": texto_energia(m.get("energia")), "medicoes": len(medicoes)}


def cmd_comparar(a):
    import estimar as E
    import recomendar as R
    calibracao = E.carregar_json(os.path.join(R.PASTA_DADOS, "calibracao.json"))
    if a.antes and a.depois:
        lados = []
        for refs in (a.antes, a.depois):
            achadas = [achar_medicao(r) for r in refs]
            if any(m is None for _, m in achadas):
                return falha("Não encontrei a medição '%s'." % refs[[m is None for _, m in achadas].index(True)])
            lados.append(achadas)
    elif a.antes or a.depois:
        return falha("Diga os dois lados (--antes e --depois) ou nenhum, para comparar as duas medições mais recentes.")
    else:
        completas = [(c, m) for c, m in lista_medicoes() if tem_medidas(m)]
        if len(completas) < 2:
            return falha("É preciso ter duas medições para comparar. Há %d." % len(completas))
        lados = [[completas[1]], [completas[0]]]
    cam_a, med_a = [c for c, _ in lados[0]], [m for _, m in lados[0]]
    cam_d, med_d = [c for c, _ in lados[1]], [m for _, m in lados[1]]
    testes = comparar(med_a, med_d, calibracao)
    if not testes:
        return falha("As duas medições não têm testes em comum.")
    melhor = [t for t in testes if t["veredito"] == "melhorou"]
    pior = [t for t in testes if t["veredito"] == "piorou"]
    avisos = []
    if not all(R.mesma_maquina(med_a[0], m) for m in med_a + med_d):
        avisos.append("As medições são de computadores diferentes: a comparação vale como comparação de máquinas.")
    modos_a = {(m.get("energia") or {}).get("modo_agora") for m in med_a}
    modos_d = {(m.get("energia") or {}).get("modo_agora") for m in med_d}
    if modos_a != modos_d:
        avisos.append("O modo de energia era diferente nas duas medições (antes: %s; depois: %s). Parte da diferença vem daí." %
                      (texto_energia(med_a[-1].get("energia"), False), texto_energia(med_d[-1].get("energia"), False)))
    if len({m.get("esquema") for m in med_a + med_d}) > 1:
        avisos.append("As medições foram feitas por versões diferentes da skill; alguns testes mudaram de uma para a outra.")
    for nome, lado in (("antes", med_a), ("depois", med_d)):
        if any(medicao_disputada(m) for m in lado):
            avisos.append("Na medição de %s, outros programas usavam bastante a CPU; os números dela são um piso." % nome)
    partes = []
    if melhor:
        partes.append(plural(len(melhor), "melhorou", "melhoraram"))
    if pior:
        partes.append(plural(len(pior), "piorou", "pioraram"))
    mudaram = len(melhor) + len(pior)
    resumo = "%d de %d testes %s além da variação normal: %s." % (
        mudaram, len(testes), "mudou" if mudaram == 1 else "mudaram", " e ".join(partes))
    if not mudaram:
        resumo = "Nenhum dos %d testes mudou além da variação normal entre duas medições." % len(testes)
    if min(len(med_a), len(med_d)) == 1:
        resumo += (" Com uma medição de cada lado, os testes de memória e de todos os núcleos só acusam diferenças grandes; "
                   "com %d de cada lado o limiar deles cai para perto de %d%%." %
                   (calibracao["comparacao"]["execucoes_para_o_grupo_secundario"], calibracao["comparacao"]["piso_pct"]))
    dados = {"esquema": 1, "gerado_em": agora(), "antes": descricao_lado(cam_a, med_a), "depois": descricao_lado(cam_d, med_d),
             "resumo": " ".join([resumo] + avisos), "avisos": avisos, "testes": testes}
    # A queda em carga longa é recalculada das séries guardadas, com a mesma regra dos dois lados.
    q_a, q_d = E.quedas_carga_longa(med_a[-1]), E.quedas_carga_longa(med_d[-1])
    if q_a["cpu"] is not None and q_d["cpu"] is not None:
        dados["carga_longa"] = {"segundos": (med_d[-1].get("sustentado") or {}).get("segundos"),
                                "queda_cpu": [q_a["cpu"], q_d["cpu"]],
                                "queda_gpu": [q_a["gpu"], q_d["gpu"]]}
    gravar_json(ARQ_COMPARACAO, dados)

    L = ["CALIBRAR MAC · antes e depois", "",
         "Antes:  %s, %s (%s)%s" % (NOME_MODO_MEDICAO.get(dados["antes"]["modo"], dados["antes"]["modo"]),
                                    data_curta(dados["antes"]["quando"]), dados["antes"]["energia"],
                                    " · %d medições" % len(med_a) if len(med_a) > 1 else ""),
         "Depois: %s, %s (%s)%s" % (NOME_MODO_MEDICAO.get(dados["depois"]["modo"], dados["depois"]["modo"]),
                                    data_curta(dados["depois"]["quando"]), dados["depois"]["energia"],
                                    " · %d medições" % len(med_d) if len(med_d) > 1 else ""),
         "", resumo]
    L += ["Atenção: " + x for x in avisos]
    L.append("")
    for t in testes:
        leitura = {"melhorou": "MELHOROU", "piorou": "PIOROU", "igual": "dentro da variação normal"}[t["veredito"]]
        L.append("- %s: %s → %s %s (%s%s%%; limiar %s%%) · %s" % (
            t["nome"], n(t["antes"]), n(t["depois"]), t["unidade"], "+" if t["diferenca_pct"] > 0 else "",
            n(t["diferenca_pct"]), n(t["limiar_pct"], 0), leitura))
    if dados.get("carga_longa"):
        c = dados["carga_longa"]
        L += ["", "Queda de velocidade depois de %d segundos de carga total, contra o teste curto (uma medição de cada "
              "lado, sem limiar): CPU de %s%% para %s%%; GPU de %s%% para %s%%." % (
                  c["segundos"] or 90, n((c["queda_cpu"][0] or 0) * 100, 0), n((c["queda_cpu"][1] or 0) * 100, 0),
                  n((c["queda_gpu"][0] or 0) * 100, 0), n((c["queda_gpu"][1] or 0) * 100, 0))]
    rec = ler_json(ARQ_REC)
    if rec and (rec.get("medicao") or {}).get("arquivo") == dados["depois"]["arquivo"]:
        paineis(rec, area_em_uso(rec), None, dados)
        L += ["", "A comparação entrou no painel: %s" % ARQ_PAINEL, "Painel para mostrar dentro da conversa: %s" % ARQ_PAINEL_EMBUTIDO]
    else:
        L += ["", "Comparação gravada em %s. Ela entra no painel quando a recomendação for da medição de depois "
              "(calibrar.py recomendar)." % curto(ARQ_COMPARACAO)]
    print("\n".join(L))
    return 0


# ---------------------------------------------------------------------------
# Primeiro acesso
# ---------------------------------------------------------------------------
def cmd_gancho(a):
    """Chamado pelo hook de início de sessão. O que sai no stdout entra no contexto
    do Claude. Nunca falha e nunca demora: sem perfil, avisa; com perfil, cala."""
    try:
        if sys.platform != "darwin" or os.path.exists(ARQ_PERFIL) or os.path.exists(ARQ_DISPENSADO):
            return 0
        vezes = int((ler_json(ARQ_AVISOS) or {}).get("avisos") or 0)
        if vezes >= MAX_AVISOS:
            return 0
        gravar_json(ARQ_AVISOS, {"avisos": vezes + 1, "ultimo": agora()})
        import aplicar as A
        print("[calibrar-mac] Primeiro acesso: este Mac ainda não tem um perfil de desempenho. Quando couber na conversa, "
              "ofereça em uma frase rodar /calibrar-mac: uma análise de 2 a 3 minutos que mede o computador e recomenda um "
              "nível de ajustes para a área de trabalho da pessoa, como a tela de gráficos de um jogo. Não rode sem ela pedir. "
              "Se ela disser que não quer, rode: \"%s\" \"%s\" dispensar" % (A.python_estavel(), os.path.abspath(__file__)))
    except Exception:  # um hook de início de sessão não pode atrapalhar a sessão
        pass
    return 0


def cmd_instalar_gancho(a):
    import aplicar as A
    mudou, texto = A.instalar_gancho(simular=a.simular)
    print(("Simulação: " if a.simular else "") + texto)
    if mudou and not a.simular and os.path.exists(ARQ_DISPENSADO):
        os.remove(ARQ_DISPENSADO)
    return 0


def cmd_remover_gancho(a):
    import aplicar as A
    _, texto = A.remover_gancho(simular=a.simular)
    print(("Simulação: " if a.simular else "") + texto)
    return 0


def cmd_dispensar(a):
    os.makedirs(CASA, mode=0o700, exist_ok=True)
    with open(ARQ_DISPENSADO, "w", encoding="utf-8") as f:
        f.write(agora() + "\n")
    print("Combinado: o aviso de primeiro acesso não aparece mais neste Mac. A skill continua disponível em /calibrar-mac.")
    return 0


# ---------------------------------------------------------------------------
def principal(argv=None):
    ap = argparse.ArgumentParser(prog="calibrar.py", description="Porta de entrada da skill calibrar-mac.")
    sub = ap.add_subparsers(dest="comando")

    sub.add_parser("estado", help="perfil, última medição e áreas").set_defaults(f=cmd_estado)

    p = sub.add_parser("analisar", help="mede, recomenda e monta o painel")
    p.add_argument("--area", help="id da área de trabalho")
    p.add_argument("--modo", choices=["rapido", "padrao", "completo"], default="padrao")
    p.add_argument("--rede", action="store_true", help="mede a rede mesmo que a área não precise (usa a internet por cerca de 15 s)")
    p.add_argument("--sem-rede", action="store_true", help="não mede a rede, mesmo que a área tenha tarefa de envio ou download")
    p.add_argument("--ia", choices=["auto", "sim", "nao"], default="auto",
                   help="mede os modelos de IA já instalados (auto: sim se houver algum, menos na análise rápida)")
    p.add_argument("--python-ia", help="Python que tem o mlx-lm instalado")
    p.add_argument("--pasta-modelos", help="pasta extra com modelos MLX")
    p.add_argument("--rotulo", help="nome curto gravado com a medição (ex.: antes, depois)")
    p.add_argument("--quieto", action="store_true", help="não mostra o progresso")
    p.set_defaults(f=cmd_analisar)

    p = sub.add_parser("recomendar", help="refaz a recomendação com a última medição")
    p.add_argument("--area")
    p.add_argument("--nivel", choices=NIVEIS)
    p.add_argument("--medicao", help="arquivo ou rótulo de uma medição guardada")
    p.set_defaults(f=cmd_recomendar)

    p = sub.add_parser("resumo", help="mostra o resumo em texto")
    p.add_argument("--area")
    p.add_argument("--nivel", choices=NIVEIS)
    p.set_defaults(f=cmd_resumo)

    p = sub.add_parser("painel", help="refaz o painel")
    p.add_argument("--area")
    p.add_argument("--nivel", choices=NIVEIS)
    p.set_defaults(f=cmd_painel)

    p = sub.add_parser("aplicar", help="aplica um nível e grava o perfil")
    p.add_argument("nivel", help="leve, equilibrado, desempenho, maximo ou recomendado")
    p.add_argument("area", nargs="?", help="id da área (padrão: a da última recomendação)")
    p.add_argument("--simular", action="store_true", help="mostra o que faria, sem alterar nada")
    p.add_argument("--sem", action="append", choices=["claude", "auto"],
                   help="não aplica este tipo de ajuste (claude: settings.json do Claude Code; auto: variáveis do Ollama)")
    p.set_defaults(f=cmd_aplicar)

    p = sub.add_parser("desfazer", help="devolve o que o último 'aplicar' mudou")
    p.add_argument("--simular", action="store_true")
    p.set_defaults(f=cmd_desfazer)

    sub.add_parser("perfil", help="mostra o perfil salvo").set_defaults(f=cmd_perfil)

    p = sub.add_parser("comparar", help="compara duas medições")
    p.add_argument("--antes", nargs="+", help="arquivo(s) ou rótulo(s) da medição de antes")
    p.add_argument("--depois", nargs="+", help="arquivo(s) ou rótulo(s) da medição de depois")
    p.set_defaults(f=cmd_comparar)

    sub.add_parser("gancho", help="aviso de primeiro acesso").set_defaults(f=cmd_gancho)
    p = sub.add_parser("instalar-gancho", help="liga o aviso de primeiro acesso no Claude Code")
    p.add_argument("--simular", action="store_true")
    p.set_defaults(f=cmd_instalar_gancho)
    p = sub.add_parser("remover-gancho", help="desliga o aviso de primeiro acesso")
    p.add_argument("--simular", action="store_true")
    p.set_defaults(f=cmd_remover_gancho)
    sub.add_parser("dispensar", help="não avisar mais no primeiro acesso").set_defaults(f=cmd_dispensar)

    a = ap.parse_args(argv)
    if not getattr(a, "f", None):
        ap.print_help()
        return 2
    return a.f(a)


if __name__ == "__main__":
    sys.exit(principal())
