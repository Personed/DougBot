#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""medir.py — mede os componentes do Mac para a skill calibrar-mac.

Usa só a biblioteca padrão e funciona a partir do Python 3.9 (o que vem com as
ferramentas de linha de comando da Apple). Os testes de CPU, memória e GPU usam
dois programas pequenos (nucleo.c e gpu_metal.m), compilados na primeira vez
com o clang do sistema e guardados em ~/.calibrar-mac/cache.

Nada é enviado para fora do computador. A única etapa que usa a rede é a de
rede, que só roda com --rede e chama a ferramenta networkQuality do macOS.

Os três modos fazem os mesmos testes com o mesmo número de repetições; o que
muda é quais testes entram. Assim, uma medição rápida pode ser comparada com
uma medição padrão feita antes. O número de repetições de cada teste saiu da
análise de 10 execuções seguidas (ver docs/METODO.md).

Uso:
    python3 medir.py [--modo rapido|padrao|completo] [--rede] [--ia]
                     [--saida ARQ] [--etapas lista] [--rotulo TEXTO]
"""

import argparse
import datetime
import fcntl
import glob
import hashlib
import json
import os
import platform
import re
import shutil
import statistics
import subprocess
import sys
import threading
import time
import zlib

ESQUEMA = 2
PASTA_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
CASA = os.path.expanduser(os.environ.get("CALIBRAR_MAC_HOME", "~/.calibrar-mac"))
GIB = 1024 ** 3
MIB = 1024 ** 2

ETAPAS_TODAS = ["sistema", "energia", "memoria", "ocupacao", "cpu", "banda", "gpu", "disco",
                "video", "sustentado", "ia", "rede", "ferramentas"]
ETAPAS_POR_MODO = {
    "rapido":   ["sistema", "energia", "memoria", "ocupacao", "cpu", "gpu", "disco", "video", "ferramentas"],
    "padrao":   ["sistema", "energia", "memoria", "ocupacao", "cpu", "banda", "gpu", "disco", "video",
                 "ferramentas"],
    "completo": ["sistema", "energia", "memoria", "ocupacao", "cpu", "banda", "gpu", "disco", "video",
                 "sustentado", "ferramentas"],
}

# Repetições por teste, iguais nos três modos. Vieram da análise de variação:
# na CPU e na GPU, 3 repetições rendem o mesmo que 5; na memória, 5 ainda ajudam;
# no disco e no vídeo por hardware, a terceira repetição reduz o ruído.
REPS = {"cpu": 3, "banda": 5, "gpu": 3, "disco": 3, "video_hardware": 3, "video_software": 2}
SEGUNDOS_POR_PONTO_CPU = 0.35

# Duração aproximada de cada etapa, em segundos, por modo. Serve para avisar a
# pessoa de quanto tempo falta; os valores vieram de execuções num M5 Pro na
# tomada. Na bateria, com Pouca Energia, a medição leva cerca de 30% a mais.
DURACAO = {
    "rapido":   {"sistema": 2, "energia": 1, "memoria": 2, "ocupacao": 2, "cpu": 10, "banda": 0, "gpu": 3,
                 "disco": 3, "video": 5, "sustentado": 0, "ia": 85, "rede": 16, "ferramentas": 3},
    "padrao":   {"sistema": 2, "energia": 1, "memoria": 2, "ocupacao": 2, "cpu": 12, "banda": 4, "gpu": 3,
                 "disco": 3, "video": 15, "sustentado": 0, "ia": 85, "rede": 16, "ferramentas": 3},
    "completo": {"sistema": 2, "energia": 1, "memoria": 2, "ocupacao": 2, "cpu": 12, "banda": 4, "gpu": 3,
                 "disco": 3, "video": 48, "sustentado": 95, "ia": 120, "rede": 16, "ferramentas": 3},
}


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def aviso(texto):
    sys.stderr.write(texto + "\n")
    sys.stderr.flush()


def executar(cmd, timeout=60, ambiente=None):
    """Roda um comando e devolve (código, stdout, stderr). Nunca levanta exceção."""
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           timeout=timeout, env=ambiente)
        return p.returncode, p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        return 124, "", "tempo esgotado"
    except (OSError, ValueError) as e:
        return 127, "", str(e)


def sysctl(nome):
    rc, out, _ = executar(["sysctl", "-n", nome], timeout=10)
    return out.strip() if rc == 0 and out.strip() else None


def sysctl_int(nome, padrao=None):
    v = sysctl(nome)
    try:
        return int(v)
    except (TypeError, ValueError):
        return padrao


def resumo(amostras, unidade, maior_melhor=True):
    """Resume uma lista de repetições.

    'melhor' é a capacidade: outro programa só consegue atrapalhar, nunca
    acelerar, então a melhor repetição é a que chega mais perto do que o
    hardware entrega. É o número usado para comparar antes e depois (com o
    mesmo número de repetições dos dois lados). 'valor' é a mediana, usada para
    estimar o tempo das tarefas com o computador do jeito que ele está agora."""
    xs = [float(x) for x in amostras if x is not None]
    if not xs:
        return None
    ordenado = sorted(xs)
    media = statistics.mean(xs)
    cv = (statistics.stdev(xs) / media) if len(xs) >= 2 and media > 0 else None
    return {
        "valor": round(statistics.median(xs), 4),
        "melhor": round(ordenado[-1] if maior_melhor else ordenado[0], 4),
        "pior": round(ordenado[0] if maior_melhor else ordenado[-1], 4),
        "n": len(xs),
        "cv": round(cv, 4) if cv is not None else None,
        "unidade": unidade,
        "amostras": [round(x, 4) for x in xs],
    }


def caminho_curto(caminho):
    """Troca a pasta pessoal por ~ para não gravar o nome do usuário."""
    casa = os.path.expanduser("~")
    return "~" + caminho[len(casa):] if caminho.startswith(casa) else caminho


# ---------------------------------------------------------------------------
# Compilação dos programas de medição
# ---------------------------------------------------------------------------
def tem_ferramentas_dev():
    """True se as ferramentas de linha de comando da Apple estão instaladas.
    Sem esta checagem, chamar /usr/bin/clang abriria a janela de instalação."""
    rc, out, _ = executar(["xcode-select", "-p"], timeout=10)
    return rc == 0 and os.path.isdir(out.strip()) and shutil.which("clang") is not None


def compilar(nome_fonte, args):
    """Compila um fonte da pasta de scripts e devolve (binário, motivo_da_falha)."""
    fonte = os.path.join(PASTA_SCRIPTS, nome_fonte)
    if not os.path.exists(fonte):
        return None, "fonte ausente: " + nome_fonte
    if not tem_ferramentas_dev():
        return None, "ferramentas de linha de comando da Apple não instaladas"
    with open(fonte, "rb") as f:
        marca = hashlib.sha1(f.read() + " ".join(args).encode("utf-8")).hexdigest()[:12]
    cache = os.path.join(CASA, "cache")
    os.makedirs(cache, mode=0o700, exist_ok=True)
    destino = os.path.join(cache, "%s-%s" % (os.path.splitext(nome_fonte)[0], marca))
    if os.path.exists(destino) and os.access(destino, os.X_OK):
        return destino, None
    rc, _, err = executar(["clang"] + args + ["-o", destino, fonte], timeout=180)
    if rc != 0 or not os.path.exists(destino):
        return None, "o clang falhou: " + err.strip()[-300:]
    return destino, None


# ---------------------------------------------------------------------------
# Sistema
# ---------------------------------------------------------------------------
TELAS = {  # resolução nativa da tela interna -> polegadas
    (3024, 1964): 14.2, (3456, 2234): 16.2, (2560, 1664): 13.6, (2880, 1864): 15.3,
    (2560, 1600): 13.3, (3072, 1920): 16.0, (2880, 1800): 15.4,
}


def medir_sistema():
    s = {}
    s["modelo"] = sysctl("hw.model")
    s["chip"] = sysctl("machdep.cpu.brand_string")
    s["arquitetura"] = platform.machine()
    s["apple_silicon"] = (sysctl_int("hw.optional.arm64", 0) == 1)
    s["macos"] = platform.mac_ver()[0]
    rc, out, _ = executar(["sw_vers", "-buildVersion"], timeout=10)
    s["macos_build"] = out.strip() if rc == 0 else None
    s["memoria_bytes"] = sysctl_int("hw.memsize", 0)
    s["memoria_gib"] = round(s["memoria_bytes"] / GIB, 1)

    cpu = {"nucleos": sysctl_int("hw.physicalcpu", os.cpu_count() or 1),
           "logicos": sysctl_int("hw.logicalcpu", os.cpu_count() or 1), "niveis": []}
    for i in range(sysctl_int("hw.nperflevels", 0) or 0):
        cpu["niveis"].append({
            "nome": sysctl("hw.perflevel%d.name" % i),
            "nucleos": sysctl_int("hw.perflevel%d.physicalcpu" % i, 0),
        })
    # O nível 0 é sempre o grupo de núcleos mais rápido.
    cpu["nucleos_rapidos"] = cpu["niveis"][0]["nucleos"] if cpu["niveis"] else cpu["nucleos"]
    s["cpu"] = cpu

    gpu = {"nome": None, "nucleos": None, "metal": None}
    tela = {"interna": False, "polegadas": None, "pixels": None}
    rc, out, _ = executar(["system_profiler", "SPDisplaysDataType", "-json"], timeout=30)
    if rc == 0:
        try:
            for placa in json.loads(out).get("SPDisplaysDataType", []):
                gpu["nome"] = gpu["nome"] or placa.get("sppci_model") or placa.get("_name")
                try:
                    gpu["nucleos"] = gpu["nucleos"] or int(placa.get("sppci_cores"))
                except (TypeError, ValueError):
                    pass
                metal = placa.get("spdisplays_mtlgpufamilysupport") or ""
                gpu["metal"] = gpu["metal"] or metal.replace("spdisplays_", "") or None
                for d in placa.get("spdisplays_ndrvs", []) or []:
                    if d.get("spdisplays_connection_type") != "spdisplays_internal":
                        continue
                    tela["interna"] = True
                    m = re.search(r"(\d{3,5})\s*x\s*(\d{3,5})", d.get("spdisplays_pixelresolution", ""))
                    if m:
                        px = (int(m.group(1)), int(m.group(2)))
                        tela["pixels"] = "%dx%d" % px
                        tela["polegadas"] = TELAS.get(px)
        except (ValueError, AttributeError):
            pass
    s["gpu"] = gpu
    s["tela"] = tela
    return s


# ---------------------------------------------------------------------------
# Energia e calor
# ---------------------------------------------------------------------------
def _modo_energia(bloco):
    """Lê o modo de energia de um bloco do pmset. O macOS novo usa 'powermode'
    (0 automático, 1 pouca energia, 2 alto desempenho); o antigo, 'lowpowermode'."""
    m = re.search(r"^\s*powermode\s+(\d+)", bloco, re.M)
    if m:
        return {0: "automatico", 1: "pouca_energia", 2: "alto_desempenho"}.get(int(m.group(1)), "automatico")
    m = re.search(r"^\s*lowpowermode\s+(\d+)", bloco, re.M)
    if m and m.group(1) == "1":
        return "pouca_energia"
    m = re.search(r"^\s*highpowermode\s+(\d+)", bloco, re.M)
    if m and m.group(1) == "1":
        return "alto_desempenho"
    return "automatico"


def medir_energia():
    e = {"tem_bateria": False, "fonte": "tomada", "bateria_pct": None}
    rc, out, _ = executar(["pmset", "-g", "batt"], timeout=10)
    if rc == 0:
        if "InternalBattery" in out:
            e["tem_bateria"] = True
        e["fonte"] = "bateria" if "Battery Power" in out.splitlines()[0] else "tomada"
        m = re.search(r"(\d+)%", out)
        if m:
            e["bateria_pct"] = int(m.group(1))
    rc, out, _ = executar(["pmset", "-g"], timeout=10)
    e["modo_agora"] = _modo_energia(out) if rc == 0 else None
    # Nome do ajuste neste macOS, para montar o comando que troca o modo.
    e["chave_modo"] = ("powermode" if re.search(r"^\s*powermode\s", out, re.M) else
                       "lowpowermode" if re.search(r"^\s*lowpowermode\s", out, re.M) else None)
    rc, out, _ = executar(["pmset", "-g", "custom"], timeout=10)
    if rc == 0:
        partes = re.split(r"^(Battery Power|AC Power):\s*$", out, flags=re.M)
        for i in range(1, len(partes) - 1, 2):
            chave = "modo_bateria" if partes[i].startswith("Battery") else "modo_tomada"
            e[chave] = _modo_energia(partes[i + 1])
    rc, out, _ = executar(["pmset", "-g", "cap"], timeout=10)
    e["alto_desempenho_disponivel"] = (rc == 0 and "highpowermode" in out)
    e["pouca_energia_disponivel"] = (rc == 0 and "lowpowermode" in out)
    rc, out, _ = executar(["pmset", "-g", "therm"], timeout=10)
    m = re.search(r"CPU_Speed_Limit\s*=\s*(\d+)", out) if rc == 0 else None
    e["limite_velocidade_cpu_pct"] = int(m.group(1)) if m else None
    return e


# ---------------------------------------------------------------------------
# Memória
# ---------------------------------------------------------------------------
NOMES_AMIGAVEIS = {
    "WindowServer": "Janelas e tela (sistema)",
    "VTEncoderXPCService": "Codificação de vídeo (sistema)",
    "VTDecoderXPCService": "Decodificação de vídeo (sistema)",
    "kernel_task": "Núcleo do sistema",
    "mds_stores": "Busca do Spotlight",
    "com.apple.WebKit.WebContent": "Páginas web (Safari e apps com WebKit)",
    "com.apple.WebKit.GPU": "Páginas web (Safari e apps com WebKit)",
    "com.apple.WebKit.Networking": "Páginas web (Safari e apps com WebKit)",
}


def nome_app(caminho):
    for parte in caminho.split("/"):
        if parte.endswith(".app"):
            return parte[:-4]
    base = os.path.basename(caminho)
    return NOMES_AMIGAVEIS.get(base, base)


def consumo_por_app(limite=8):
    """Soma a memória por aplicativo, com o número que o Monitor de Atividade
    mostra (inclui a parte comprimida). Devolve (lista, memória_por_agente)."""
    rc, out, _ = executar(["top", "-l", "1", "-n", "120", "-o", "mem", "-stats", "pid,mem"], timeout=30)
    if rc != 0:
        return [], None
    mult = {"B": 1, "K": 1024, "M": MIB, "G": GIB}
    por_pid = {}
    for linha in out.splitlines():
        m = re.match(r"^\s*(\d+)\s+(\d+(?:\.\d+)?)([BKMG])[+-]?\s*$", linha)
        if m:
            por_pid[int(m.group(1))] = float(m.group(2)) * mult[m.group(3)]
    rc, out, _ = executar(["ps", "-axo", "pid=,comm="], timeout=20)
    por_app, agentes = {}, []
    for linha in out.splitlines():
        partes = linha.strip().split(None, 1)
        if len(partes) != 2 or not partes[0].isdigit():
            continue
        pid, caminho = int(partes[0]), partes[1]
        if pid not in por_pid:
            continue
        nome = nome_app(caminho)
        por_app[nome] = por_app.get(nome, 0.0) + por_pid[pid]
        if os.path.basename(caminho) == "claude":
            agentes.append(por_pid[pid])
    lista = sorted(por_app.items(), key=lambda kv: -kv[1])[:limite]
    lista = [{"app": n, "gib": round(b / GIB, 2)} for n, b in lista if b >= 150 * MIB]
    por_agente = round(statistics.mean(agentes) / GIB, 2) if agentes else None
    return lista, por_agente


def medir_memoria(total_bytes, com_apps=True):
    m = {"total_gib": round(total_bytes / GIB, 2)}
    rc, out, _ = executar(["vm_stat"], timeout=10)
    if rc != 0:
        return m
    pag = re.search(r"page size of (\d+) bytes", out)
    pag = int(pag.group(1)) if pag else 16384

    def paginas(rotulo):
        achado = re.search(r"^%s:\s+(\d+)\." % re.escape(rotulo), out, re.M)
        return int(achado.group(1)) * pag if achado else 0

    anonima = paginas("Anonymous pages")
    purgavel = paginas("Pages purgeable")
    fixa = paginas("Pages wired down")
    comprimida = paginas("Pages occupied by compressor")
    guardada = paginas("Pages stored in compressor")
    arquivos = paginas("File-backed pages")
    apps = max(anonima - purgavel, 0)
    # Mesma conta do Monitor de Atividade: memória de apps + fixa + comprimida.
    usada = apps + fixa + comprimida
    m.update({
        "usada_gib": round(usada / GIB, 2),
        "apps_gib": round(apps / GIB, 2),
        "fixa_gib": round(fixa / GIB, 2),
        "comprimida_gib": round(comprimida / GIB, 2),
        "comprimida_original_gib": round(guardada / GIB, 2),
        "cache_arquivos_gib": round(arquivos / GIB, 2),
        "disponivel_gib": round(max(total_bytes - usada, 0) / GIB, 2),
    })
    troca = sysctl("vm.swapusage") or ""
    achado = re.search(r"used = ([\d.]+)([MG])", troca)
    if achado:
        m["swap_usado_gib"] = round(float(achado.group(1)) * (1 if achado.group(2) == "G" else 1 / 1024), 2)
    nivel = sysctl_int("kern.memorystatus_vm_pressure_level")
    m["pressao"] = {1: "normal", 2: "alerta", 4: "critica"}.get(nivel, "desconhecida")
    if com_apps:
        m["maiores_apps"], m["gib_por_agente_claude"] = consumo_por_app()
    return m


def medir_ocupacao(excluir=()):
    """Quanto da CPU está em uso por outros programas, numa janela de 1 segundo.
    A carga média de 1 minuto não serve aqui: ela ainda guarda os próprios testes
    de uma medição anterior e acusa ocupação que já passou. 'excluir' leva os
    PIDs dos testes da própria skill, quando a leitura é feita no meio de um."""
    o = {"cpu_pct": None, "carga_1min": round(os.getloadavg()[0], 2), "maiores": []}
    rc, out, _ = executar(["top", "-l", "2", "-s", "1", "-n", "10", "-o", "cpu", "-stats", "pid,cpu"], timeout=30)
    if rc != 0:
        return o
    blocos = out.split("Processes:")
    ultimo = blocos[-1]
    m = re.search(r"CPU usage:.*?([\d.]+)% idle", ultimo)
    if m:
        o["cpu_pct"] = round(100.0 - float(m.group(1)), 1)
    por_pid = {}
    for linha in ultimo.splitlines():
        m = re.match(r"^\s*(\d+)\s+([\d.]+)\s*$", linha)
        if m and float(m.group(2)) >= 15.0 and int(m.group(1)) not in excluir:
            por_pid[int(m.group(1))] = float(m.group(2))
    if por_pid:
        rc, out, _ = executar(["ps", "-o", "pid=,comm=", "-p", ",".join(str(p) for p in por_pid)], timeout=10)
        for linha in out.splitlines():
            partes = linha.strip().split(None, 1)
            if len(partes) == 2 and partes[0].isdigit() and int(partes[0]) in por_pid:
                if os.path.basename(partes[1]) == "top":
                    continue
                # 100% equivale a um núcleo inteiro ocupado.
                o["maiores"].append({"app": nome_app(partes[1]), "cpu_pct": round(por_pid[int(partes[0])])})
        o["maiores"].sort(key=lambda x: -x["cpu_pct"])
    return o


# Uma medição conta como disputada quando os outros programas ocupam o
# equivalente a dois núcleos inteiros: nos testes com todos os núcleos isso já
# tira mais do que a variação normal entre duas medições. No meio do teste de
# carga longa a própria skill ocupa tudo, os outros programas recebem menos, e
# o limite desce para um núcleo e meio. Os dois limites são julgamento.
NUCLEOS_OCUPADOS = 2.0
NUCLEOS_OCUPADOS_SOB_CARGA = 1.5


def nucleos_ocupados(o, sob_carga=False):
    """Núcleos inteiros que os outros programas ocupavam numa leitura de
    medir_ocupacao. Sob carga o total inclui os testes da skill, e só vale a
    soma dos programas listados (os que passam de 15% de um núcleo)."""
    if not o:
        return 0.0
    listados = sum(a["cpu_pct"] for a in o.get("maiores") or []) / 100.0
    if sob_carga:
        return listados
    return max(listados, (o.get("cpu_pct") or 0) / 100.0 * (os.cpu_count() or 1))


def sem_repetir(nomes):
    """Os nomes na ordem em que aparecem, cada um uma vez só."""
    vistos = []
    for nome in nomes:
        if nome not in vistos:
            vistos.append(nome)
    return vistos


def concorrencia(inicio, fim, na_carga_longa=()):
    """Junta as leituras de ocupação da CPU: antes dos testes, depois deles e no
    meio do teste de carga longa. Um trabalho pesado de outro programa que começa
    no meio da medição só aparece nas duas últimas, e sem elas os números sairiam
    baixos sem aviso."""
    def ocupado(o):
        return bool(o) and nucleos_ocupados(o) >= NUCLEOS_OCUPADOS

    def quem(o):
        return sem_repetir([a["app"] for a in (o or {}).get("maiores") or []])[:3]

    return {"no_inicio": ocupado(inicio), "no_fim": ocupado(fim), "na_carga_longa": bool(na_carga_longa),
            "nucleos_no_inicio": round(nucleos_ocupados(inicio), 1) if inicio else None,
            "nucleos_no_fim": round(nucleos_ocupados(fim), 1) if fim else None,
            "programas_no_inicio": quem(inicio) if ocupado(inicio) else [],
            "programas_no_fim": quem(fim) if ocupado(fim) else [],
            "programas_na_carga_longa": sem_repetir(na_carga_longa)[:3]}


# ---------------------------------------------------------------------------
# CPU
# ---------------------------------------------------------------------------
def _texto_compressivel(tamanho):
    """Texto falso com cerca de 3:1 de compressão, sem depender de arquivos."""
    semente, palavras = 0x9E3779B9, []
    for _ in range(4096):
        semente = (semente * 1103515245 + 12345) & 0x7FFFFFFF
        palavras.append(("%x" % semente)[: 2 + semente % 7])
    partes, total, i = [], 0, 0
    while total < tamanho:
        semente = (semente * 1103515245 + 12345) & 0x7FFFFFFF
        p = palavras[(semente >> 8) % 4096]
        partes.append(p)
        total += len(p) + 1
        i += 1
    return " ".join(partes).encode("ascii")[:tamanho]


def medir_compactacao(nucleos, reps):
    """Compactação zlib nível 6: um trabalho real, em 1 thread e em todos."""
    dados = _texto_compressivel(6 * MIB)
    um, todos = [], []
    for _ in range(reps):
        t0 = time.perf_counter()
        zlib.compress(dados, 6)
        um.append(len(dados) / MIB / (time.perf_counter() - t0))
        fios = [threading.Thread(target=zlib.compress, args=(dados, 6)) for _ in range(nucleos)]
        t0 = time.perf_counter()
        for f in fios:
            f.start()
        for f in fios:
            f.join()
        todos.append(nucleos * len(dados) / MIB / (time.perf_counter() - t0))
    return {"um_thread": resumo(um, "MB/s"), "todos": resumo(todos, "MB/s")}


def medir_cpu(nucleo, sistema, modo):
    n = sistema["cpu"]["nucleos"]
    rapidos = sistema["cpu"]["nucleos_rapidos"]
    reps = REPS["cpu"]
    cpu = {"compactacao": medir_compactacao(n, reps)}
    if not nucleo:
        return cpu
    pontos = set([1, 2, rapidos, (n + rapidos + 1) // 2])
    if modo != "rapido":
        pontos.add(n)
    pontos = sorted(p for p in pontos if 0 < p <= n)
    seg = SEGUNDOS_POR_PONTO_CPU
    fp = {p: [] for p in pontos}
    inteiro = {p: [] for p in pontos}
    for _ in range(reps):
        rc, out, _ = executar([nucleo, "escala", str(seg), ",".join(str(p) for p in pontos)], timeout=120)
        if rc != 0:
            continue
        try:
            for ponto in json.loads(out)["pontos"]:
                fp[ponto["threads"]].append(ponto["fp_gflops"])
                inteiro[ponto["threads"]].append(ponto["int_miters_s"])
        except (ValueError, KeyError):
            continue
    cpu["escala"] = [{"threads": p, "fp": resumo(fp[p], "GFLOPS"), "inteiro": resumo(inteiro[p], "Miter/s")}
                     for p in pontos if fp[p]]
    if cpu["escala"]:
        primeiro, ultimo = cpu["escala"][0], cpu["escala"][-1]
        cpu["um_nucleo_gflops"] = primeiro["fp"]["valor"]
        cpu["todos_gflops"] = ultimo["fp"]["valor"]
        ganho_fp = ultimo["fp"]["valor"] / primeiro["fp"]["valor"]
        ganho_int = ultimo["inteiro"]["valor"] / primeiro["inteiro"]["valor"]
        # "Núcleos rápidos equivalentes": quantas vezes todos os núcleos juntos
        # rendem o que rende um núcleo rápido sozinho.
        cpu["nucleos_equivalentes"] = round((ganho_fp + ganho_int) / 2, 2)
    return cpu


def medir_banda(nucleo, sistema, memoria, modo):
    if not nucleo:
        return None
    n = sistema["cpu"]["nucleos"]
    livre = memoria.get("disponivel_gib", 4)
    mib = 256 if livre >= 3 else 128
    reps = REPS["banda"]
    banda = {"mib_por_vetor": mib}
    for chave, k, passadas in (("todos", n, 40), ("um_thread", 1, 16)):
        rc, out, _ = executar([nucleo, "banda", str(k), str(mib), str(passadas), str(reps)], timeout=180)
        if rc != 0:
            continue
        try:
            d = json.loads(out)
        except ValueError:
            continue
        banda[chave] = {"threads": k,
                        "leitura": resumo(d.get("leitura_gbs", []), "GB/s"),
                        "copia": resumo(d.get("copia_gbs", []), "GB/s"),
                        "triade": resumo(d.get("triade_gbs", []), "GB/s")}
    return banda


# ---------------------------------------------------------------------------
# GPU
# ---------------------------------------------------------------------------
def medir_gpu(binario, memoria, modo):
    if not binario:
        return None
    livre = memoria.get("disponivel_gib", 4)
    banda_mib = 1024 if livre >= 4 else (512 if livre >= 2 else 256)
    reps = REPS["gpu"]
    rc, out, err = executar([binario, "--banda-mib", str(banda_mib), "--passadas", "16",
                             "--reps", str(reps), "--alvo-ms", "200"], timeout=180)
    try:
        d = json.loads(out)
    except ValueError:
        return {"erro": "saida_invalida", "detalhe": (err or out).strip()[-200:]}
    if "erro" in d:
        return d
    return {
        "nome": d.get("gpu"),
        "memoria_unificada": d.get("memoria_unificada"),
        "limite_memoria_gib": round(d.get("limite_gpu_bytes", 0) / GIB, 2),
        "maior_buffer_gib": round(d.get("maior_buffer_bytes", 0) / GIB, 2),
        "estado_termico": {0: "normal", 1: "morno", 2: "quente", 3: "critico"}.get(d.get("estado_termico")),
        "pouca_energia": d.get("pouca_energia"),
        "calculo_f32": resumo(d.get("calculo_f32_gflops", []), "GFLOPS"),
        "calculo_f16": resumo(d.get("calculo_f16_gflops", []), "GFLOPS"),
        "leitura": resumo(d.get("fluxo_gbs", []), "GB/s"),
        "leitura_mib": d.get("fluxo_mib"),
        "leitura_confere": d.get("fluxo_confere"),
    }


def medir_sustentado(nucleo, binario, sistema, segundos=90, janela=5):
    """CPU em todos os núcleos e GPU ao mesmo tempo, com a vazão de cada janela,
    para ver quanto a velocidade cai quando o Mac esquenta."""
    if not nucleo or not binario:
        return None
    n = sistema["cpu"]["nucleos"]
    try:
        pc = subprocess.Popen([nucleo, "sustentado", str(n), str(segundos), str(janela)],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        pg = subprocess.Popen([binario, "--sustentado", str(segundos), "--janela", str(janela),
                               "--banda-mib", "0", "--reps", "1"],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        # Duas leituras no meio do teste: outro programa pesado que apareça aqui
        # derruba a vazão do mesmo jeito que o calor, e sem a leitura as duas
        # causas se confundem.
        comeco, alheios = time.time(), {}
        for fracao in (0.35, 0.7):
            espera = comeco + segundos * fracao - time.time()
            if espera > 0:
                time.sleep(espera)
            if pc.poll() is not None or pg.poll() is not None:
                break
            leitura = medir_ocupacao(excluir=(pc.pid, pg.pid, os.getpid()))
            if nucleos_ocupados(leitura, sob_carga=True) >= NUCLEOS_OCUPADOS_SOB_CARGA:
                for a in leitura["maiores"]:
                    alheios[a["app"]] = max(alheios.get(a["app"], 0), a["cpu_pct"])
        sc, _ = pc.communicate(timeout=segundos + 60)
        sg, _ = pg.communicate(timeout=segundos + 60)
        dc, dg = json.loads(sc.decode()), json.loads(sg.decode())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None

    # Aqui ficam só as séries. A queda é calculada por estimar.quedas_carga_longa,
    # contra o teste curto da mesma medição.
    return {"segundos": segundos, "janela_s": janela,
            "cpu_gflops": dc.get("gflops", []), "gpu_gflops": dg.get("sustentado_gflops", []),
            "estado_termico_final": {0: "normal", 1: "morno", 2: "quente", 3: "critico"}.get(
                dg.get("estado_termico_final")),
            "outros_programas": [{"app": k, "cpu_pct": v} for k, v in sorted(alheios.items(), key=lambda x: -x[1])]}


# ---------------------------------------------------------------------------
# Disco
# ---------------------------------------------------------------------------
F_NOCACHE = getattr(fcntl, "F_NOCACHE", 48)
F_FULLFSYNC = getattr(fcntl, "F_FULLFSYNC", 51)


def medir_disco(modo, so_espaco=False):
    pasta = os.path.join(CASA, "tmp")
    os.makedirs(pasta, mode=0o700, exist_ok=True)
    st = os.statvfs(pasta)
    total = st.f_blocks * st.f_frsize
    livre = st.f_bavail * st.f_frsize
    d = {"pasta": caminho_curto(pasta), "total_gb": round(total / 1e9, 1),
         "livre_gb": round(livre / 1e9, 1), "ocupado_pct": round(100 * (1 - livre / total), 1)}
    if so_espaco:
        return d
    if livre < 6 * GIB:
        d["aviso"] = "menos de 6 GB livres: o teste de velocidade foi pulado"
        return d
    tamanho = (2 * GIB) if livre >= 40 * GIB else (512 * MIB)
    reps = REPS["disco"]
    bloco = os.urandom(8 * MIB)
    n_blocos = tamanho // len(bloco)
    arquivo = os.path.join(pasta, "teste-disco-%d.bin" % os.getpid())
    escrita, leitura = [], []
    try:
        for _ in range(reps):
            fd = os.open(arquivo, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            try:
                fcntl.fcntl(fd, F_NOCACHE, 1)
                t0 = time.perf_counter()
                for _ in range(n_blocos):
                    visao = memoryview(bloco)
                    while visao:
                        visao = visao[os.write(fd, visao):]
                fcntl.fcntl(fd, F_FULLFSYNC)
                escrita.append(tamanho / 1e6 / (time.perf_counter() - t0))
            finally:
                os.close(fd)
            destino = bytearray(8 * MIB)
            with open(arquivo, "rb", buffering=0) as f:
                fcntl.fcntl(f.fileno(), F_NOCACHE, 1)
                lidos = 0
                t0 = time.perf_counter()
                while True:
                    k = f.readinto(destino)
                    if not k:
                        break
                    lidos += k
                leitura.append(lidos / 1e6 / (time.perf_counter() - t0))
    except OSError as e:
        d["aviso"] = "o teste de velocidade falhou: %s" % e
    finally:
        try:
            os.unlink(arquivo)
        except OSError:
            pass
    d["tamanho_teste_mb"] = tamanho // MIB
    d["escrita"] = resumo(escrita, "MB/s")
    d["leitura"] = resumo(leitura, "MB/s")
    return d


# ---------------------------------------------------------------------------
# Vídeo (ffmpeg)
# ---------------------------------------------------------------------------
def medir_video(modo):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return {"disponivel": False, "motivo": "ffmpeg não instalado"}
    rc, out, _ = executar([ffmpeg, "-hide_banner", "-encoders"], timeout=30)
    codificadores = set(re.findall(r"^\s*V\S*\s+(\S+)", out, re.M)) if rc == 0 else set()
    pasta = os.path.join(CASA, "tmp", "video-%d" % os.getpid())
    os.makedirs(pasta, mode=0o700, exist_ok=True)
    v = {"disponivel": True, "testes": []}
    base = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]
    segundos, fps = 8, 30
    try:
        def gerar(nome, tamanho):
            fonte = os.path.join(pasta, nome)
            entrada = ["-f", "lavfi", "-i", "testsrc2=size=%s:rate=%d,noise=alls=10:allf=t" % (tamanho, fps),
                       "-t", str(segundos), "-pix_fmt", "yuv420p"]
            if "h264_videotoolbox" in codificadores:
                codec = ["-c:v", "h264_videotoolbox", "-b:v", "40M"]
            else:
                codec = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "14"]
            rc, _, err = executar(base + entrada + codec + [fonte], timeout=240)
            return fonte if rc == 0 and os.path.exists(fonte) else None

        # No HEVC, o macOS escolhe sozinho entre priorizar velocidade ou qualidade e
        # muda de escolha entre uma medição e outra (215, 260 e 326 quadros/s na mesma
        # máquina, sem nenhuma mudança). Fixar a opção deixa o teste repetível e mede
        # as duas escolhas. No H.264 a opção não altera a velocidade.
        rc, out, _ = executar([ffmpeg, "-hide_banner", "-h", "encoder=hevc_videotoolbox"], timeout=30)
        tem_prioridade = rc == 0 and "prio_speed" in out
        hevc = ["-c:v", "hevc_videotoolbox", "-b:v", "6M", "-tag:v", "hvc1"]
        qualidade = ["-prio_speed", "0"] if tem_prioridade else []
        planos = [
            ("h264_hardware", "1080x1920", ["-c:v", "h264_videotoolbox", "-b:v", "8M"], "h264_videotoolbox"),
        ]
        if modo != "rapido":
            planos.append(("hevc_hardware", "1080x1920", hevc + qualidade, "hevc_videotoolbox"))
            if tem_prioridade:
                planos.append(("hevc_hardware_veloz", "1080x1920", hevc + ["-prio_speed", "1"], "hevc_videotoolbox"))
            planos.append(("h264_software_medium", "1080x1920", ["-c:v", "libx264", "-preset", "medium", "-crf", "20"], "libx264"))
        if modo == "completo":
            planos += [
                ("h264_software_veryfast", "1080x1920", ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"], "libx264"),
                ("hevc_software_medium", "1080x1920", ["-c:v", "libx265", "-preset", "medium", "-crf", "24",
                                                         "-tag:v", "hvc1", "-x265-params", "log-level=error"], "libx265"),
                ("prores_hardware", "1080x1920", ["-c:v", "prores_videotoolbox", "-profile:v", "hq"], "prores_videotoolbox"),
                ("hevc_hardware_4k", "3840x2160", ["-c:v", "hevc_videotoolbox", "-b:v", "20M", "-tag:v", "hvc1"] + qualidade, "hevc_videotoolbox"),
                ("h264_software_medium_4k", "3840x2160", ["-c:v", "libx264", "-preset", "medium", "-crf", "20"], "libx264"),
            ]
        fontes = {}
        for nome, tamanho, args, codec in planos:
            reps = REPS["video_hardware"] if "videotoolbox" in codec else REPS["video_software"]
            if codec not in codificadores:
                continue
            if tamanho not in fontes:
                fontes[tamanho] = gerar("fonte-%s.mp4" % tamanho, tamanho)
            fonte = fontes[tamanho]
            if not fonte:
                continue
            ext = ".mov" if codec.startswith("prores") else ".mp4"
            saida = os.path.join(pasta, "saida" + ext)
            amostras = []
            for _ in range(reps):
                t0 = time.perf_counter()
                rc, _, err = executar(base + ["-i", fonte, "-an"] + args + [saida], timeout=600)
                dt = time.perf_counter() - t0
                if rc == 0 and os.path.exists(saida) and os.path.getsize(saida) > 0:
                    amostras.append(segundos * fps / dt)
            if amostras:
                r = resumo(amostras, "quadros/s")
                v["testes"].append({"nome": nome, "tamanho": tamanho, "fps_fonte": fps,
                                    "quadros": segundos * fps, "velocidade": r,
                                    "vezes_tempo_real": round(r["valor"] / fps, 2)})
    finally:
        shutil.rmtree(pasta, ignore_errors=True)
    return v


# ---------------------------------------------------------------------------
# Rede (só com --rede)
# ---------------------------------------------------------------------------
def medir_rede():
    ferramenta = shutil.which("networkQuality")
    if not ferramenta:
        return {"disponivel": False, "motivo": "networkQuality não existe neste macOS"}
    rc, out, err = executar([ferramenta, "-c", "-M", "12"], timeout=90)
    try:
        d = json.loads(out)
    except ValueError:
        return {"disponivel": False, "motivo": (err or "sem resposta").strip()[-160:]}
    return {"disponivel": True,
            "download_mbps": round(d.get("dl_throughput", 0) / 1e6, 1),
            "upload_mbps": round(d.get("ul_throughput", 0) / 1e6, 1),
            "latencia_ms": round(d.get("base_rtt", 0), 1) if d.get("base_rtt") else None}


# ---------------------------------------------------------------------------
# Ferramentas e aplicativos
# ---------------------------------------------------------------------------
COMANDOS = ["ollama", "lms", "llama-server", "mlx_lm.generate", "uv", "brew", "ffmpeg", "node",
            "git", "docker", "whisper-cli", "claude"]
APLICATIVOS = {
    "Ollama": ["Ollama.app"], "LM Studio": ["LM Studio.app"], "Draw Things": ["Draw Things.app"],
    "DaVinci Resolve": ["DaVinci Resolve/DaVinci Resolve.app", "DaVinci Resolve.app"],
    "Adobe Premiere Pro": ["Adobe Premiere Pro*/Adobe Premiere Pro*.app"],
    "Adobe After Effects": ["Adobe After Effects*/Adobe After Effects*.app"],
    "Adobe Photoshop": ["Adobe Photoshop*/Adobe Photoshop*.app"],
    "Adobe Illustrator": ["Adobe Illustrator*/Adobe Illustrator*.app"],
    "Final Cut Pro": ["Final Cut Pro.app"], "CapCut": ["CapCut.app"], "Figma": ["Figma.app"],
    "Blender": ["Blender.app"], "Xcode": ["Xcode.app"], "Docker": ["Docker.app"],
    "Visual Studio Code": ["Visual Studio Code.app"], "Claude": ["Claude.app"],
    "Claude Science": ["Claude Science.app"], "T3 Code": ["T3 Code*.app"],
}


def medir_ferramentas():
    comandos = {c: bool(shutil.which(c)) for c in COMANDOS}
    apps = []
    for nome, padroes in APLICATIVOS.items():
        for raiz in ("/Applications", os.path.expanduser("~/Applications")):
            if any(glob.glob(os.path.join(raiz, p)) for p in padroes):
                apps.append(nome)
                break
    return {"comandos": comandos, "aplicativos": sorted(apps),
            "ferramentas_dev": tem_ferramentas_dev()}


# ---------------------------------------------------------------------------
# Modelos de IA instalados (opcional)
# ---------------------------------------------------------------------------
def medir_ia(memoria, gpu, opcoes):
    """Mede a velocidade real dos modelos de linguagem e de transcrição que já
    estão no computador. Não baixa nada."""
    try:
        import ia_local
    except ImportError as e:
        return {"erro": "ia_local.py não encontrado: %s" % e}
    # Só carrega modelos que cabem com folga na memória disponível agora.
    limite = max(1.0, (memoria.get("disponivel_gib") or 4) - 3.0) * GIB / 1e9
    if gpu and gpu.get("limite_memoria_gib"):
        limite = min(limite, gpu["limite_memoria_gib"] * GIB / 1e9 - 1.0)
    r = ia_local.medir(python=opcoes.get("python"), pasta_modelos=opcoes.get("pasta_modelos"),
                       modelo=opcoes.get("modelo"), tokens_prompt=opcoes.get("tokens_prompt", 2000),
                       tokens_saida=opcoes.get("tokens_saida", 200), reps=opcoes.get("reps", 3),
                       limite_gb=opcoes.get("limite_gb", round(limite, 1)),
                       max_modelos=opcoes.get("max_modelos", 3))
    encurtar_caminhos_ia((r or {}).get("detectado"))
    return r


def encurtar_caminhos_ia(detectado):
    """Os caminhos gravados ficam sem a pasta pessoal, para o arquivo poder ser compartilhado."""
    for programa in (detectado or {}).values():
        if not isinstance(programa, dict):
            continue
        if isinstance(programa.get("python"), str):
            programa["python"] = caminho_curto(programa["python"])
        for m in programa.get("modelos") or []:
            if isinstance(m, dict) and isinstance(m.get("caminho"), str):
                m["caminho"] = caminho_curto(m["caminho"])
    return detectado


def detectar_ia(opcoes):
    """Só lista os programas e modelos de IA que já estão no computador, sem
    carregar nenhum (cerca de um segundo). É o que fica gravado quando a etapa
    de IA não roda (análise rápida ou --ia nao), para a recomendação não
    mandar instalar o que já está instalado."""
    try:
        import ia_local
        achado = ia_local.detectar(opcoes.get("python"), opcoes.get("pasta_modelos"))
    except Exception:  # a lista é um extra; sem ela a análise segue como antes
        return None
    return {"so_detectado": True, "detectado": encurtar_caminhos_ia(achado)}


# ---------------------------------------------------------------------------
# Orquestração
# ---------------------------------------------------------------------------
def previsao_segundos(modo="padrao", rede=False, ia=False, etapas=None):
    """Quanto tempo a medição deve levar, para avisar a pessoa antes de começar."""
    etapas = list(etapas or ETAPAS_POR_MODO[modo])
    if rede and "rede" not in etapas:
        etapas.append("rede")
    if ia and "ia" not in etapas:
        etapas.append("ia")
    return sum(DURACAO[modo].get(e, 0) for e in etapas)


def medir(modo="padrao", rede=False, etapas=None, rotulo=None, progresso=True, ia=False, opcoes_ia=None):
    escolhidas = list(etapas or ETAPAS_POR_MODO[modo])
    if rede and "rede" not in escolhidas:
        escolhidas.append("rede")
    if ia and "ia" not in escolhidas:
        escolhidas.append("ia")
    # A energia muda todos os outros números; por isso ela entra sempre.
    for obrigatoria in ("energia", "sistema"):
        if obrigatoria not in escolhidas:
            escolhidas.insert(0, obrigatoria)
    etapas = [e for e in ETAPAS_TODAS if e in escolhidas]
    previsto = sum(DURACAO[modo].get(e, 0) for e in etapas)
    inicio = time.time()
    resultado = {
        "esquema": ESQUEMA,
        "quando": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "modo": modo, "rotulo": rotulo, "avisos": [],
    }

    def passo(indice, nome, descricao):
        if progresso:
            falta = sum(DURACAO[modo].get(e, 0) for e in etapas[indice:])
            aviso("[%d/%d] %s (faltam cerca de %d s)" % (indice + 1, len(etapas), descricao, falta))

    descricoes = {
        "sistema": "Identificando o computador", "energia": "Lendo energia e temperatura",
        "memoria": "Lendo o uso de memória", "ocupacao": "Vendo o que já está usando a CPU",
        "cpu": "Medindo a CPU", "ia": "Medindo os modelos de IA instalados",
        "banda": "Medindo a velocidade da memória", "gpu": "Medindo a GPU (Metal)",
        "disco": "Medindo o disco", "video": "Medindo a exportação de vídeo",
        "sustentado": "Medindo a queda por aquecimento", "rede": "Medindo a rede",
        "ferramentas": "Listando ferramentas instaladas e conferindo a CPU de novo",
    }
    if progresso:
        aviso("Análise em modo %s: cerca de %d segundos." % (modo, previsto))

    sistema = medir_sistema()
    resultado["sistema"] = sistema
    memoria = medir_memoria(sistema["memoria_bytes"], com_apps=False)

    nucleo = gpu_bin = None
    if any(e in etapas for e in ("cpu", "banda", "gpu", "sustentado")):
        nucleo, motivo = compilar("nucleo.c", ["-O3"])
        if not nucleo:
            resultado["avisos"].append("Medição reduzida da CPU e da memória: " + motivo)
        gpu_bin, motivo = compilar("gpu_metal.m", ["-O2", "-fobjc-arc", "-framework", "Metal",
                                                    "-framework", "Foundation"])
        if not gpu_bin:
            resultado["avisos"].append("A GPU foi identificada, mas não medida: " + motivo)

    for i, etapa in enumerate(etapas):
        passo(i, etapa, descricoes[etapa])
        if etapa == "sistema":
            continue
        if etapa == "energia":
            resultado["energia"] = medir_energia()
        elif etapa == "memoria":
            memoria = medir_memoria(sistema["memoria_bytes"])
            resultado["memoria"] = memoria
        elif etapa == "ocupacao":
            resultado["ocupacao"] = medir_ocupacao()
        elif etapa == "cpu":
            resultado["cpu"] = medir_cpu(nucleo, sistema, modo)
        elif etapa == "ia":
            resultado["ia"] = medir_ia(memoria, resultado.get("gpu"), opcoes_ia or {})
        elif etapa == "banda":
            resultado["banda"] = medir_banda(nucleo, sistema, memoria, modo)
        elif etapa == "gpu":
            resultado["gpu"] = medir_gpu(gpu_bin, memoria, modo)
        elif etapa == "disco":
            resultado["disco"] = medir_disco(modo)
        elif etapa == "video":
            resultado["video"] = medir_video(modo)
        elif etapa == "sustentado":
            resultado["sustentado"] = medir_sustentado(nucleo, gpu_bin, sistema)
        elif etapa == "rede":
            resultado["rede"] = medir_rede()
        elif etapa == "ferramentas":
            resultado["ferramentas"] = medir_ferramentas()
            if "ia" not in etapas:
                so_lista = detectar_ia(opcoes_ia or {})
                if so_lista:
                    resultado["ia"] = so_lista

    if "disco" not in resultado:
        resultado["disco"] = medir_disco(modo, so_espaco=True)
    ocupacao = resultado.get("ocupacao") or {}
    # Segunda leitura, depois dos testes: pega o trabalho pesado que entrou no meio.
    if ocupacao and any(e in etapas for e in ("cpu", "banda", "gpu", "video", "sustentado", "ia")):
        resultado["ocupacao_fim"] = medir_ocupacao()
    fim = resultado.get("ocupacao_fim") or {}
    disputa = concorrencia(ocupacao, fim, [a["app"] for a in (resultado.get("sustentado") or {}).get("outros_programas") or []])
    resultado["concorrencia"] = disputa

    def virgula(x):
        return ("%.1f" % x).replace(".", ",")

    if disputa["no_inicio"]:
        quem = ", ".join(disputa["programas_no_inicio"])
        resultado["avisos"].append(
            "Outros programas ocupavam o equivalente a %s núcleos do processador quando a medição começou%s. "
            "As velocidades medidas são um piso, não o teto." %
            (virgula(disputa["nucleos_no_inicio"]), (" (" + quem + ")") if quem else ""))
    elif disputa["no_fim"]:
        quem = ", ".join(disputa["programas_no_fim"])
        resultado["avisos"].append(
            "Um trabalho de outro programa%s entrou no meio da medição e ainda ocupava o equivalente a %s núcleos "
            "do processador no fim. Parte dos testes disputou o processador com ele: as velocidades medidas são um "
            "piso, não o teto. Para números limpos, meça de novo quando ele terminar." %
            ((" (" + quem + ")") if quem else "", virgula(disputa["nucleos_no_fim"])))
    elif disputa["na_carga_longa"]:
        resultado["avisos"].append(
            "Durante o teste de carga longa, outro programa usou o processador (%s). "
            "A queda medida nesse teste mistura aquecimento com disputa pelo processador." %
            ", ".join(disputa["programas_na_carga_longa"]))
    video_em_uso = [a["app"] for a in (ocupacao.get("maiores") or []) + (fim.get("maiores") or [])
                    if "vídeo (sistema)" in a["app"]]
    if video_em_uso and "video" in resultado:
        resultado["avisos"].append(
            "Outro programa estava codificando ou tocando vídeo durante a medição. "
            "O teste de exportação pelo chip de vídeo pode ter saído mais lento do que o normal.")
    energia = resultado.get("energia") or {}
    if energia.get("modo_agora") == "pouca_energia":
        resultado["avisos"].append(
            "O Mac estava em Pouca Energia durante a medição. Nesse modo a CPU e a GPU rendem bem menos; "
            "os números valem para esse modo, não para o Mac na tomada.")
    resultado["duracao_s"] = round(time.time() - inicio, 1)
    if progresso:
        aviso("Medição concluída em %.0f segundos." % resultado["duracao_s"])
    return resultado


def principal():
    ap = argparse.ArgumentParser(description="Mede os componentes do Mac (skill calibrar-mac).")
    ap.add_argument("--modo", choices=["rapido", "padrao", "completo"], default="padrao")
    ap.add_argument("--rede", action="store_true", help="mede também a rede (usa a internet)")
    ap.add_argument("--ia", action="store_true",
                    help="mede também os modelos de IA que já estão instalados (não baixa nada)")
    ap.add_argument("--python-ia", help="Python que tem o mlx-lm instalado")
    ap.add_argument("--pasta-modelos", help="pasta extra com modelos MLX")
    ap.add_argument("--etapas", help="lista separada por vírgula: " + ",".join(ETAPAS_TODAS))
    ap.add_argument("--rotulo", help="texto livre gravado junto (ex.: antes, depois)")
    ap.add_argument("--saida", help="arquivo JSON de saída (padrão: stdout)")
    ap.add_argument("--quieto", action="store_true", help="não mostra o progresso")
    a = ap.parse_args()
    if sys.platform != "darwin":
        aviso("Esta skill só mede computadores com macOS.")
        return 2
    etapas = None
    if a.etapas:
        etapas = [e.strip() for e in a.etapas.split(",") if e.strip()]
        invalidas = [e for e in etapas if e not in ETAPAS_TODAS]
        if invalidas:
            aviso("Etapas desconhecidas: " + ", ".join(invalidas))
            return 2
        if "sistema" not in etapas:
            etapas.insert(0, "sistema")
    sys.path.insert(0, PASTA_SCRIPTS)
    r = medir(a.modo, a.rede or (etapas is not None and "rede" in etapas), etapas, a.rotulo,
              progresso=not a.quieto, ia=a.ia or (etapas is not None and "ia" in etapas),
              opcoes_ia={"python": a.python_ia, "pasta_modelos": a.pasta_modelos})
    texto = json.dumps(r, ensure_ascii=False, indent=2)
    if a.saida:
        os.makedirs(os.path.dirname(os.path.abspath(a.saida)), exist_ok=True)
        with open(a.saida, "w", encoding="utf-8") as f:
            f.write(texto + "\n")
    else:
        print(texto)
    return 0


if __name__ == "__main__":
    sys.exit(principal())
