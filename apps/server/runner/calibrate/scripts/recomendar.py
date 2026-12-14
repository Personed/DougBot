#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""recomendar.py — a partir de uma medição, monta os quatro níveis de cada área.

Funciona como a tela de gráficos de um jogo: Leve, Equilibrado, Desempenho e
Máximo. Para cada nível diz o que muda (energia, trabalhos em paralelo, agentes
do Claude, modelo local, contexto), quanto tempo as tarefas da área levam e o
que precisa ser aplicado. Um dos níveis sai marcado como recomendado, com o
motivo.

Não altera nada no computador: só lê a medição e os arquivos de dados/.
Só biblioteca padrão; funciona a partir do Python 3.9.
"""

import argparse
import datetime
import json
import os
import sys

PASTA_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
PASTA_DADOS = os.path.join(os.path.dirname(PASTA_SCRIPTS), "dados")
sys.path.insert(0, PASTA_SCRIPTS)

import estimar as E  # noqa: E402

ESQUEMA = 1
CONTEXTO_TIPICO = 2000
GIB = E.GIB
MIB = E.MIB

RESUMO_NIVEL = {
    "leve": "Para a bateria ou para quando há muitos programas abertos. O Mac fica frio e silencioso.",
    "equilibrado": "Para o dia a dia. Sobra memória e processador para os outros programas.",
    "desempenho": "Para trabalho pesado na tomada. Usa quase tudo sem travar o resto.",
    "maximo": "Para uma tarefa pesada por vez, com os outros programas fechados. Mexe em ajustes do sistema.",
}
# Programas que a pessoa provavelmente está usando para falar com a skill: não entram na lista do que fechar.
NAO_FECHAR = ("Claude", "T3 Code", "Terminal", "iTerm", "Warp", "Ghostty", "Visual Studio Code", "Cursor",
              "Janelas e tela", "Núcleo do sistema", "Busca do Spotlight", "Finder", "Codificação de vídeo",
              "Decodificação de vídeo")
NOME_FONTE_ENERGIA = {"tomada": "na tomada", "bateria": "na bateria"}
PMSET_MODO = {"automatico": 0, "pouca_energia": 1, "alto_desempenho": 2}


def n(v, casas=1):
    return E.numero(v, casas)


def gib(b):
    return round(b / GIB, 2)


def pct(fracao):
    return "%d%%" % round(fracao * 100)


# ---------------------------------------------------------------------------
# Configuração de cada nível
# ---------------------------------------------------------------------------
def reserva_sistema_bytes(maq, referencias):
    tabela = referencias["limite_gpu"]["reserva_sistema_gib"]
    ram_gib = maq.ram_bytes / float(GIB)
    chave = str(int(round(ram_gib)))
    if chave in tabela:
        return int(tabela[chave] * GIB)
    return int(min(max(4.0, ram_gib * tabela.get("padrao_fracao", 0.2)), 12.0) * GIB)


def trabalhos_do_nivel(nivel, maq):
    r, t = maq.nucleos_rapidos, maq.nucleos
    if r >= t:  # chip sem dois tipos de núcleo
        k = {"leve": t // 4, "equilibrado": t // 2, "desempenho": (3 * t) // 4, "maximo": t}[nivel]
    elif nivel == "leve":
        k = r // 2
    elif nivel == "equilibrado":
        k = r
    elif nivel == "desempenho":
        k = int(round(maq.nucleos_equivalentes)) if maq.nucleos_equivalentes else r + (t - r) // 2
        k = max(r, min(k, t - 1))
    else:
        k = t
    return max(1, min(k, t))


def energia_do_nivel(nivel, maq):
    e = maq.energia
    alto = bool(e.get("alto_desempenho_disponivel"))
    # Na tomada os níveis de cima pedem Alto Desempenho; os de baixo deixam como a pessoa já usa.
    atual = e.get("modo_tomada") or (e.get("modo_agora") if e.get("fonte") == "tomada" else None) or "automatico"
    tomada = "alto_desempenho" if (nivel in ("desempenho", "maximo") and alto) else atual
    if not maq.tem_bateria:
        return {"tomada": tomada, "bateria": None}
    if nivel == "leve" and e.get("pouca_energia_disponivel"):
        bateria = "pouca_energia"
    elif nivel == "maximo" and alto:
        bateria = "alto_desempenho"
    else:
        bateria = "automatico"
    return {"tomada": tomada, "bateria": bateria}


def agentes_do_nivel(nivel, area, maq, calibracao):
    ag = calibracao["agentes"]
    base = calibracao["niveis"][nivel]["agentes"]
    if area["id"] == "pesquisa":
        base *= 2  # agentes de pesquisa esperam pela rede; pesam pouco no processador
    por_memoria = int((maq.disponivel_bytes - ag["reserva_gib"] * GIB) / (maq.gib_por_agente * GIB))
    return max(1, min(base, por_memoria, ag["teto_claude_code"]))


def escolher_modelo(area, orcamento, contexto, bits, maq, referencias, calibracao):
    """O melhor modelo do catálogo que cabe no orçamento de memória e passa da
    velocidade mínima da área. Devolve (modelo, memória em bytes, velocidade, abaixo_do_mínimo)."""
    cabem = []
    for m in referencias["modelos"]:
        precisa = E.memoria_modelo_bytes(m, contexto, bits, referencias, calibracao)
        if precisa > orcamento:
            continue
        g = E.geracao(m, CONTEXTO_TIPICO, bits, maq, referencias, calibracao)
        if g:
            cabem.append((m, precisa, g))
    if not cabem:
        return None
    minimo = area.get("tok_s_minimo", 15)
    rapidos = [c for c in cabem if c[2]["valor"] >= minimo]
    if rapidos:
        m, precisa, g = max(rapidos, key=lambda c: (c[0]["qualidade"], c[2]["valor"]))
        return m, precisa, g, False
    m, precisa, g = max(cabem, key=lambda c: c[2]["valor"])
    return m, precisa, g, True


def modelo_instalado(maq, m):
    if E.medicao_do_modelo(maq, m):
        return True
    apelidos = [a.lower() for a in m.get("apelidos", [])]
    achado = (maq.ia.get("detectado") or {})
    nomes = [x.get("nome", "") for x in (achado.get("ollama") or {}).get("modelos", [])]
    nomes += [x.get("nome", "") for x in (achado.get("mlx_lm") or {}).get("modelos", [])]
    return any(a in nome.lower() for nome in nomes for a in apelidos)


def ficha_modelo(m, precisa, g, abaixo, contexto, bits, maq, referencias, calibracao):
    cheio = E.geracao(m, contexto, bits, maq, referencias, calibracao)
    lp = E.leitura_prompt_s(m, CONTEXTO_TIPICO, maq, referencias, calibracao)
    folga = calibracao["memoria_modelo"]["folga_para_caber_gib"] * GIB
    falta = precisa + folga - maq.disponivel_bytes
    fontes = [referencias["fontes"][f] for f in m.get("fontes", []) if f in referencias["fontes"]]
    return {
        "id": m["id"], "nome": m["nome"], "formato": m.get("formato"), "tipo": m.get("tipo"), "uso": m.get("uso"),
        "qualidade": m.get("qualidade"), "situacao": m.get("situacao"), "observacao": m.get("observacao"),
        "fontes": fontes, "pesos_gb": m["pesos_gb"], "memoria_gib": gib(precisa),
        "tok_s": g, "tok_s_contexto_cheio": cheio,
        "primeira_palavra_s": lp["valor"] if lp else None,
        "cabe_agora": falta <= 0, "falta_gib": max(0.0, gib(falta)),
        "abaixo_do_minimo": abaixo, "instalado": modelo_instalado(maq, m), "como_obter": m.get("como_obter"),
    }


def config_do_nivel(nivel, area, maq, referencias, calibracao):
    """Devolve (config para a saída, config interna para o estimador)."""
    cn = calibracao["niveis"]
    regra = cn[nivel]
    folga_gpu = cn["folga_do_limite_gpu_gib"] * GIB
    limite_novo_mb = None
    mexe_no_limite = area["ia_local"] != "opcional" or "limite_gpu" in area["ajustes"]
    if nivel == "maximo" and mexe_no_limite:
        orcamento = maq.ram_bytes - reserva_sistema_bytes(maq, referencias)
        if orcamento > maq.limite_gpu_bytes:
            limite_novo_mb = int(orcamento // MIB)
    elif nivel == "maximo":
        # Área em que a IA local é opcional: o nível Máximo não pede para mexer no limite da GPU.
        orcamento = min(maq.ram_bytes - reserva_sistema_bytes(maq, referencias), maq.limite_gpu_bytes - folga_gpu)
    else:
        orcamento = min(regra["fracao_memoria_ia"] * maq.ram_bytes, maq.limite_gpu_bytes - folga_gpu)
    contexto, bits = regra["contexto_tokens"], regra["kv_bits"]
    escolha = escolher_modelo(area, orcamento, contexto, bits, maq, referencias, calibracao)
    ficha, modelo = None, None
    if escolha:
        modelo, precisa, g, abaixo = escolha
        ficha = ficha_modelo(modelo, precisa, g, abaixo, contexto, bits, maq, referencias, calibracao)
        if limite_novo_mb and precisa <= maq.limite_gpu_bytes - folga_gpu:
            limite_novo_mb = None  # o modelo escolhido cabe no limite atual; não é preciso mexer
    else:
        limite_novo_mb = None
    k = trabalhos_do_nivel(nivel, maq)
    config = {
        "nivel": nivel, "contexto_tokens": contexto, "kv_bits": bits,
        "trabalhos_paralelos": k, "ganho_paralelo": round(maq.ganho_paralelo(k), 1),
        "agentes_claude": agentes_do_nivel(nivel, area, maq, calibracao),
        "energia": energia_do_nivel(nivel, maq),
        "memoria_ia_gib": gib(orcamento), "limite_gpu_novo_mb": limite_novo_mb,
        "modelo": ficha,
    }
    interno = dict(config)
    interno["modelo"] = modelo
    return config, interno


# ---------------------------------------------------------------------------
# O que fechar para liberar memória
# ---------------------------------------------------------------------------
def o_que_fechar(maq, falta_gib):
    """Os maiores programas abertos, até somar a memória que falta."""
    escolhidos, soma = [], 0.0
    for app in (maq.memoria.get("maiores_apps") or []):
        if any(app["app"].startswith(p) for p in NAO_FECHAR):
            continue
        escolhidos.append(app)
        soma += app["gib"]
        if soma >= falta_gib:
            break
    return escolhidos, round(soma, 2)


# ---------------------------------------------------------------------------
# Itens para aplicar
# ---------------------------------------------------------------------------
def _item(ident, grupo, titulo, porque, tipo, **extra):
    d = {"id": ident, "grupo": grupo, "titulo": titulo, "porque": porque, "tipo": tipo,
         "comando": None, "desfazer": None, "caminho": None, "ganho": None, "origem": None, "feito": False}
    d.update(extra)
    return d


def _comando_modo(maq, fonte, modo):
    """Comando do pmset para um modo de energia. O macOS novo usa 'powermode'."""
    letra = "-c" if fonte == "tomada" else "-b"
    if (maq.energia.get("chave_modo") or "powermode") == "powermode":
        return "sudo pmset %s powermode %d" % (letra, PMSET_MODO[modo])
    if modo == "alto_desempenho":
        return "sudo pmset %s highpowermode 1" % letra
    return "sudo pmset %s lowpowermode %d" % (letra, 1 if modo == "pouca_energia" else 0)


def itens_energia(config, maq, calibracao):
    itens, e, r = [], maq.energia, maq.razao
    alvo = config["energia"]
    ajustes = "Ajustes do Sistema › Bateria" if maq.tem_bateria else "Ajustes do Sistema › Energia"
    atual_tomada = e.get("modo_tomada") or e.get("modo_agora") or "automatico"
    if alvo["tomada"] == "alto_desempenho" and config["nivel"] in ("desempenho", "maximo"):
        porque = ("Na tomada, o Alto Desempenho deixa as ventoinhas girarem mais rápido; segundo a Apple, o resfriamento extra "
                  "pode render mais desempenho em trabalhos muito pesados. O ganho não foi medido aqui, porque trocar o modo "
                  "pede senha; a medição completa, com o teste de 90 segundos, mostra a diferença antes e depois.")
        if maq.chip in ("Apple M4 Pro", "Apple M5 Pro") and 13.5 <= (maq.tela_polegadas or 0) <= 14.9:
            porque += " No MacBook Pro de 14 polegadas com este chip, a Apple recomenda o carregador de 96 W para usar o modo enquanto carrega."
        itens.append(_item("energia_tomada", "Energia",
                           "Na tomada: %s" % E.NOME_MODO[alvo["tomada"]], porque, "sudo",
                           comando=_comando_modo(maq, "tomada", alvo["tomada"]),
                           desfazer=_comando_modo(maq, "tomada", atual_tomada),
                           caminho="%s › Modo de energia na tomada" % ajustes,
                           origem="não medido", feito=(alvo["tomada"] == atual_tomada)))
    if maq.tem_bateria and alvo["bateria"]:
        atual = e.get("modo_bateria") or "automatico"
        if alvo["bateria"] == "pouca_energia":
            porque = ("Pouca Energia estica a bateria. O custo, medido na máquina de referência: processador de %s a %s "
                      "mais lento, GPU %s mais lenta e modelos locais gerando %s a menos." %
                      (pct(1 - r["cpu_paralelo"]["10"]), pct(1 - r["cpu_um"]), pct(1 - r["gpu_calculo"]),
                       pct(1 - r["llm_geracao"])))
        else:
            porque = ("Com Pouca Energia ligada, o trabalho pesado fica bem mais lento: exportar vídeo por software leva "
                      "%s vezes o tempo, a GPU rende %s a menos e os modelos locais geram %s a menos. "
                      "A leitura do disco e a exportação pelo chip de vídeo quase não mudam. O custo de desligar é a bateria durar menos." %
                      (n(1 / r["video_software"], 1), pct(1 - r["gpu_calculo"]), pct(1 - r["llm_geracao"])))
        if alvo["bateria"] != atual or atual == "pouca_energia":
            itens.append(_item("energia_bateria", "Energia",
                               "Na bateria: %s" % E.NOME_MODO[alvo["bateria"]], porque, "sudo",
                               comando=_comando_modo(maq, "bateria", alvo["bateria"]),
                               desfazer=_comando_modo(maq, "bateria", atual),
                               caminho="%s › Modo de energia na bateria" % ajustes,
                               origem="medido na máquina de referência", feito=(alvo["bateria"] == atual)))
    return itens


def itens_video(config, maq, calibracao):
    itens = []
    chip, _, o1 = maq.velocidade_video("h264_hardware")
    soft, _, o2 = maq.velocidade_video("h264_software_medium")
    if chip and soft and o1 == "medido" and o2 == "medido":
        itens.append(_item(
            "codificador_video", "Vídeo", "Exporte pelo chip de vídeo quando o prazo apertar",
            "Neste Mac, exportar H.264 pelo chip de vídeo rende %s quadros por segundo; por software (x264, preset medium), %s. "
            "São %s vezes. O arquivo por software sai menor com a mesma qualidade, então vale para a entrega final sem pressa." %
            (n(chip, 0), n(soft, 0), n(chip / soft, 1)),
            "manual", caminho="No editor: codificação por hardware (VideoToolbox). No ffmpeg: -c:v h264_videotoolbox",
            comando="ffmpeg -i entrada.mov -c:v h264_videotoolbox -b:v 8M -c:a copy saida.mp4", origem="medido"))
    veloz, _, o3 = maq.velocidade_video("hevc_hardware_veloz")
    normal, _, o4 = maq.velocidade_video("hevc_hardware")
    if veloz and normal and o3 == "medido" and o4 == "medido" and veloz > normal * 1.1:
        itens.append(_item(
            "hevc_veloz", "Vídeo", "No HEVC, peça prioridade de velocidade",
            "O codificador HEVC do chip tem dois ritmos. Com prioridade de velocidade este Mac fez %s quadros por segundo; sem ela, %s "
            "(%s a mais). Na máquina de referência o arquivo saiu do mesmo tamanho e a perda de qualidade foi de 0,002 no índice SSIM, "
            "num vídeo de teste sintético." % (n(veloz, 0), n(normal, 0), pct(veloz / normal - 1)),
            "manual", caminho="No ffmpeg: -prio_speed 1. Nos editores, a opção costuma se chamar 'codificação mais rápida'.",
            comando="ffmpeg -i entrada.mov -c:v hevc_videotoolbox -prio_speed 1 -b:v 6M -tag:v hvc1 -c:a copy saida.mp4",
            origem="medido"))
    par = (calibracao.get("video") or {}).get("paralelo") or {}
    chip_par, soft_par = par.get("h264_hardware"), par.get("h264_software_medium")
    if chip_par and soft_par:
        ganho2, ganho3 = chip_par["2"] / chip_par["1"] - 1, chip_par["3"] / chip_par["1"] - 1
        soft3 = soft_par["3"] / soft_par["1"] - 1
        itens.append(_item(
            "video_paralelo", "Vídeo", "Exporte um vídeo de cada vez",
            "Na máquina de referência, exportar 2 ou 3 vídeos ao mesmo tempo pelo chip rendeu só %s a %s a mais no total, "
            "e por software o total %s: o codificador já usa todos os núcleos. Em fila, cada vídeo fica pronto mais cedo." %
            (pct(ganho2), pct(ganho3), "não mudou" if abs(soft3) < 0.03 else "caiu %s" % pct(-soft3) if soft3 < 0 else "subiu %s" % pct(soft3)),
            "manual", origem="medido na máquina de referência"))
    return itens


def itens_paralelo(config, maq):
    k, g = config["trabalhos_paralelos"], config["ganho_paralelo"]
    texto = ("Para trabalhos que usam um núcleo cada (compactar, converter muitos arquivos, scripts), rode até %d ao mesmo tempo: "
             "rendem %s vezes um só." % (k, n(g, 1)))
    if maq.nucleos_rapidos < maq.nucleos:
        texto += (" Este chip tem %d núcleos mais rápidos e %d um pouco mais lentos; por isso o ganho por trabalho cai depois dos primeiros %d."
                  % (maq.nucleos_rapidos, maq.nucleos - maq.nucleos_rapidos, maq.nucleos_rapidos))
    medidos = maq.nucleos_medidos()
    if k > medidos:
        texto += (" Esta análise mediu até %d núcleos juntos; o rendimento com %d prolonga a curva, e a análise padrão mede."
                  % (medidos, k))
    return [_item("trabalhos_paralelos", "Processador", "Até %d trabalhos pesados ao mesmo tempo" % k, texto, "manual",
                  comando="xargs -P %d   ·   make -j%d" % (k, k), origem="estimado" if k > medidos else "medido")]


def itens_disco(config, maq):
    itens = []
    d = maq.disco
    livre, total = d.get("livre_gb"), d.get("total_gb")
    if livre is not None and total and (livre < 50 or livre / total < 0.10):
        itens.append(_item("disco_espaco", "Disco", "Libere espaço no disco",
                           "Restam %s GB de %s GB. Com menos de 10%% livre o SSD grava mais devagar, e a memória de troca do sistema precisa desse espaço."
                           % (n(livre, 0), n(total, 0)), "manual", caminho="Ajustes do Sistema › Geral › Armazenamento",
                           origem="medido"))
    m = config.get("modelo")
    if m and livre is not None and m["pesos_gb"] > livre * 0.8 and not m["instalado"]:
        itens.append(_item("disco_modelo", "Disco", "Falta espaço para o modelo",
                           "O %s ocupa %s GB no disco e restam %s GB." % (m["nome"], n(m["pesos_gb"], 1), n(livre, 0)),
                           "manual", origem="medido"))
    return itens


def itens_memoria(config, area, maq, calibracao):
    itens = []
    m = config.get("modelo")
    mem = maq.memoria
    if m and not m["cabe_agora"] and area["ia_local"] != "opcional":
        apps, soma = o_que_fechar(maq, m["falta_gib"])
        if apps:
            lista = ", ".join("%s (%s GiB)" % (a["app"], n(a["gib"], 1)) for a in apps)
            texto = ("O %s precisa de %s GiB e há %s GiB livres. Faltam %s GiB. Fechar %s libera cerca de %s GiB." %
                     (m["nome"], n(m["memoria_gib"], 1), n(mem.get("disponivel_gib"), 1), n(m["falta_gib"], 1), lista, n(soma, 1)))
            if soma < m["falta_gib"]:
                texto += " Ainda assim não basta; neste momento o nível abaixo é o que cabe."
        else:
            texto = ("O %s precisa de %s GiB e há %s GiB livres. Faltam %s GiB." %
                     (m["nome"], n(m["memoria_gib"], 1), n(mem.get("disponivel_gib"), 1), n(m["falta_gib"], 1)))
        itens.append(_item("memoria_fechar", "Memória", "Libere memória antes de carregar o modelo", texto, "manual",
                           origem="medido"))
    if (mem.get("swap_usado_gib") or 0) >= 4 or maq.pressao in ("alerta", "critica"):
        itens.append(_item("memoria_troca", "Memória", "A memória já está apertada",
                           "O sistema está usando %s GiB de memória de troca no disco e a pressão de memória está em nível %s. "
                           "Fechar programas que você não está usando deixa tudo mais rápido." %
                           (n(mem.get("swap_usado_gib") or 0, 1), maq.pressao), "manual", origem="medido"))
    return itens


def itens_modelo(config, area, maq, referencias):
    m = config.get("modelo")
    if not m:
        return []
    itens = []
    comandos = maq.ferramentas.get("comandos") or {}
    apps = maq.ferramentas.get("aplicativos") or []
    obter = m.get("como_obter") or {}
    achado = maq.ia.get("detectado") or {}
    py_mlx = (achado.get("mlx_lm") or {}).get("python")
    # O Ollama conta como instalado pelo comando no PATH ou pelo servidor dele respondendo.
    tem_ollama = comandos.get("ollama") or (achado.get("ollama") or {}).get("endereco")
    comando, caminho = None, None
    if tem_ollama and obter.get("ollama"):
        comando = "ollama pull %s" % obter["ollama"]
    elif "LM Studio" in apps and obter.get("mlx"):
        caminho = "No LM Studio, busque por %s" % obter["mlx"]
    elif comandos.get("mlx_lm.generate") and obter.get("mlx"):
        comando = "mlx_lm.generate --model %s --prompt \"Olá\"" % obter["mlx"]
    elif py_mlx and obter.get("mlx"):
        # mlx-lm instalado num Python que não está no PATH (um ambiente virtual, por exemplo).
        comando = "\"%s\" -m mlx_lm generate --model %s --prompt \"Olá\"" % (os.path.expanduser(py_mlx), obter["mlx"])
    else:
        partes = []
        if obter.get("mlx"):
            partes.append("no LM Studio (lmstudio.ai), busque por %s" % obter["mlx"])
        if obter.get("ollama"):
            partes.append("no Ollama (ollama.com), rode: ollama pull %s" % obter["ollama"])
        # Numa medição sem a lista de IA instalada (versões antigas), o mlx-lm só foi procurado como comando no PATH.
        quais = "LM Studio, Ollama nem mlx-lm" if maq.ia else "LM Studio nem Ollama"
        caminho = ("Não encontrei %s neste Mac. Instale um deles e baixe o modelo: " % quais + "; ou ".join(partes) + ".")
    v = m["tok_s"]
    porque = ("%s Neste nível ele ocupa %s GiB de memória e gera %s tokens por segundo (%s a %s)." %
              (m["uso"], n(m["memoria_gib"], 1), n(v["valor"], 0), n(v["min"], 0), n(v["max"], 0)))
    if m["abaixo_do_minimo"]:
        porque += " Fica abaixo da velocidade confortável para esta área (%d tokens por segundo)." % area.get("tok_s_minimo", 15)
    opcional = area["ia_local"] == "opcional"
    titulo = ("Modelo local (opcional): %s" if opcional else "Modelo local: %s") % m["nome"]
    itens.append(_item("modelo_local", "IA local", titulo, porque, "instalar",
                       comando=comando, caminho=caminho, origem=v["origem"], feito=m["instalado"], opcional=opcional))
    return itens


def itens_contexto(config, area, maq, referencias, calibracao, modelo_interno, estado=None):
    m = config.get("modelo")
    if not m or not modelo_interno:
        return []
    ctx, bits = config["contexto_tokens"], config["kv_bits"]
    kv16 = E.kv_bytes(modelo_interno, ctx, 16, referencias) / GIB
    kvb = E.kv_bytes(modelo_interno, ctx, bits, referencias) / GIB
    cheio, tipico = m["tok_s_contexto_cheio"], m["tok_s"]
    texto = ("Contexto de %d mil tokens com o cache de atenção em %d bits. Em %d bits o cache ocupa %s GiB; em 16 bits ocuparia %s GiB. "
             "O ganho é de memória; o efeito na velocidade não foi medido, e as previsões não contam com ele." %
             (E.mil(ctx), bits, bits, n(kvb, 1), n(kv16, 1)))
    if cheio and tipico and cheio["valor"] < tipico["valor"] * 0.9:
        texto += (" Contexto cheio custa velocidade: o %s gera %s tokens por segundo com 2 mil tokens no contexto e %s com %d mil. "
                  "Nas medições deste projeto, um modelo pequeno caiu de 306 para 69 tokens por segundo ao passar de 600 para 29 mil tokens." %
                  (m["nome"], n(tipico["valor"], 0), n(cheio["valor"], 0), E.mil(ctx)))
    itens = [_item("contexto", "IA local", "Contexto de %d mil tokens, cache em %d bits" % (E.mil(ctx), bits), texto,
                   "manual", caminho="No programa que roda o modelo: tamanho do contexto (context length) e quantização do cache (KV cache).",
                   origem="medido na máquina de referência")]
    if (maq.ferramentas.get("comandos") or {}).get("ollama") or "Ollama" in (maq.ferramentas.get("aplicativos") or []):
        variaveis = dict(referencias["ollama"]["variaveis"])
        ja = (estado or {}).get("launchctl_env") or {}
        variaveis["OLLAMA_CONTEXT_LENGTH"] = str(ctx)
        variaveis["OLLAMA_KV_CACHE_TYPE"] = {16: "f16", 8: "q8_0", 4: "q4_0"}[bits]
        itens.append(_item("ollama", "IA local", "Ajustar o Ollama para este nível",
                           "Liga a atenção rápida, põe o cache de atenção em %d bits, fixa o contexto em %d mil tokens e mantém o modelo "
                           "carregado por 15 minutos. Vale até reiniciar o Mac; o Ollama precisa ser fechado e aberto de novo." %
                           (bits, E.mil(ctx)), "auto",
                           comando=" && ".join("launchctl setenv %s %s" % kv for kv in sorted(variaveis.items())),
                           desfazer=" && ".join("launchctl unsetenv %s" % k for k in sorted(variaveis)),
                           variaveis=variaveis, origem="publicado",
                           feito=all(ja.get(k) == v for k, v in variaveis.items())))
    return itens


def itens_limite_gpu(config, maq, referencias):
    mb = config.get("limite_gpu_novo_mb")
    if not mb:
        return []
    atual = maq.limite_gpu_bytes / float(GIB)
    reserva = (maq.ram_bytes - mb * MIB) / float(GIB)
    return [_item("limite_gpu", "IA local", "Aumentar o limite de memória da GPU",
                  "O macOS deixa a GPU usar até %s GiB. O modelo deste nível precisa de mais. O comando sobe o limite para %s GiB e deixa "
                  "%s GiB para o sistema. Com os outros programas abertos o Mac pode travar; feche-os antes. O ajuste volta ao padrão ao reiniciar." %
                  (n(atual, 1), n(mb / 1024.0, 1), n(reserva, 0)), "sudo",
                  comando=referencias["limite_gpu"]["comando"].format(mb=mb),
                  desfazer=referencias["limite_gpu"]["desfazer"], origem="publicado")]


def itens_claude(config, area, maq, calibracao, estado):
    itens = []
    env = (estado or {}).get("claude_env") or {}
    ag = calibracao["agentes"]
    a = config["agentes_claude"]
    if "agentes_claude" in area["ajustes"] and a < ag["teto_claude_code"]:
        chave = "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS"
        itens.append(_item(
            "agentes_claude", "Claude Code", "Até %d agentes do Claude ao mesmo tempo" % a,
            "O Claude Code roda até 20 subagentes juntos por padrão. Cada um ocupa pouco sozinho, mas dispara ferramentas "
            "(testes, compilações, navegador): a conta aqui é de %s GiB por agente, que é uma suposição e não uma medição. "
            "Com %s GiB livres e este nível, %d agentes mantêm o Mac respondendo. O limite real do ritmo costuma ser o seu plano." %
            (n(maq.gib_por_agente, 1), n(maq.memoria.get("disponivel_gib"), 1), a),
            "claude", variaveis={chave: str(a)}, origem="suposição", feito=(str(env.get(chave)) == str(a))))
    if "pesquisa_claude" in area["ajustes"] and config["nivel"] in ("desempenho", "maximo"):
        teto = 400 if config["nivel"] == "desempenho" else 600
        variaveis = {"CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION": str(teto), "CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR": "100"}
        itens.append(_item(
            "pesquisa_claude", "Claude Code", "Subir o teto de buscas na web para %d" % teto,
            "Cada sessão do Claude Code para em 200 buscas na web, somando os subagentes. Numa thread do T3 Code o teto vale por "
            "turno e não se recompõe sozinho. Estas duas variáveis sobem o teto e ligam a recarga de 100 buscas por hora. "
            "As variáveis estão na documentação do Claude Code; o efeito dentro do T3 Code não foi testado. Mais buscas gastam mais do plano.",
            "claude", variaveis=variaveis, origem="documentação",
            feito=all(str(env.get(k)) == v for k, v in variaveis.items())))
    return itens


def itens_transcricao(config, maq, referencias):
    real = E.transcricao_medida(maq)
    if real:
        return [_item("transcricao", "Transcrição", "Transcrição já instalada: %s" % real["modelo"],
                      "Medido aqui: %s vezes o tempo real. Uma hora de áudio leva %s." %
                      (n(real["vezes_tempo_real"], 0), E.duracao_humana(3600.0 / real["vezes_tempo_real"])),
                      "instalar", origem="medido", feito=True)]
    motor = next((t for t in referencias["transcricao"] if t["id"] == "mlx-whisper-large-v3-turbo"), None)
    if not motor:
        return []
    vezes = motor["vezes_tempo_real"] * (maq.fator_calculo or 1.0) * (maq.razao["transcricao"] if maq.pouca_energia else 1.0)
    previsao = ("O Whisper Large-v3 Turbo pelo mlx-whisper transcreveu a %s vezes o tempo real na máquina de referência; "
                "aqui a previsão é de %s vezes: uma hora de áudio em %s." %
                (n(motor["vezes_tempo_real"], 0), n(vezes, 0), E.duracao_humana(3600.0 / vezes)))
    usar = "mlx_whisper audio.m4a --model %s --language pt" % motor["como_obter"]["mlx"]
    instalado = E.transcritor_instalado(maq)
    if instalado and instalado["modelos"]:
        # Achado no computador, mas sem velocidade medida: a análise rápida e o --ia nao pulam os modelos de IA.
        motivo = ("a medição dele falhou nesta análise" if maq.ia_medida else
                  "esta análise não mediu os modelos de IA; a análise padrão mede")
        return [_item("transcricao", "Transcrição", "Transcrição já instalada: mlx-whisper (sem medir nesta análise)",
                      "O mlx-whisper já está neste Mac (%s), mas %s. %s" % (", ".join(instalado["modelos"]), motivo, previsao),
                      "instalar", origem="medido na máquina de referência", feito=True)]
    if instalado:
        return [_item("transcricao", "Transcrição", "Baixar um modelo para o mlx-whisper",
                      "O mlx-whisper já está instalado, sem nenhum modelo baixado. %s O comando baixa o modelo na primeira vez; "
                      "funciona em português e não envia o áudio para fora." % previsao,
                      "instalar", comando=usar, origem="medido na máquina de referência")]
    return [_item("transcricao", "Transcrição", "Instalar um transcritor local",
                  previsao + " Funciona em português e não envia o áudio para fora.",
                  "instalar", comando="pip install mlx-whisper && " + usar, origem="medido na máquina de referência")]


def itens_imagem(config, maq, referencias, calibracao):
    apps = maq.ferramentas.get("aplicativos") or []
    t = E.tempo_tarefa({"tipo": "imagem", "modelo": "sdxl", "quantidade": 1}, config, maq, referencias, calibracao)
    if t.get("segundos") is None:
        return []
    return [_item("imagem_local", "Imagem", "Gerar imagem no próprio Mac com o Draw Things",
                  "Previsão para este Mac: uma imagem SDXL de 1024x1024 em %s. É número publicado para um M5 Pro com GPU de 20 núcleos, "
                  "ajustado pela GPU medida aqui; não foi medido." % E.faixa_humana(t),
                  "instalar", caminho="App Store: Draw Things", origem="publicado", feito=("Draw Things" in apps))]


def itens_macos(maq, referencias):
    a = referencias["aceleradores_neurais"]
    if "M5" in maq.chip and not maq.aceleradores:
        return [_item("macos", "Sistema", "Atualizar o macOS para a versão %s ou mais nova" % a["macos_minimo"],
                      "Os chips M5 têm um acelerador de matrizes em cada núcleo da GPU, e os programas de IA só o usam a partir do macOS %s. "
                      "A Apple publicou ganho de %s a %s vezes na leitura do prompt. Este Mac está no macOS %s." %
                      (a["macos_minimo"], n(a["ganho_leitura_prompt"][0], 1), n(a["ganho_leitura_prompt"][1], 1), maq.macos),
                      "manual", caminho="Ajustes do Sistema › Geral › Atualização de Software", origem="publicado")]
    return []


def itens_video_ia(referencias):
    return [_item("video_ia", "Vídeo", "Vídeo por IA: use a nuvem", referencias["video_ia"]["nota"], "manual", origem="publicado")]


def itens_do_nivel(config, interno, area, maq, referencias, calibracao, estado):
    pedidos = area["ajustes"]
    itens = []
    if "energia" in pedidos:
        itens += itens_energia(config, maq, calibracao)
    if "memoria" in pedidos:
        itens += itens_memoria(config, area, maq, calibracao)
    if "codificador_video" in pedidos:
        itens += itens_video(config, maq, calibracao)
    if "trabalhos_paralelos" in pedidos:
        itens += itens_paralelo(config, maq)
    if "modelo_local" in pedidos:
        itens += itens_modelo(config, area, maq, referencias)
    if "contexto" in pedidos or "kv_cache" in pedidos or "ollama" in pedidos:
        itens += itens_contexto(config, area, maq, referencias, calibracao, interno.get("modelo"), estado)
    itens += itens_limite_gpu(config, maq, referencias)
    itens += itens_claude(config, area, maq, calibracao, estado)
    if "transcricao" in pedidos:
        itens += itens_transcricao(config, maq, referencias)
    if "imagem_local" in pedidos:
        itens += itens_imagem(config, maq, referencias, calibracao)
    if "video_ia" in pedidos:
        itens += itens_video_ia(referencias)
    if "disco" in pedidos:
        itens += itens_disco(config, maq)
    if "macos" in pedidos or area["ia_local"] != "opcional":
        itens += itens_macos(maq, referencias)
    return itens


# ---------------------------------------------------------------------------
# Tarefas, níveis e recomendação
# ---------------------------------------------------------------------------
def modo_do_nivel_agora(config, maq):
    """Modo de energia que o nível pede para a fonte em que o Mac está agora."""
    return config["energia"]["bateria" if maq.na_bateria else "tomada"] or maq.modo_energia


def tarefas_do_nivel(area, interno, maq, referencias, calibracao, maq_outra=None):
    """Tempo de cada tarefa da área com a configuração do nível. Quando o nível
    pede um modo de energia diferente do que estava ligado na medição (Pouca
    Energia ou não), o tempo é levado para o modo do nível: pela outra medição
    deste Mac, se ela existe, ou pelas quedas medidas na máquina de referência.
    A segunda coluna mostra o outro modo."""
    saida = []
    alvo = modo_do_nivel_agora(interno, maq)
    troca = (alvo == "pouca_energia") != maq.pouca_energia
    for t in area["tarefas"]:
        est = E.tempo_tarefa(t, interno, maq, referencias, calibracao)
        outro = E.outro_regime(t, est, interno, maq, referencias, calibracao, maq_outra)
        comparacao = None
        if outro and not troca and abs(outro["vezes"] - 1.0) >= 0.08:
            comparacao = {"nome": outro["nome"], "segundos": outro["segundos"], "vezes": round(outro["vezes"], 2),
                          "origem": outro["origem"]}
        if troca and outro:
            v = outro["vezes"]
            if abs(v - 1.0) >= 0.08:
                comparacao = {"nome": "em Pouca Energia, como o Mac está agora" if maq.pouca_energia
                              else "no modo em que o Mac está agora",
                              "segundos": est["segundos"], "vezes": round(1.0 / v, 2), "origem": est.get("origem")}
            if outro["fonte"] == "outra_medicao":
                origem = outro["origem"]
                nota = "medido neste Mac em %s, %s" % ((outro.get("quando") or "")[:10], outro["nome"])
            else:
                origem = "estimado" if est.get("origem") == "medido" else est.get("origem")
                nota = ("previsto para %s pelas quedas da máquina de referência; o Mac foi medido em %s" %
                        (E.NOME_MODO[alvo], E.NOME_MODO[maq.modo_energia]))
            est = dict(est, segundos=outro["segundos"], min=outro["min"], max=outro["max"], origem=origem, nota=nota)
        linha = {"rotulo": t["rotulo"], "tipo": t["tipo"], "segundos": est.get("segundos"),
                 "min": est.get("min"), "max": est.get("max"), "origem": est.get("origem"),
                 "nota": est.get("nota"), "detalhe": est.get("detalhe"), "motivo": est.get("motivo"),
                 "tempo": E.duracao_humana(est.get("segundos")), "faixa": E.faixa_humana(est)}
        if comparacao:
            comparacao["tempo"] = E.duracao_humana(comparacao["segundos"])
            linha["outro_regime"] = comparacao
        saida.append(linha)
    return saida


def nivel_recomendado(area, niveis, maq, calibracao):
    """Regra: o teto é Desempenho (Máximo nunca é automático). Bateria, memória
    apertada ou calor baixam o teto. Nas áreas em que a IA local faz parte do
    trabalho, o nível desce até o modelo caber na memória livre agora."""
    motivos, teto = [], "desempenho"
    ordem = E.NIVEIS

    def baixar(para):
        return para if ordem.index(para) < ordem.index(teto) else teto

    e = maq.energia
    if maq.na_bateria:
        teto = baixar("equilibrado")
        motivos.append("O Mac está na bateria.")
        if (e.get("bateria_pct") or 100) <= 20:
            teto = baixar("leve")
            motivos.append("A bateria está em %d%%." % e["bateria_pct"])
    livre = maq.disponivel_bytes / float(maq.ram_bytes or 1)
    if maq.pressao == "critica":
        teto = baixar("leve")
        motivos.append("A pressão de memória está crítica.")
    elif maq.pressao == "alerta" or livre < calibracao["niveis"]["disponivel_minimo_fracao"]:
        teto = baixar("equilibrado")
        motivos.append("Há pouca memória livre agora (%s GiB de %s)." % (n(maq.disponivel_bytes / GIB, 1), n(maq.ram_bytes / GIB, 0)))
    limite_calor = e.get("limite_velocidade_cpu_pct")
    if limite_calor is not None and limite_calor < 100:
        teto = baixar("equilibrado")
        motivos.append("O sistema está limitando a velocidade do processador por calor (%d%%)." % limite_calor)
    escolhido = teto
    if area["ia_local"] in ("essencial", "util"):
        i = ordem.index(teto)
        while i > 0:
            m = niveis[ordem[i]]["config"]["modelo"]
            if not m or m["cabe_agora"]:
                break
            i -= 1
        if ordem[i] != teto:
            m = niveis[teto]["config"]["modelo"]
            motivos.append("O modelo do nível %s (%s, %s GiB) não cabe na memória livre agora (%s GiB)." %
                           (E.NOME_NIVEL[teto], m["nome"], n(m["memoria_gib"], 1), n(maq.disponivel_bytes / GIB, 1)))
        escolhido = ordem[i]
    if not motivos:
        onde = "na tomada" if not maq.na_bateria else "na bateria"
        motivos.append("O Mac está %s, com %s GiB de memória livre e sem aperto de memória ou calor." %
                       (onde, n(maq.disponivel_bytes / GIB, 1)))
    if escolhido == "desempenho":
        motivos.append("O nível Máximo nunca é recomendado sozinho: ele mexe em ajustes do sistema e pede os outros programas fechados.")
    return escolhido, motivos


def resumo_config(config, area, maq):
    """Linhas curtas que descrevem o nível num cartão."""
    linhas = []
    m = config["modelo"]
    if m and area["ia_local"] != "opcional":
        linhas.append("%s, %s tokens por segundo" % (m["nome"], n(m["tok_s"]["valor"], 0)))
    elif m:
        linhas.append("IA local opcional: %s" % m["nome"])
    linhas.append("%d trabalhos pesados juntos (%s vezes um só)" % (config["trabalhos_paralelos"], n(config["ganho_paralelo"], 1)))
    linhas.append("%d agentes do Claude" % config["agentes_claude"])
    e = config["energia"]
    if e["bateria"]:
        linhas.append("Energia: %s na tomada, %s na bateria" % (E.NOME_MODO[e["tomada"]], E.NOME_MODO[e["bateria"]]))
    else:
        linhas.append("Energia: %s" % E.NOME_MODO[e["tomada"]])
    return linhas


def montar_area(area, maq, referencias, calibracao, estado, maq_outra=None):
    niveis = {}
    for nivel in E.NIVEIS:
        config, interno = config_do_nivel(nivel, area, maq, referencias, calibracao)
        itens = itens_do_nivel(config, interno, area, maq, referencias, calibracao, estado)
        niveis[nivel] = {
            "nome": E.NOME_NIVEL[nivel], "resumo": RESUMO_NIVEL[nivel], "linhas": resumo_config(config, area, maq),
            "config": config, "tarefas": tarefas_do_nivel(area, interno, maq, referencias, calibracao, maq_outra),
            "ajustes": itens,
        }
    recomendado, motivos = nivel_recomendado(area, niveis, maq, calibracao)
    mudam = []
    for i, tarefa in enumerate(area["tarefas"]):
        tempos = [niveis[nv]["tarefas"][i].get("segundos") for nv in E.NIVEIS]
        validos = [x for x in tempos if x is not None]
        if len(validos) != len(tempos) or (validos and max(validos) > min(validos) * 1.02):
            mudam.append(tarefa["rotulo"])
    return {"id": area["id"], "nome": area["nome"], "descricao": area["descricao"], "ia_local": area["ia_local"],
            "nivel_recomendado": recomendado, "motivos": motivos, "tarefas_que_mudam_com_o_nivel": mudam,
            "niveis": niveis}


# ---------------------------------------------------------------------------
# Componentes medidos e achados
# ---------------------------------------------------------------------------
def componentes(maq, calibracao):
    ref, itens = maq.ref, []

    def rel(v, base):
        return round(v / base, 3) if (v and base) else None

    def junta(ident, grupo, nome, valor, unidade, casas, base, frase):
        if valor is None:
            return
        itens.append({"id": ident, "grupo": grupo, "nome": nome, "valor": valor, "texto": n(valor, casas),
                      "unidade": unidade, "relativo": rel(valor, base), "frase": frase})

    cpu = maq.cpu_por_papel()
    junta("cpu_um", "Processador", "Um núcleo", cpu.get("um"), "milhões de operações por segundo", 0,
          ref["cpu_int"].get("um"), "Manda na resposta dos programas e em tudo que não se divide entre núcleos.")
    maior = next((p for p in ("todos", "meio", "rapidos") if p in cpu), None)
    if maior:
        k = {"todos": maq.nucleos, "meio": (maq.nucleos + maq.nucleos_rapidos + 1) // 2, "rapidos": maq.nucleos_rapidos}[maior]
        junta("cpu_" + maior, "Processador", "%d núcleos juntos" % k, cpu[maior], "milhões de operações por segundo", 0,
              ref["cpu_int"].get(maior),
              "Rendem %s vezes um núcleo. Vale para exportação por software, compactação e compilação." %
              n(cpu[maior] / cpu["um"], 1) if cpu.get("um") else "")
    banda = (maq.medicao.get("banda") or {}).get("todos") or {}
    junta("banda", "Memória", "Velocidade de leitura", E._valor(banda.get("leitura")), "GB por segundo", 0,
          ref.get("banda_leitura"), "Quanto dado o processador consegue ler da memória por segundo.")
    junta("gpu_calculo", "GPU", "Cálculo", maq.calculo_f16, "bilhões de contas por segundo", 0, ref.get("gpu_calculo_f16"),
          "Manda na geração de imagem, na transcrição e na leitura do prompt pelos modelos de linguagem.")
    junta("gpu_leitura", "GPU", "Leitura de memória", maq.banda_gpu if maq.origem_banda == "medido" else None, "GB por segundo", 0,
          ref.get("gpu_leitura_gbs"), "É o que limita a velocidade com que um modelo de linguagem escreve.")
    junta("disco_leitura", "Disco", "Leitura", (maq.disco_leitura or 0) / 1000.0 or None, "GB por segundo", 1,
          ref["disco_leitura"] / 1000.0, "Abrir projetos e carregar modelos.")
    junta("disco_escrita", "Disco", "Gravação", (maq.disco_escrita or 0) / 1000.0 or None, "GB por segundo", 1,
          ref["disco_escrita"] / 1000.0, "Salvar exportações e receber material.")
    nomes = {"h264_hardware": "H.264 pelo chip de vídeo", "hevc_hardware": "HEVC pelo chip de vídeo",
             "hevc_hardware_veloz": "HEVC pelo chip, prioridade de velocidade", "h264_software_medium": "H.264 por software"}
    for teste, nome in nomes.items():
        t = maq.video.get(teste)
        if t:
            v = E._valor(t["velocidade"])
            junta("video_" + teste, "Vídeo", nome, v, "quadros por segundo", 0, (ref.get("video") or {}).get(teste),
                  "Exporta um vídeo vertical de 1080 x 1920 a %s vezes o tempo real." % n(v / t.get("fps_fonte", 30), 1))
    if maq.rede:
        junta("rede_download", "Rede", "Download", maq.rede.get("download_mbps"), "Mb por segundo", 0, None,
              "Baixar modelos e arquivos. Muda de um minuto para o outro.")
        junta("rede_upload", "Rede", "Envio", maq.rede.get("upload_mbps"), "Mb por segundo", 0, None,
              "Subir vídeos e arquivos para a nuvem.")
    return itens


def achado_carga_longa(maq, calibracao):
    """O que o Mac perde depois de esquentar e de onde a previsão tirou esse número."""
    sus = maq.medicao.get("sustentado") or {}
    c = calibracao["carga_longa"]
    conjunta, fonte = E.queda_longa(maq, calibracao)

    def em_regime(q):
        terco = max(2, int(round(maq.nucleos / 3.0)))
        return ("Num lote longo de trabalhos de processador a previsão conta uma perda de %s com os %d núcleos ocupados e de "
                "%s com %d" % (pct(E.queda_de_um_lote(q, maq.nucleos, maq, calibracao)), maq.nucleos,
                               pct(E.queda_de_um_lote(q, terco, maq, calibracao)), terco))

    if maq.queda_cpu is None and maq.queda_gpu is None:
        if fonte != "referencia" or not maq.escala:   # sem a curva da CPU nenhuma previsão usa a queda
            return []
        return [{"titulo": "Trabalhos longos já contam o processador quente",
                 "texto": ("Este Mac é do mesmo modelo da máquina de referência, em que a velocidade do processador cai no primeiro "
                           "minuto de carga total e depois para de cair. %s. A exportação por software esquenta menos e fica sem "
                           "esse ajuste. A análise completa mede a queda neste Mac." % em_regime(conjunta)),
                 "origem": "medido na máquina de referência"}]
    qc, qg = maq.queda_cpu or 0.0, maq.queda_gpu or 0.0
    segundos = sus.get("segundos") or c["segundos_do_teste"]
    termico = sus.get("estado_termico_final") or "desconhecido"
    medida = ("No teste de %d segundos com todos os núcleos e a GPU ocupados, o processador terminou %s abaixo da velocidade "
              "do teste curto, e a GPU, %s (estado térmico no fim: %s)." % (segundos, pct(qc), pct(qg), termico))
    if maq.carga_longa_disputada:
        outros = ", ".join(list(dict.fromkeys(a["app"] for a in sus.get("outros_programas") or []))[:3])
        texto = medida + (" Outro programa usou o processador durante o teste%s: essa queda mistura aquecimento com disputa "
                          "e não entrou nas previsões." % ((" (%s)" % outros) if outros else ""))
        if fonte == "referencia":
            texto += " No lugar dela, as previsões usam a queda da máquina de referência, que é do mesmo modelo (%s)." % pct(conjunta)
        else:
            texto += " Repita a análise completa com o Mac livre para que os trabalhos longos contem o aquecimento."
        return [{"titulo": "A queda em carga longa não pôde ser separada de outro programa", "texto": texto, "origem": "medido"}]
    if qc < 0.05 and qg < 0.05:
        return [{"titulo": "O Mac segura a velocidade em carga longa", "texto": medida, "origem": "medido"}]
    texto = medida
    if qc >= 0.05:
        texto += (" %s, pelas proporções da máquina de referência; o teto das faixas vai até a queda do teste. A exportação "
                  "por software esquenta menos e fica sem esse ajuste." % em_regime(qc))
    return [{"titulo": "Depois de esquentar, %s perde até %s da velocidade" % ("o processador" if qc >= qg else "a GPU",
                                                                              pct(max(qc, qg))),
             "texto": texto, "origem": "medido"}]


def achados(maq, areas_montadas, referencias, calibracao):
    """As descobertas que mais mudam o dia a dia, em frases diretas."""
    lista, r = [], maq.razao
    if maq.tem_bateria:
        if maq.pouca_energia:
            estado = "Agora o Mac está em Pouca Energia; os tempos deste painel já são os desse modo."
        elif (maq.energia.get("modo_bateria") == "pouca_energia"):
            estado = "Este Mac está configurado para entrar em Pouca Energia sempre que sai da tomada."
        else:
            estado = "Este Mac não está configurado para usar Pouca Energia na bateria."
        quedas = [1 - r[k] for k in ("cpu_um", "cpu_todos", "gpu_calculo", "llm_geracao", "llm_leitura_prompt",
                                     "video_software", "compactacao_todos", "transcricao")]
        lista.append({
            "titulo": "Pouca Energia custa de %s a %s da velocidade" % (pct(min(quedas)), pct(max(quedas))),
            "texto": ("Na máquina de referência, a bateria com Pouca Energia deixou o processador %s mais lento num núcleo, a GPU %s mais "
                      "lenta e os modelos locais gerando %s a menos. Exportar vídeo por software levou %s vezes o tempo. "
                      "A leitura do disco e a exportação pelo chip de vídeo quase não mudaram. %s" %
                      (pct(1 - r["cpu_um"]), pct(1 - r["gpu_calculo"]), pct(1 - r["llm_geracao"]), n(1 / r["video_software"], 1), estado)),
            "origem": "medido na máquina de referência"})
    chip, _, o1 = maq.velocidade_video("h264_hardware")
    soft, _, o2 = maq.velocidade_video("h264_software_medium")
    if chip and soft and o1 == "medido" and o2 == "medido":
        lista.append({"titulo": "O chip de vídeo exporta %s vezes mais rápido que o software" % n(chip / soft, 1),
                      "texto": "H.264 a %s quadros por segundo pelo chip, contra %s por software. Um Reel de 60 segundos sai em %s ou em %s." %
                               (n(chip, 0), n(soft, 0), E.duracao_humana(1800.0 / chip), E.duracao_humana(1800.0 / soft)),
                      "origem": "medido"})
    veloz, _, o3 = maq.velocidade_video("hevc_hardware_veloz")
    normal, _, o4 = maq.velocidade_video("hevc_hardware")
    if veloz and normal and o3 == "medido" and o4 == "medido" and veloz > normal * 1.1:
        lista.append({"titulo": "No HEVC, a prioridade de velocidade rende %s a mais" % pct(veloz / normal - 1),
                      "texto": "%s quadros por segundo contra %s, com arquivo do mesmo tamanho. Sem a opção, o macOS escolhe sozinho e muda de escolha de uma hora para outra." %
                               (n(veloz, 0), n(normal, 0)), "origem": "medido"})
    ia = areas_montadas.get("ia_local")
    if ia:
        cabem = [(nv, ia["niveis"][nv]["config"]["modelo"]) for nv in E.NIVEIS if ia["niveis"][nv]["config"]["modelo"]]
        agora = [x for x in cabem if x[1]["cabe_agora"]]
        if agora:
            nv, m = agora[-1]
            texto = ("Com %s GiB livres, o maior modelo recomendado que cabe agora é o %s (%s GiB, %s tokens por segundo)." %
                     (n(maq.disponivel_bytes / GIB, 1), m["nome"], n(m["memoria_gib"], 1), n(m["tok_s"]["valor"], 0)))
            if len(agora) < len(cabem):
                prox_nv, prox = cabem[len(agora)]
                texto += " Para o %s (%s GiB), feche programas até liberar mais %s GiB." % (prox["nome"], n(prox["memoria_gib"], 1), n(prox["falta_gib"], 1))
            lista.append({"titulo": "Memória livre decide o modelo local", "texto": texto, "origem": "medido"})
        m = ia["niveis"]["desempenho"]["config"]["modelo"]
        if m and m["tok_s_contexto_cheio"] and m["tok_s_contexto_cheio"]["valor"] < m["tok_s"]["valor"] * 0.9:
            lista.append({"titulo": "Contexto cheio deixa o modelo mais lento",
                          "texto": ("O %s gera %s tokens por segundo com 2 mil tokens no contexto e %s com %d mil. A cada palavra o modelo relê "
                                    "tudo o que já está no contexto. Vale reiniciar conversas longas." %
                                    (m["nome"], n(m["tok_s"]["valor"], 0), n(m["tok_s_contexto_cheio"]["valor"], 0),
                                     E.mil(ia["niveis"]["desempenho"]["config"]["contexto_tokens"]))),
                          "origem": m["tok_s"]["origem"]})
    lista.extend(achado_carga_longa(maq, calibracao))
    if maq.escala and maq.nucleos > 1:
        g = maq.ganho_paralelo(maq.nucleos)
        medidos = maq.nucleos_medidos()
        texto = (("Os %d núcleos mais rápidos rendem %s vezes um; os outros %d somam o resto. "
                  "Por isso o nível Equilibrado para em %d trabalhos pesados ao mesmo tempo." %
                  (maq.nucleos_rapidos, n(maq.ganho_paralelo(maq.nucleos_rapidos), 1),
                   maq.nucleos - maq.nucleos_rapidos, maq.nucleos_rapidos)) if maq.nucleos_rapidos < maq.nucleos
                 else "Todos os núcleos deste chip são do mesmo tipo.")
        if medidos < maq.nucleos:
            # A análise rápida para antes do total de núcleos; o resto é a curva prolongada.
            texto += (" Esta análise mediu até %d núcleos juntos (%s vezes um); o valor com %d prolonga a curva, e a análise padrão mede." %
                      (medidos, n(maq.ganho_paralelo(medidos), 1), maq.nucleos))
        lista.append({"titulo": "%d núcleos rendem %s vezes um núcleo" % (maq.nucleos, n(g, 1)), "texto": texto,
                      "origem": "medido" if medidos >= maq.nucleos else "estimado"})
    return lista


# ---------------------------------------------------------------------------
# Saída
# ---------------------------------------------------------------------------
def descrever_maquina(maq, calibracao):
    s = maq.sistema
    cpu = s.get("cpu") or {}
    niveis = cpu.get("niveis") or []
    if len(niveis) > 1:
        texto_cpu = "%d núcleos (%s)" % (maq.nucleos, " + ".join("%d %s" % (x["nucleos"], x["nome"]) for x in niveis))
    else:
        texto_cpu = "%d núcleos" % maq.nucleos
    r = calibracao["maquina_de_referencia"]
    mesma = (maq.chip == r["chip"] and maq.nucleos == r["nucleos"] and maq.nucleos_gpu == r["gpu_nucleos"]
             and int(round(maq.ram_bytes / GIB)) == r["memoria_gib"])
    return {"modelo": s.get("modelo"), "chip": maq.chip, "memoria_gib": round(maq.ram_bytes / GIB),
            "cpu": texto_cpu, "gpu_nucleos": maq.nucleos_gpu, "macos": maq.macos,
            "tela_polegadas": maq.tela_polegadas, "apple_silicon": maq.apple_silicon,
            "igual_a_referencia": mesma, "referencia": r["descricao"]}


def descrever_estado(maq):
    e, m, o = maq.energia, maq.memoria, (maq.medicao.get("ocupacao") or {})
    fonte = e.get("fonte") or "tomada"
    texto = "%s, em %s" % (NOME_FONTE_ENERGIA.get(fonte, fonte).capitalize(), E.NOME_MODO.get(maq.modo_energia, maq.modo_energia))
    return {
        "energia": {"fonte": fonte, "modo": maq.modo_energia, "texto": texto, "bateria_pct": e.get("bateria_pct"),
                    "tem_bateria": maq.tem_bateria, "modo_tomada": e.get("modo_tomada"), "modo_bateria": e.get("modo_bateria"),
                    "alto_desempenho_disponivel": e.get("alto_desempenho_disponivel")},
        "memoria": {"total_gib": m.get("total_gib"), "apps_gib": m.get("apps_gib"), "fixa_gib": m.get("fixa_gib"),
                    "comprimida_gib": m.get("comprimida_gib"), "disponivel_gib": m.get("disponivel_gib"),
                    "cache_arquivos_gib": m.get("cache_arquivos_gib"), "swap_usado_gib": m.get("swap_usado_gib"),
                    "pressao": maq.pressao, "limite_gpu_gib": round(maq.limite_gpu_bytes / GIB, 2),
                    "limite_gpu_medido": maq.limite_gpu_medido, "maiores_apps": m.get("maiores_apps") or []},
        "ocupacao": {"cpu_pct": o.get("cpu_pct"), "maiores": o.get("maiores") or []},
        "disco": {"livre_gb": maq.disco.get("livre_gb"), "total_gb": maq.disco.get("total_gb")},
        "escala_cpu": [{"threads": t, "ganho": round(maq.ganho_paralelo(t), 2)} for t, v, _ in maq.escala if v],
        "nucleos": maq.nucleos,
    }


def ia_instalada(maq):
    medicoes = []
    for m in (maq.ia.get("medicoes") or []):
        if m.get("erro"):
            continue
        medicoes.append({"programa": m.get("programa"), "modelo": m.get("modelo"), "tamanho_gb": m.get("tamanho_gb"),
                         "decode_tps": m.get("decode_tps"), "prefill_tps": m.get("prefill_tps"),
                         "prompt_tokens": m.get("prompt_tokens"), "pico_memoria_gb": m.get("pico_memoria_gb"),
                         "modo_energia": (m.get("energia") or {}).get("modo")})
    fala = [{"modelo": t.get("modelo"), "vezes_tempo_real": t.get("vezes_tempo_real")}
            for t in (maq.ia.get("transcricao") or []) if not t.get("erro")]
    return {"medicoes": medicoes, "transcricao": fala, "medida": maq.ia_medida}


def mesma_maquina(a, b):
    """True se duas medições são do mesmo computador (modelo, chip e memória)."""
    sa, sb = a.get("sistema") or {}, b.get("sistema") or {}
    return all(sa.get(k) == sb.get(k) for k in ("modelo", "chip", "memoria_bytes"))


def recomendar(medicao, area_id=None, pasta_dados=PASTA_DADOS, estado=None, outra_medicao=None):
    """Monta a recomendação completa. 'estado' leva o que não está na medição
    (por exemplo, as variáveis que já estão no settings.json do Claude Code).
    'outra_medicao' é a medição mais recente deste mesmo Mac no outro modo de
    energia (com ou sem Pouca Energia); serve para mostrar o outro modo com
    números medidos aqui em vez das quedas da máquina de referência."""
    referencias, areas, calibracao = E.carregar_dados(pasta_dados)
    maq = E.Maquina(medicao, referencias, calibracao)
    maq_outra = None
    if outra_medicao and mesma_maquina(medicao, outra_medicao):
        candidata = E.Maquina(outra_medicao, referencias, calibracao)
        if candidata.pouca_energia != maq.pouca_energia:
            maq_outra = candidata
    ids = [a["id"] for a in areas["areas"]]
    if area_id and area_id not in ids:
        raise ValueError("Área desconhecida: %s. Áreas: %s" % (area_id, ", ".join(ids)))
    montadas = {}
    for area in areas["areas"]:
        montadas[area["id"]] = montar_area(area, maq, referencias, calibracao, estado, maq_outra)
    avisos = list(medicao.get("avisos") or [])
    if not maq.apple_silicon:
        avisos.append("Este Mac não tem chip Apple Silicon. As previsões de IA local foram calibradas num M5 Pro e valem pouco aqui.")
    elif not montadas[ids[0]]["niveis"]["leve"]["config"]["modelo"] and not maq.banda_modelo:
        avisos.append("A GPU não foi medida; as previsões de IA local ficaram de fora.")
    if maq.modo_energia == "automatico":
        avisos.append("O Mac está no modo de energia Automático, que não foi medido na máquina de referência. "
                      "As previsões tratam o Automático como igual ao Alto Desempenho em tarefas curtas.")
    return {
        "esquema": ESQUEMA,
        "gerado_em": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "medicao": {"quando": medicao.get("quando"), "modo": medicao.get("modo"), "duracao_s": medicao.get("duracao_s"),
                    "rotulo": medicao.get("rotulo")},
        "avisos": avisos,
        "maquina": descrever_maquina(maq, calibracao),
        "estado": descrever_estado(maq),
        "componentes": componentes(maq, calibracao),
        "achados": achados(maq, montadas, referencias, calibracao),
        "area": area_id,
        "areas": montadas,
        "ordem_das_areas": ids,
        "ia_instalada": ia_instalada(maq),
        "conferencia_local": E.conferencia_local(maq, referencias, calibracao),
        "outra_medicao": ({"quando": maq_outra.medicao.get("quando"), "modo": maq_outra.modo_energia,
                           "tipo": maq_outra.medicao.get("modo")} if maq_outra else None),
        "legenda": {
            "medido": "Conta direta com uma velocidade medida neste Mac, nesta medição.",
            "estimado": "Calculado a partir do que foi medido aqui, com um modelo calibrado na máquina de referência.",
            "publicado": "Número publicado por terceiros, ajustado pela diferença entre este Mac e a máquina de referência.",
        },
        "fontes": referencias["fontes"],
    }


def principal():
    ap = argparse.ArgumentParser(description="Monta a recomendação a partir de uma medição (skill calibrar-mac).")
    ap.add_argument("--medicao", required=True, help="arquivo JSON gerado pelo medir.py")
    ap.add_argument("--area", help="id da área de trabalho (dados/areas.json)")
    ap.add_argument("--outra-medicao", help="medição deste mesmo Mac no outro modo de energia")
    ap.add_argument("--saida", help="arquivo JSON de saída (padrão: stdout)")
    a = ap.parse_args()
    with open(a.medicao, "r", encoding="utf-8") as f:
        medicao = json.load(f)
    outra = None
    if a.outra_medicao:
        with open(a.outra_medicao, "r", encoding="utf-8") as f:
            outra = json.load(f)
    try:
        r = recomendar(medicao, a.area, outra_medicao=outra)
    except ValueError as e:
        sys.stderr.write(str(e) + "\n")
        return 2
    texto = json.dumps(r, ensure_ascii=False, indent=2)
    if a.saida:
        with open(a.saida, "w", encoding="utf-8") as f:
            f.write(texto + "\n")
    else:
        print(texto)
    return 0


if __name__ == "__main__":
    sys.exit(principal())
