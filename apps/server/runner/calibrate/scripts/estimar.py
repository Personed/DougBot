#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""estimar.py — transforma o que foi medido em previsão de tempo.

Três tipos de número saem daqui, e cada um leva a etiqueta de onde veio:
  medido     conta direta com uma velocidade medida nesta máquina, nesta execução
  estimado   calculado a partir do que foi medido aqui, com um modelo calibrado
             numa máquina de referência (dados/calibracao.json)
  publicado  número publicado por terceiros (dados/referencias.json), ajustado
             pela diferença entre esta máquina e a de referência

As fórmulas e a calibração estão explicadas em docs/METODO.md.
Só biblioteca padrão; funciona a partir do Python 3.9.
"""

import json
import math
import os
import re

GB = 1e9
GIB = 1024 ** 3
MIB = 1024 ** 2
NIVEIS = ["leve", "equilibrado", "desempenho", "maximo"]
NOME_NIVEL = {"leve": "Leve", "equilibrado": "Equilibrado", "desempenho": "Desempenho", "maximo": "Máximo"}
NOME_MODO = {"automatico": "Automático", "pouca_energia": "Pouca Energia", "alto_desempenho": "Alto Desempenho"}


def carregar_json(caminho):
    with open(caminho, "r", encoding="utf-8") as f:
        return json.load(f)


def carregar_dados(pasta_dados):
    return (carregar_json(os.path.join(pasta_dados, "referencias.json")),
            carregar_json(os.path.join(pasta_dados, "areas.json")),
            carregar_json(os.path.join(pasta_dados, "calibracao.json")))


def _valor(resumo, campo="valor"):
    """Lê um resumo de repetições do medir.py ({valor, melhor, ...})."""
    if isinstance(resumo, dict):
        return resumo.get(campo) if resumo.get(campo) is not None else resumo.get("valor")
    return None


def versao_tupla(texto):
    partes = []
    for p in str(texto or "0").split("."):
        try:
            partes.append(int(p))
        except ValueError:
            partes.append(0)
    return tuple(partes)


def geracao_do_chip(chip):
    """5 para 'Apple M5 Pro'; 0 quando o nome não é de um chip da série M."""
    m = re.match(r"Apple M(\d+)", chip or "")
    return int(m.group(1)) if m else 0


def papeis_cpu(nucleos, rapidos):
    """Os pontos da curva da CPU têm nome, para comparar máquinas com números de
    núcleos diferentes: um, dois, rapidos, meio e todos."""
    papeis = {1: "um", 2: "dois"}
    papeis.setdefault(rapidos, "rapidos")
    papeis.setdefault((nucleos + rapidos + 1) // 2, "meio")
    papeis.setdefault(nucleos, "todos")
    return papeis


# ---------------------------------------------------------------------------
# Carga longa: quanto o Mac perde de velocidade depois de esquentar
# ---------------------------------------------------------------------------
def quedas_carga_longa(medicao):
    """Queda de velocidade no teste de carga longa da análise completa (processador
    em todos os núcleos e GPU ao mesmo tempo), contra o teste curto da mesma medição.

    Ponto de partida: a maior velocidade vista com o Mac frio, entre o teste curto
    e as duas primeiras janelas do teste longo. Ponto de chegada: a média das
    últimas janelas. Contada assim, a queda não muda se o teste longo começou com
    o Mac já morno. Devolve {cpu, gpu, patamar_cpu, partida_cpu, patamar_gpu,
    partida_gpu}, com None onde não há série."""
    sus = medicao.get("sustentado") or {}

    def queda(serie, curto):
        serie = [v for v in (serie or []) if v]
        if len(serie) < 4:
            return None, None, None
        fim = serie[-4:] if len(serie) >= 8 else serie[-2:]
        patamar = sum(fim) / float(len(fim))
        partida = max([curto or 0.0] + serie[:2])
        if partida <= 0:
            return None, None, None
        return round(max(0.0, 1.0 - patamar / partida), 3), round(patamar, 1), round(partida, 1)

    nucleos = ((medicao.get("sistema") or {}).get("cpu") or {}).get("nucleos")
    curto_cpu = None
    for p in (medicao.get("cpu") or {}).get("escala", []):
        if p.get("threads") == nucleos:
            curto_cpu = _valor(p.get("fp"))
    curto_gpu = _valor((medicao.get("gpu") or {}).get("calculo_f32"))
    qc, patamar_c, partida_c = queda(sus.get("cpu_gflops"), curto_cpu)
    qg, patamar_g, partida_g = queda(sus.get("gpu_gflops"), curto_gpu)
    return {"cpu": qc, "gpu": qg, "patamar_cpu": patamar_c, "partida_cpu": partida_c,
            "patamar_gpu": patamar_g, "partida_gpu": partida_g}


def mesmo_modelo_termico(maq, calibracao):
    """O Mac tem o chip e o tamanho da máquina em que a queda por calor foi medida,
    e está no mesmo modo de energia? O tamanho importa: o de 16 polegadas esfria melhor."""
    r, c = calibracao["maquina_de_referencia"], calibracao["carga_longa"]
    return bool(maq.chip == r["chip"] and maq.nucleos == r["nucleos"] and maq.nucleos_gpu == r["gpu_nucleos"]
                and maq.tela_polegadas and abs(maq.tela_polegadas - c["tela_polegadas"]) < 0.5
                and maq.modo_energia == "alto_desempenho" and not maq.na_bateria)


def queda_longa(maq, calibracao):
    """Queda do processador no fim do teste de 90 segundos, com a GPU também
    ocupada (o pior caso), e de onde ela veio. Devolve (queda, fonte):
      "medida"      a análise completa mediu neste Mac, sem outro programa na disputa
      "referencia"  o Mac é do mesmo modelo da máquina de referência, no mesmo modo de energia
      (None, None)  não se sabe; a previsão fica sem o ajuste e diz isso."""
    if maq.queda_cpu is not None and not maq.carga_longa_disputada:
        return maq.queda_cpu, "medida"
    if mesmo_modelo_termico(maq, calibracao):
        return calibracao["carga_longa"]["queda_cpu_com_gpu"], "referencia"
    return None, None


def queda_de_um_lote(queda_conjunta, k, maq, calibracao, qual="central"):
    """Queda do processador num lote longo de trabalhos de um núcleo, com k deles ao
    mesmo tempo. Sai da queda do teste de 90 segundos pelas proporções medidas na
    máquina de referência (calibracao.json, carga_longa.lote):
      "central"  entre um lote de compactação e o teste de cálculo em regime
      "piso"     o lote de compactação, o trabalho que menos esquentou
      "teto"     a própria queda do teste, com a GPU também ocupada
    Nos três casos a perda encolhe com menos núcleos em uso (com um só, não há perda)."""
    c = calibracao["carga_longa"]
    lote = c["lote"]
    tabela = {int(x): v for x, v in lote["forma"].items()}
    n_ref = max(tabela)
    pontos = [(0.0, 0.0)] + sorted(((x - 1) / float(n_ref - 1), v) for x, v in tabela.items())
    x = min(1.0, max(0.0, (k - 1) / float(max(maq.nucleos - 1, 1))))
    forma = pontos[-1][1]
    for (x0, y0), (x1, y1) in zip(pontos, pontos[1:]):
        if x <= x1:
            forma = y0 + (y1 - y0) * (x - x0) / (x1 - x0)
            break
    proporcao = 1.0 if qual == "teto" else lote[qual] / c["queda_cpu_com_gpu"]
    return queda_conjunta * proporcao * forma


def tempo_com_aquecimento(t0, queda, aquecimento_s):
    """Duração de um trabalho que levaria t0 segundos na velocidade do teste curto,
    quando a velocidade cai em linha reta até (1 - queda) nos primeiros
    'aquecimento_s' segundos e fica nesse patamar."""
    if not queda or queda <= 0 or not t0 or t0 <= 0:
        return t0
    queda = min(queda, 0.9)
    feito_no_aquecimento = aquecimento_s * (1.0 - queda / 2.0)
    if t0 >= feito_no_aquecimento:
        return aquecimento_s + (t0 - feito_no_aquecimento) / (1.0 - queda)
    return aquecimento_s / queda * (1.0 - math.sqrt(1.0 - 2.0 * queda * t0 / aquecimento_s))


# ---------------------------------------------------------------------------
# A máquina, do jeito que o estimador precisa dela
# ---------------------------------------------------------------------------
class Maquina(object):
    def __init__(self, medicao, referencias, calibracao):
        self.medicao = medicao
        self.calib = calibracao
        s = medicao.get("sistema") or {}
        self.sistema = s
        self.chip = s.get("chip") or "desconhecido"
        self.apple_silicon = bool(s.get("apple_silicon"))
        self.macos = s.get("macos") or "0"
        self.ram_bytes = s.get("memoria_bytes") or 0
        cpu = s.get("cpu") or {}
        self.nucleos = cpu.get("nucleos") or 1
        self.nucleos_rapidos = cpu.get("nucleos_rapidos") or self.nucleos
        self.nucleos_gpu = (s.get("gpu") or {}).get("nucleos")
        self.tela_polegadas = (s.get("tela") or {}).get("polegadas")

        e = medicao.get("energia") or {}
        self.energia = e
        self.tem_bateria = bool(e.get("tem_bateria"))
        self.na_bateria = e.get("fonte") == "bateria"
        self.modo_energia = e.get("modo_agora") or "automatico"
        self.pouca_energia = self.modo_energia == "pouca_energia"
        self.regime = "bateria_pouca_energia" if self.pouca_energia else "tomada_alto_desempenho"

        m = medicao.get("memoria") or {}
        self.memoria = m
        self.disponivel_bytes = int((m.get("disponivel_gib") or 0) * GIB)
        self.pressao = m.get("pressao") or "desconhecida"
        ag = calibracao["agentes"]
        self.gib_por_agente = ((m.get("gib_por_agente_claude") or ag["gib_por_agente_padrao"])
                               + ag["gib_de_ferramentas_por_agente"])

        self.ref = calibracao["referencia"]["tomada_alto_desempenho"]
        self.ref_regime = calibracao["referencia"].get(self.regime) or self.ref
        self.razao = calibracao["razao_pouca_energia"]

        g = medicao.get("gpu") or {}
        self.gpu = g
        limite = g.get("limite_memoria_gib")
        self.limite_gpu_bytes = int(limite * GIB) if limite else int(self.ram_bytes * calibracao["limite_gpu"]["fracao_padrao"])
        self.limite_gpu_medido = bool(limite)
        nominal = (referencias.get("banda_nominal_gbs") or {}).get(self.chip)
        self.banda_nominal = nominal if isinstance(nominal, (int, float)) else None
        if g.get("leitura"):
            self.banda_gpu = _valor(g["leitura"])
            self.origem_banda = "medido"
            # Em Pouca Energia a leitura da GPU quase não cai, mas a geração de texto cai.
            # O modelo foi calibrado na tomada: leva-se a banda para a tomada e aplica-se
            # depois a queda medida da geração.
            self.banda_modelo = self.banda_gpu / self.razao["gpu_leitura"] if self.pouca_energia else self.banda_gpu
        elif self.banda_nominal:
            self.banda_gpu = self.banda_nominal * calibracao["geracao"]["fracao_da_banda_nominal"]
            self.banda_modelo = self.banda_gpu
            self.origem_banda = "estimado"
        else:
            self.banda_gpu = self.banda_modelo = None
            self.origem_banda = None
        self.calculo_f16 = _valor(g.get("calculo_f16"))
        self.calculo_f32 = _valor(g.get("calculo_f32"))
        # Quantas vezes esta GPU calcula mais (ou menos) que a de referência no mesmo regime de energia.
        if self.calculo_f16 and self.ref_regime.get("gpu_calculo_f16"):
            self.fator_calculo = self.calculo_f16 / self.ref_regime["gpu_calculo_f16"]
        else:
            self.fator_calculo = None
        a = referencias.get("aceleradores_neurais") or {}
        # Os aceleradores neurais da GPU chegaram com o M5; supõe-se que os chips seguintes os mantêm.
        self.aceleradores = (geracao_do_chip(self.chip) >= 5
                             and versao_tupla(self.macos) >= versao_tupla(a.get("macos_minimo", "26.2")))

        c = medicao.get("cpu") or {}
        self.escala = [(p["threads"], _valor(p.get("inteiro")), _valor(p.get("fp"))) for p in c.get("escala", [])]
        self.nucleos_equivalentes = c.get("nucleos_equivalentes")
        comp = c.get("compactacao") or {}
        self.zlib_um = _valor(comp.get("um_thread"))
        self.zlib_todos = _valor(comp.get("todos"))

        d = medicao.get("disco") or {}
        self.disco = d
        self.disco_escrita = _valor(d.get("escrita"))
        self.disco_leitura = _valor(d.get("leitura"))
        self.disco_livre_gb = d.get("livre_gb")

        self.video = {}
        for t in (medicao.get("video") or {}).get("testes", []):
            self.video[t["nome"]] = t
        r = medicao.get("rede") or {}
        self.rede = r if r.get("disponivel") else None
        self.ia = medicao.get("ia") or {}
        # Quando a etapa de IA não roda (análise rápida), fica só a lista do que está instalado.
        self.ia_medida = bool(self.ia) and not self.ia.get("so_detectado")
        self.ferramentas = medicao.get("ferramentas") or {}
        self.conferencia = None  # preenchido por conferencia_local()
        # Carga longa: só existe na medição completa.
        self.carga_longa = quedas_carga_longa(medicao)
        self.queda_cpu = self.carga_longa["cpu"]   # processador, com a GPU também ocupada
        self.queda_gpu = self.carga_longa["gpu"]
        self.carga_longa_disputada = bool((medicao.get("sustentado") or {}).get("outros_programas")
                                          or (medicao.get("concorrencia") or {}).get("na_carga_longa"))

    def cpu_por_papel(self, campo=1):
        """{papel: valor} da curva medida; campo 1 = inteiros, 2 = ponto flutuante."""
        papeis = papeis_cpu(self.nucleos, self.nucleos_rapidos)
        return {papeis[p[0]]: p[campo] for p in self.escala if p[0] in papeis and p[campo]}

    def nucleos_medidos(self):
        """Até quantos núcleos juntos a curva do processador foi medida. A análise
        rápida para antes do total; daí em diante ganho_paralelo prolonga a curva."""
        pontos = [t for t, v, _ in self.escala if v]
        return max(pontos) if pontos else 0

    def ganho_paralelo(self, k):
        """Quantas vezes k trabalhos em paralelo rendem o que rende 1, pela curva medida."""
        pontos = [(t, v) for t, v, _ in self.escala if v]
        k = max(1, min(int(k), self.nucleos))
        if not pontos:
            return float(min(k, self.nucleos_rapidos)) + 0.6 * max(0, k - self.nucleos_rapidos)
        base = pontos[0][1] / pontos[0][0]
        anterior = (0, 0.0)
        for t, v in pontos:
            if k <= t:
                x0, y0 = anterior
                return (y0 + (v - y0) * (k - x0) / float(t - x0)) / base
            anterior = (t, v)
        # Além do último ponto medido: segue a inclinação do último trecho.
        if len(pontos) >= 2:
            (x0, y0), (x1, y1) = pontos[-2], pontos[-1]
            return (y1 + (y1 - y0) / float(x1 - x0) * (k - x1)) / base
        return pontos[-1][1] / base

    def velocidade_video(self, teste):
        """Quadros por segundo de um teste de exportação. Devolve (fps, fps_fonte, origem).
        Quando o teste não foi medido (medição rápida), estima a partir do teste
        H.264 pelo chip e da proporção entre os dois na máquina de referência."""
        t = self.video.get(teste)
        if t:
            return _valor(t["velocidade"]), t.get("fps_fonte", 30), "medido"
        ref_v = self.ref.get("video") or {}
        base = self.video.get("h264_hardware")
        if not base or teste not in ref_v or not ref_v.get("h264_hardware"):
            return None, 30, None
        proporcao = ref_v[teste] / ref_v["h264_hardware"]
        fps = _valor(base["velocidade"]) * proporcao
        if "software" in teste:
            # Exportação por software depende da CPU, não do chip de vídeo.
            medidos, ref_cpu = self.cpu_por_papel(), self.ref.get("cpu_int") or {}
            comuns = [p for p in ("todos", "meio", "rapidos") if p in medidos and p in ref_cpu]
            if not comuns:
                return None, 30, None
            fps = ref_v[teste] * medidos[comuns[0]] / ref_cpu[comuns[0]]
        return fps, base.get("fps_fonte", 30), "estimado"


# ---------------------------------------------------------------------------
# Memória de um modelo de linguagem
# ---------------------------------------------------------------------------
def fator_kv(referencias, bits):
    return (referencias["kv_cache"]["fator"]).get(str(bits), 1.0)


def kv_bytes(modelo, contexto_tokens, bits, referencias):
    return contexto_tokens * (modelo.get("kv_kib_por_token") or 128) * 1024 * fator_kv(referencias, bits)


def memoria_modelo_bytes(modelo, contexto_tokens, bits, referencias, calibracao):
    """Pesos + cache de atenção do contexto inteiro + folga do programa que roda o
    modelo. Conferido contra o pico de memória medido em 12 configurações: com a
    folga de 0,76 GB a conta nunca ficou abaixo do medido."""
    return (modelo["pesos_gb"] * GB + kv_bytes(modelo, contexto_tokens, bits, referencias)
            + calibracao["memoria_modelo"]["folga_gb"] * GB)


# ---------------------------------------------------------------------------
# Velocidade de um modelo de linguagem
# ---------------------------------------------------------------------------
def medicao_do_modelo(maq, modelo):
    """Procura uma medição feita nesta máquina para este modelo do catálogo."""
    apelidos = [a.lower() for a in modelo.get("apelidos", [])]
    if not apelidos:
        return None
    for m in (maq.ia.get("medicoes") or []):
        if m.get("erro") or not m.get("decode_tps"):
            continue
        nome = (m.get("modelo") or "").lower()
        tamanho = m.get("tamanho_gb")
        mesmo_tamanho = (not tamanho) or abs(tamanho - modelo["pesos_gb"]) <= 0.25 * modelo["pesos_gb"]
        if mesmo_tamanho and any(a in nome for a in apelidos):
            return m
    return None


def _contexto_da_medicao(real):
    """Tokens no contexto, em média, enquanto a medição gerava texto."""
    gerados = None
    for r in (real.get("repeticoes") or []):
        if isinstance(r, dict) and r.get("tokens"):
            gerados = r["tokens"]
            break
    return (real.get("prompt_tokens") or 2000) + (gerados or 200) / 2.0


def _soma_erros(a, b):
    """Junta duas faixas de erro independentes (soma em quadratura de cada lado)."""
    return [-math.hypot(a[0], b[0]), math.hypot(a[1], b[1])]


def _tempo_token_base(modelo, contexto_tokens, maq, referencias, calibracao):
    """Tempo para gerar um token, em ms, na tomada, pelo modelo calibrado: a cada
    token o programa lê todos os pesos ativos e todo o cache de atenção. O tempo é
    essa leitura na banda efetiva da GPU, com um piso fixo por token.
    O cache entra sempre com o tamanho de 16 bits: o ganho de velocidade com o
    cache em 8 bits não foi medido, e a skill não conta com ele."""
    g = calibracao["geracao"]
    ativos_gb = modelo.get("ativos_gb") or modelo["pesos_gb"]
    kv_gb = kv_bytes(modelo, contexto_tokens, 16, referencias) / GB
    banda = maq.banda_modelo * g["banda_efetiva_gbs"] / g["banda_de_calibracao_gbs"]
    leitura_ms = (ativos_gb + g["custo_kv"] * kv_gb) * 1000.0 / banda
    if modelo.get("tipo") == "moe":
        leitura_ms /= g["fator_moe_velocidade"]
    return max(g["piso_ms"], leitura_ms)


def _largura_atencao(modelo):
    """camadas x cabeças x dimensão da cabeça, em relação ao Qwen3 0.6B."""
    largura = modelo.get("atencao_rel")
    if largura is None:
        # Sem a arquitetura: sai do tamanho do cache por token, supondo 2 cabeças de
        # consulta para cada cabeça guardada no cache.
        largura = (modelo.get("kv_kib_por_token") or 128) / 112.0
    return largura


def _ms_prompt(modelo, n_tokens, lp):
    """Milissegundos para ler n tokens de prompt na máquina de referência, na tomada."""
    ativos_b = modelo.get("ativos_b") or modelo["parametros_b"]
    sem_vocabulario = modelo.get("params_sem_vocabulario_b") or ativos_b * lp["fracao_sem_vocabulario_padrao"]
    return (lp["fixo_ms"] + lp["ms_por_token_por_bilhao"] * sem_vocabulario * n_tokens
            + lp["ms_por_token_quadrado"] * _largura_atencao(modelo) * n_tokens ** 2)


def conferencia_local(maq, referencias, calibracao):
    """Compara os modelos instalados e medidos neste Mac com o que o modelo
    calibrado previa para eles. Devolve as razões (medido / previsto, em
    velocidade) e se elas passam a corrigir a previsão dos outros modelos."""
    if maq.conferencia is not None:
        return maq.conferencia
    g, lp = calibracao["geracao"], calibracao["leitura_prompt"]
    regra = g["conferencia_local"]
    razoes_g, razoes_l, usados = [], [], []
    if maq.banda_modelo:
        for modelo in referencias["modelos"]:
            if modelo.get("tipo") == "moe":
                continue
            real = medicao_do_modelo(maq, modelo)
            if not real:
                continue
            em_pouca = (real.get("energia") or {}).get("modo") == "pouca_energia"
            t_previsto = _tempo_token_base(modelo, _contexto_da_medicao(real), maq, referencias, calibracao)
            t_real = 1000.0 / real["decode_tps"] * (maq.razao["llm_geracao"] if em_pouca else 1.0)
            usou = False
            if t_previsto >= g["piso_ms"] * regra["tempo_minimo_sobre_o_piso"]:
                razoes_g.append(t_previsto / t_real)
                usou = True
            if real.get("prefill_tps") and real.get("prompt_tokens") and maq.fator_calculo:
                n0 = real["prompt_tokens"]
                ms_previsto = _ms_prompt(modelo, n0, lp) / maq.fator_calculo
                if not maq.aceleradores:
                    ms_previsto *= lp["fator_sem_aceleradores"]
                ms_real = n0 / real["prefill_tps"] * 1000.0 * (maq.razao["llm_leitura_prompt"] if em_pouca else 1.0)
                razoes_l.append(ms_previsto / ms_real)
                usou = True
            if usou:
                usados.append(modelo["nome"])

    def resumo(razoes):
        if not razoes:
            return {"razao": None, "aplicada": False, "fator": 1.0, "n": 0}
        ordenadas = sorted(razoes)
        meio = len(ordenadas) // 2
        mediana = ordenadas[meio] if len(ordenadas) % 2 else (ordenadas[meio - 1] + ordenadas[meio]) / 2.0
        aplicada = abs(mediana - 1.0) > regra["tolerancia"]
        fator = min(max(mediana, regra["faixa"][0]), regra["faixa"][1]) if aplicada else 1.0
        return {"razao": round(mediana, 3), "aplicada": aplicada, "fator": round(fator, 3), "n": len(razoes)}

    maq.conferencia = {"modelos": usados, "geracao": resumo(razoes_g), "leitura_prompt": resumo(razoes_l),
                       "tolerancia": regra["tolerancia"]}
    return maq.conferencia


def _tempo_token_ms(modelo, contexto_tokens, bits, maq, referencias, calibracao):
    """Tempo por token do modelo calibrado, já corrigido pela conferência local."""
    return (_tempo_token_base(modelo, contexto_tokens, maq, referencias, calibracao)
            / conferencia_local(maq, referencias, calibracao)["geracao"]["fator"])


def _erro_geracao(g, modelo):
    e = g["erro_pct"]
    if modelo.get("tipo") == "moe":
        return list(e["moe"])
    ativos_gb = modelo.get("ativos_gb") or modelo["pesos_gb"]
    if ativos_gb <= g["maior_modelo_medido_gb"] * 1.05:
        return list(e["denso_dentro"])
    return list(e["denso_ate_5_gb"] if ativos_gb <= 5.0 else e["denso_acima_5_gb"])


def ajuste_dos_publicados(referencias):
    """(fator, mínimo, máximo) aplicados a um número publicado antes de usá-lo. As
    publicações para o M5 Pro saem de 20% a 30% acima do que o modelo calibrado na
    máquina de referência prevê. A causa não foi estabelecida (ver a nota em
    referencias.json); o fator é a razão observada, e a faixa vai até o valor cheio."""
    p = referencias.get("publicados_e_esta_maquina") or {}
    faixa = p.get("faixa") or [1.0, 1.0]
    return p.get("fator_sobre_o_publicado", 1.0), faixa[0], faixa[1]


def geracao(modelo, contexto_tokens, bits, maq, referencias, calibracao):
    """Tokens por segundo na geração, com 'contexto_tokens' no contexto.
    Devolve dict com valor, faixa (min, max), origem e nota."""
    if not maq.banda_modelo:
        return None
    g, razao = calibracao["geracao"], maq.razao
    e = g["erro_pct"]
    f_pub, f_min, f_max = ajuste_dos_publicados(referencias)
    queda = razao["llm_geracao"] if maq.pouca_energia else 1.0
    escala = maq.banda_modelo / maq.ref["gpu_leitura_gbs"]
    moe = modelo.get("tipo") == "moe"
    t_ms = _tempo_token_ms(modelo, contexto_tokens, bits, maq, referencias, calibracao)
    # Os números publicados valem para conversa curta; 'contexto' leva para o tamanho pedido.
    contexto = t_ms / _tempo_token_ms(modelo, g["contexto_dos_publicados"], 16, maq, referencias, calibracao)
    real = medicao_do_modelo(maq, modelo)
    publicado = modelo.get("decode_publicado")
    nota = "em Pouca Energia" if maq.pouca_energia else None
    if real:
        # Medido aqui num tamanho de contexto; o modelo só leva para o contexto pedido.
        t_ref = _tempo_token_ms(modelo, _contexto_da_medicao(real), 16, maq, referencias, calibracao)
        t_ms = (1000.0 / real["decode_tps"]) * (t_ms / t_ref)
        origem, erro = "medido", list(e["medido_aqui"])
        medido_em_pouca = (real.get("energia") or {}).get("modo") == "pouca_energia"
        if maq.pouca_energia != medido_em_pouca:
            t_ms = t_ms / razao["llm_geracao"] if maq.pouca_energia else t_ms * razao["llm_geracao"]
            erro = _soma_erros(erro, e["pouca_energia"])
        v = 1000.0 / t_ms
        minimo, maximo = v * (1 + erro[0] / 100.0), v * (1 + erro[1] / 100.0)
    elif moe and publicado:
        # Nos modelos MoE a conta de leitura não foi validada aqui: vale o número
        # publicado para o M5 Pro, levado para a banda deste Mac e para o contexto pedido.
        origem = "publicado"
        v = (publicado[0] + publicado[1]) / 2.0 * f_pub * escala * queda / contexto
        minimo = min(v, publicado[0] * f_min * escala * queda / contexto)
        maximo = max(v, publicado[1] * f_max * escala * queda / contexto)
        if maq.pouca_energia:
            minimo, maximo = minimo * (1 + e["pouca_energia"][0] / 100.0), maximo * (1 + e["pouca_energia"][1] / 100.0)
    else:
        origem, erro = "estimado", _erro_geracao(g, modelo)
        v = 1000.0 / t_ms * queda
        if moe:
            v *= f_pub  # o fator dos MoE veio de números publicados; vale o mesmo ajuste
            erro[1] = (1 + erro[1] / 100.0) * f_max / f_pub * 100.0 - 100.0
        if maq.pouca_energia:
            erro = _soma_erros(erro, e["pouca_energia"])
        if maq.origem_banda == "estimado":
            erro = [min(erro[0], e["banda_estimada"][0]), max(erro[1], e["banda_estimada"][1])]
        minimo, maximo = v * (1 + erro[0] / 100.0), v * (1 + erro[1] / 100.0)
        if publicado:
            # Modelo denso com número publicado: a faixa passa a incluir o publicado.
            minimo = min(minimo, publicado[0] * f_min * escala * queda / contexto)
            maximo = max(maximo, publicado[1] * f_max * escala * queda / contexto)
    return {"valor": round(v, 1), "min": round(minimo, 1), "max": round(maximo, 1), "origem": origem, "nota": nota}


def leitura_prompt_s(modelo, n_tokens, maq, referencias, calibracao):
    """Segundos para ler um prompt de n tokens antes da primeira palavra.
    O custo tem uma parte fixa, uma proporcional ao tamanho do modelo e outra que
    cresce com o quadrado do prompt (a atenção compara cada token com todos os outros).
    As faixas de erro são de velocidade; aqui viram faixa de tempo."""
    lp, razao = calibracao["leitura_prompt"], maq.razao
    e = lp["erro_pct"]
    ms = _ms_prompt(modelo, n_tokens, lp)
    real = medicao_do_modelo(maq, modelo)
    publicado = modelo.get("prefill_publicado")
    moe = modelo.get("tipo") == "moe"
    nota = "em Pouca Energia" if maq.pouca_energia else None
    if real and real.get("prefill_tps") and real.get("prompt_tokens"):
        n0 = real["prompt_tokens"]
        ms = (n0 / real["prefill_tps"] * 1000.0) * (ms / _ms_prompt(modelo, n0, lp))
        origem, erro = "medido", list(e["medido_aqui"])
        medido_em_pouca = (real.get("energia") or {}).get("modo") == "pouca_energia"
        if maq.pouca_energia != medido_em_pouca:
            ms = ms / razao["llm_leitura_prompt"] if maq.pouca_energia else ms * razao["llm_leitura_prompt"]
            erro = _soma_erros(erro, e["pouca_energia"])
    else:
        if maq.fator_calculo is None:
            return None
        origem = "estimado"
        ativos_b = modelo.get("ativos_b") or modelo["parametros_b"]
        completo = modelo.get("params_sem_vocabulario_b") and modelo.get("atencao_rel")
        if moe:
            erro = list(e["moe"])
        elif completo and ativos_b <= lp["maior_modelo_medido_b"] * 1.2:
            erro = list(e["denso_dentro"])
        else:
            erro = list(e["denso_fora"])
        if moe and publicado:
            f_pub, f_min, f_max = ajuste_dos_publicados(referencias)
            meio = (publicado[0] + publicado[1]) / 2.0 * f_pub
            n_pub = lp["tokens_dos_publicados"]
            ms = (n_tokens / meio * 1000.0) * (ms / n_tokens) / (_ms_prompt(modelo, n_pub, lp) / n_pub)
            origem = "publicado"
            erro = [min(erro[0], (publicado[0] * f_min / meio - 1) * 100.0),
                    max(erro[1], (publicado[1] * f_max / meio - 1) * 100.0)]
        elif moe:
            ms /= lp["fator_moe_velocidade"]
        ms /= maq.fator_calculo
        ms /= conferencia_local(maq, referencias, calibracao)["leitura_prompt"]["fator"]
        if not maq.aceleradores:
            ms *= lp["fator_sem_aceleradores"]
            erro = [min(erro[0], e["sem_aceleradores"][0]), max(erro[1], e["sem_aceleradores"][1])]
            nota = "chip sem os aceleradores de matrizes do M5"
        if maq.pouca_energia:
            ms /= razao["llm_leitura_prompt"]
            erro = _soma_erros(erro, e["pouca_energia"])
    s = ms / 1000.0
    return {"valor": s, "min": s / (1 + erro[1] / 100.0), "max": s / (1 + erro[0] / 100.0),
            "origem": origem, "nota": nota}


# ---------------------------------------------------------------------------
# Tempo das tarefas
# ---------------------------------------------------------------------------
def _faixa(valor, erro, origem, nota=None, extra=None):
    d = {"segundos": valor, "min": valor * (1 - erro), "max": valor * (1 + erro), "origem": origem, "nota": nota}
    if extra:
        d.update(extra)
    return d


def _indisponivel(motivo):
    return {"segundos": None, "motivo": motivo}


def transcricao_medida(maq):
    for m in (maq.ia.get("transcricao") or []):
        if not m.get("erro") and m.get("vezes_tempo_real"):
            return m
    return None


def transcritor_instalado(maq):
    """O mlx-whisper que a medição achou no computador, medido ou não:
    {"modelos": [nomes]} (lista vazia se falta baixar um modelo) ou None."""
    w = (maq.ia.get("detectado") or {}).get("mlx_whisper") or {}
    if not w.get("python"):
        return None
    return {"modelos": [m["nome"] for m in w.get("modelos") or [] if m.get("nome")]}


def _mais_nota(est, texto):
    return ((est.get("nota") + "; ") if est.get("nota") else "") + texto


def nucleos_da_tarefa(tarefa, config, maq):
    """Quantos núcleos a tarefa ocupa por inteiro, quando é um lote de trabalhos de
    processador; senão, None. A exportação por software fica de fora: o x264 não
    ocupa os núcleos por inteiro e esquenta menos (numa exportação real de 5
    minutos de vídeo, o tempo passou 4,5% da conta feita com o teste curto)."""
    tipo = tarefa["tipo"]
    if tipo == "lote_cpu":
        return max(1, min(config.get("trabalhos_paralelos") or 1, maq.nucleos, tarefa["quantidade"]))
    if tipo == "compactacao":
        return max(1, min(config.get("trabalhos_paralelos") or 1, maq.nucleos))
    return None


def tempo_tarefa(tarefa, config, maq, referencias, calibracao):
    """Tempo previsto de uma tarefa de dados/areas.json, com a configuração de um nível.
    Devolve {segundos, min, max, origem, nota, detalhe} ou {segundos: None, motivo}.

    As velocidades vêm de testes curtos, com o Mac frio. Nos lotes de trabalhos de
    processador e na compactação, que ocupam os núcleos por inteiro, o tempo
    passa pela queda por aquecimento (ver queda_de_um_lote): valor central, piso
    e teto usam cada um a sua queda. Se o ajuste é menor que metade da margem da
    previsão, o número fica como está. O
    número original fica em 'aquecimento.sem'. Na geração de imagem, que é da
    GPU, só o teto cresce, e só com queda medida neste Mac."""
    est = _tempo_tarefa(tarefa, config, maq, referencias, calibracao)
    if est.get("segundos") is None:
        return est
    c = calibracao["carga_longa"]
    if tarefa["tipo"] == "imagem":
        q = maq.queda_gpu
        if q and q >= c["queda_minima_gpu"] and est["segundos"] >= 60 and not maq.carga_longa_disputada:
            est = dict(est, max=est["max"] / (1.0 - min(q, 0.9)))
            est["nota"] = _mais_nota(est, "o teto conta a queda de %d%% da GPU medida em carga longa" % round(q * 100))
        return est
    k = nucleos_da_tarefa(tarefa, config, maq)
    if not k:
        return est
    conjunta, fonte = queda_longa(maq, calibracao)
    if conjunta is None:
        if k > 1 and est["segundos"] >= 60 and not maq.pouca_energia:
            est = dict(est, nota=_mais_nota(est, "sem contar o aquecimento, que só a análise completa mede"))
        return est
    espera = c["aquecimento_s"]
    q = queda_de_um_lote(conjunta, k, maq, calibracao)
    s0 = est["segundos"]
    s = tempo_com_aquecimento(s0, q, espera)
    # Ajuste menor que metade da margem da própria previsão: o número medido fica como está.
    if s - s0 < (est["max"] - s0) / 2.0:
        return est
    q_piso, q_teto = (queda_de_um_lote(conjunta, k, maq, calibracao, x) for x in ("piso", "teto"))
    novo = dict(est, segundos=s, min=tempo_com_aquecimento(est["min"], q_piso, espera),
                max=tempo_com_aquecimento(est["max"], q_teto, espera),
                origem="estimado" if est["origem"] == "medido" else est["origem"])
    novo["nota"] = _mais_nota(est, "conta o processador %d%% mais lento depois de esquentar (%s)" % (
        round(q * 100), "pela queda medida neste Mac" if fonte == "medida" else "pela queda da máquina de referência"))
    novo["aquecimento"] = {"queda": round(q, 3), "queda_no_piso": round(q_piso, 3), "queda_no_teto": round(q_teto, 3),
                           "fonte": fonte,
                           "sem": {"segundos": s0, "min": est["min"], "max": est["max"], "origem": est["origem"]}}
    return novo


def _tempo_tarefa(tarefa, config, maq, referencias, calibracao):
    tipo = tarefa["tipo"]
    erros = calibracao["erro_tarefas"]
    razao = maq.razao

    if tipo in ("video", "video_lote"):
        fps, fps_fonte, origem = maq.velocidade_video(tarefa["teste"])
        if not fps:
            if maq.video:   # o ffmpeg existe; foi este teste que não entrou
                return _indisponivel("este tipo de exportação não entrou nesta medição; a análise padrão mede")
            return _indisponivel("exportação não medida (instale o ffmpeg para medir)")
        quadros = tarefa["segundos"] * fps_fonte
        s = quadros / fps * tarefa.get("quantidade", 1)
        erro = erros["video_software"] if "software" in tarefa["teste"] else erros["video_hardware"]
        if origem == "estimado":
            erro = max(erro, erros["publicado"])
        return _faixa(s, erro, origem, "só a codificação; efeitos e cor no editor somam tempo",
                      {"detalhe": "%s vezes o tempo real" % numero(fps / fps_fonte, 1)})

    if tipo == "transcricao":
        minutos = tarefa["minutos"]
        real = transcricao_medida(maq) if tarefa.get("motor") in ("instalado", "preferido") else None
        if tarefa.get("motor") == "instalado" and not real:
            return _indisponivel("nenhum programa de transcrição instalado para medir")
        if real:
            vezes = real["vezes_tempo_real"]
            medido_em_pouca = (real.get("energia") or {}).get("modo") == "pouca_energia"
            if maq.pouca_energia and not medido_em_pouca:
                vezes *= razao["transcricao"]
            elif medido_em_pouca and not maq.pouca_energia:
                vezes /= razao["transcricao"]
            return _faixa(minutos * 60.0 / vezes, erros["transcricao_medida"], "medido", None,
                          {"detalhe": "%s, %s vezes o tempo real" % (real["modelo"], numero(vezes, 0))})
        # "preferido" sem nada instalado: vale o transcritor medido na máquina de referência.
        chave = "mlx-whisper-large-v3-turbo" if tarefa.get("motor") == "preferido" else tarefa.get("motor")
        motor = next((t for t in referencias["transcricao"] if t["id"] == chave), None)
        if not motor:
            return _indisponivel("motor de transcrição desconhecido")
        vezes = motor["vezes_tempo_real"] * (maq.fator_calculo or 1.0)
        if maq.pouca_energia:
            vezes *= razao["transcricao"]
        da_referencia = "medicao_local" in motor.get("fontes", [])
        instalado = transcritor_instalado(maq) if tarefa.get("motor") == "preferido" else None
        if instalado and instalado["modelos"]:
            nota = ("o transcritor instalado não pôde ser medido" if maq.ia_medida else
                    "o transcritor já instalado não foi medido nesta análise; a análise padrão mede")
        elif instalado:
            nota = "o mlx-whisper está instalado, falta baixar um modelo"
        else:
            nota = "precisa instalar o programa"
        return _faixa(minutos * 60.0 / vezes, erros["publicado"], "estimado" if da_referencia else "publicado",
                      nota,
                      {"detalhe": "%s, cerca de %s vezes o tempo real" % (motor["nome"], numero(vezes, 0))})

    if tipo == "copia":
        if not maq.disco_escrita:
            return _indisponivel("disco não medido")
        s = tarefa["gb"] * 1000.0 / maq.disco_escrita
        return _faixa(s, erros["disco"], "medido", "o limite real costuma ser a origem: cartão, HD externo ou rede",
                      {"detalhe": "%s GB por segundo de gravação" % numero(maq.disco_escrita / 1000.0, 1)})

    if tipo == "envio":
        if not maq.rede or not maq.rede.get("upload_mbps"):
            return _indisponivel("rede não medida (peça a medição com rede)")
        s = tarefa["mb"] * 8.0 / maq.rede["upload_mbps"]
        return _faixa(s, erros["rede"], "medido", "a rede muda de um minuto para o outro",
                      {"detalhe": "%s Mb/s de envio" % numero(maq.rede["upload_mbps"], 0)})

    if tipo == "imagem":
        ref_img = next((i for i in referencias["imagem"] if i["id"] == tarefa["modelo"]), None)
        if not ref_img or maq.fator_calculo is None:
            return _indisponivel("GPU não medida")
        # O número publicado é de um M5 Pro com GPU de 20 núcleos; a referência medida tem 16.
        # fator_calculo compara com a referência no mesmo regime de energia; a queda da
        # Pouca Energia entra à parte.
        fator = maq.fator_calculo * calibracao["imagem"]["gpu_referencia_sobre_gpu_publicada"]
        if maq.pouca_energia:
            fator *= razao["gpu_calculo"]
        a, b = ref_img["segundos"]
        meio = (a + b) / 2.0 / fator * tarefa.get("quantidade", 1)
        erro = max(erros["publicado"], (b - a) / float(a + b))
        if not maq.aceleradores:
            meio *= sum(referencias["aceleradores_neurais"]["ganho_imagem"]) / 2.0
            erro = max(erro, 0.35)
        return _faixa(meio, erro, "publicado", "precisa do Draw Things ou de um programa equivalente",
                      {"detalhe": ref_img["nome"]})

    if tipo == "compactacao":
        if not maq.zlib_um:
            return _indisponivel("CPU não medida")
        k = max(1, min(config.get("trabalhos_paralelos") or 1, maq.nucleos))
        n = maq.nucleos
        velocidade = maq.zlib_um * maq.ganho_paralelo(k)
        if maq.zlib_todos and n > 1 and k > 1:
            # A compactação escala um pouco pior que o teste de inteiros; o ajuste cresce com k
            # até bater com a compactação medida em todos os núcleos.
            ajuste = (maq.zlib_todos / maq.zlib_um) / maq.ganho_paralelo(n)
            velocidade *= 1.0 + (ajuste - 1.0) * (k - 1) / float(n - 1)
        s = tarefa["gb"] * 1024.0 / velocidade
        return _faixa(s, erros["cpu_paralelo"] if k > 1 else 0.10, "medido", None,
                      {"detalhe": "%d ao mesmo tempo, %s MB por segundo" % (k, numero(velocidade, 0))})

    if tipo == "lote_cpu":
        # N trabalhos de um núcleo cada, k ao mesmo tempo. 'segundos_cada' é a duração
        # de um trabalho sozinho na máquina de referência; aqui ela muda com a
        # velocidade de um núcleo, e o lote rende o que a curva medida da CPU diz.
        um = maq.cpu_por_papel().get("um")
        if not um or not maq.escala:
            return _indisponivel("CPU não medida")
        k = max(1, min(config.get("trabalhos_paralelos") or 1, maq.nucleos, tarefa["quantidade"]))
        cada = tarefa["segundos_cada"] * maq.ref["cpu_int"]["um"] / um
        ganho = maq.ganho_paralelo(k)
        s = tarefa["quantidade"] * cada / ganho
        medidos = maq.nucleos_medidos()
        nota, erro = None, (erros["cpu_paralelo"] if k > 1 else 0.10)
        if k > medidos:  # a análise rápida não mede todos os núcleos juntos
            nota = "a curva dos núcleos foi medida até %d juntos; com %d é prolongamento, e a análise padrão mede" % (medidos, k)
            erro = erros.get("cpu_paralelo_prolongado", 0.20)
        return _faixa(s, erro, "estimado" if nota else "medido", nota,
                      {"detalhe": "%d ao mesmo tempo rendem %s vezes um só; sozinho, cada trabalho leva %s aqui" %
                                  (k, numero(ganho, 1), duracao_humana(cada))})

    modelo = config.get("modelo")
    if tipo in ("texto", "carga_modelo", "download_modelo") and not modelo:
        return _indisponivel("nenhum modelo local cabe neste nível")

    if tipo == "texto":
        entrada, saida = tarefa["entrada_tokens"], tarefa["saida_tokens"]
        contexto = entrada + saida
        if contexto > config.get("contexto_tokens", 0):
            return _indisponivel("o texto não cabe no contexto deste nível (%d mil tokens)" %
                                 mil(config.get("contexto_tokens", 0)))
        bits = config.get("kv_bits", 16)
        g = geracao(modelo, entrada + saida // 2, bits, maq, referencias, calibracao)
        lp = leitura_prompt_s(modelo, entrada, maq, referencias, calibracao)
        if not g or not lp:
            return _indisponivel("GPU não medida")
        s = lp["valor"] + saida / g["valor"]
        origem = "medido" if (g["origem"] == "medido" and lp["origem"] == "medido") else (
            "publicado" if g["origem"] == "publicado" else "estimado")
        return {"segundos": s, "min": lp["min"] + saida / g["max"], "max": lp["max"] + saida / g["min"],
                "origem": origem, "nota": g.get("nota") or lp.get("nota"),
                "detalhe": "%s: %s até a primeira palavra, depois %s tokens por segundo" %
                           (modelo["nome"], duracao_humana(lp["valor"]), numero(g["valor"], 0)),
                "primeira_palavra_s": lp["valor"], "tokens_por_segundo": g["valor"],
                "leitura_s": lp["valor"], "geracao_s": saida / g["valor"]}

    if tipo == "carga_modelo":
        if not maq.disco_leitura:
            return _indisponivel("disco não medido")
        s = modelo["pesos_gb"] * 1000.0 / maq.disco_leitura + calibracao["memoria_modelo"]["carga_fixa_s"]
        return _faixa(s, erros["carga_modelo"], "estimado", "na primeira vez; depois o sistema guarda em memória",
                      {"detalhe": "%s, %s GB" % (modelo["nome"], numero(modelo["pesos_gb"], 1))})

    if tipo == "download_modelo":
        if not maq.rede or not maq.rede.get("download_mbps"):
            return _indisponivel("rede não medida (peça a medição com rede)")
        s = modelo["pesos_gb"] * 8000.0 / maq.rede["download_mbps"]
        return _faixa(s, erros["rede"], "medido", "a rede muda de um minuto para o outro",
                      {"detalhe": "%s, %s GB a %s Mb/s" % (modelo["nome"], numero(modelo["pesos_gb"], 1),
                                                         numero(maq.rede["download_mbps"], 0))})

    return _indisponivel("tipo de tarefa desconhecido: " + tipo)


def outro_regime(tarefa, estimativa, config, maq, referencias=None, calibracao=None, maq_outra=None):
    """A mesma tarefa no outro modo de energia: em Pouca Energia, se o Mac está
    fora dela; com a Pouca Energia desligada, se está nela.

    Se existe uma medição deste mesmo Mac no outro modo ('maq_outra') e ela mediu
    a mesma coisa, vale essa medição. Senão, entram as quedas medidas na máquina
    de referência (calibracao.json, razao_pouca_energia), com faixa mais larga.
    Devolve {segundos, min, max, vezes, nome, origem, fonte} ou None."""
    if not estimativa or estimativa.get("segundos") is None:
        return None
    if not maq.tem_bateria and not maq.pouca_energia:
        return None
    nome = "com a Pouca Energia desligada" if maq.pouca_energia else "em Pouca Energia"
    mostrado = estimativa["segundos"]
    # As quedas da Pouca Energia foram medidas em testes curtos. A conta parte do
    # tempo sem o ajuste de aquecimento, e o outro modo sai sem esse ajuste.
    base = (estimativa.get("aquecimento") or {}).get("sem") or estimativa
    s, s_min, s_max = base["segundos"], base.get("min"), base.get("max")
    s_min = s if s_min is None else s_min
    s_max = s if s_max is None else s_max
    if maq_outra is not None and referencias is not None and maq_outra.pouca_energia != maq.pouca_energia:
        e2 = tempo_tarefa(tarefa, config, maq_outra, referencias, calibracao)
        base2 = (e2.get("aquecimento") or {}).get("sem") or e2
        if e2.get("segundos") is not None and base2.get("origem") == "medido":
            return {"segundos": e2["segundos"], "min": e2["min"], "max": e2["max"], "vezes": e2["segundos"] / mostrado,
                    "nome": nome, "origem": e2["origem"], "fonte": "outra_medicao",
                    "quando": maq_outra.medicao.get("quando")}
    r, tipo = maq.razao, tarefa["tipo"]
    # q = velocidade em Pouca Energia dividida pela velocidade fora dela; (q_lento, q_rapido) é a faixa.
    if tipo in ("video", "video_lote"):
        if "software" in tarefa["teste"]:
            q = r["video_software"]
            faixa = (q, q)
        else:
            q = r["video_hardware"]
            faixa = tuple(r.get("video_hardware_faixa") or (q, q))
    elif tipo == "transcricao":
        q = r["transcricao"]
        faixa = (q, q)
    elif tipo == "copia":
        q = r["disco_escrita"]
        faixa = (q, q)
    elif tipo == "imagem":
        q = r["gpu_calculo"]
        faixa = (q, q)
    elif tipo == "compactacao":
        k = config.get("trabalhos_paralelos") or 1
        q = r["compactacao_um"] if k <= 1 else (r["compactacao_todos"] if k >= maq.nucleos else
                                                 (r["compactacao_um"] + r["compactacao_todos"]) / 2.0)
        faixa = (min(r["compactacao_um"], r["compactacao_todos"]), max(r["compactacao_um"], r["compactacao_todos"])) if k > 1 else (q, q)
    elif tipo == "carga_modelo":
        q = r["disco_leitura"]
        faixa = (q, q)
    elif tipo == "lote_cpu":
        # A queda da CPU em Pouca Energia depende de quantos núcleos trabalham; a
        # tabela da máquina de referência (15 núcleos) é lida pela fração de núcleos em uso.
        tabela = sorted((int(n) / 15.0, v) for n, v in r["cpu_paralelo"].items())
        k = max(1, min(config.get("trabalhos_paralelos") or 1, maq.nucleos, tarefa["quantidade"]))
        x = k / float(maq.nucleos)
        q = tabela[-1][1]
        for (x0, y0), (x1, y1) in zip(tabela, tabela[1:]):
            if x <= x1:
                q = y0 + (y1 - y0) * max(0.0, x - x0) / (x1 - x0)
                break
        if x <= tabela[0][0]:
            q = tabela[0][1]
        faixa = (min(v for _, v in tabela), max(v for _, v in tabela))
    elif tipo == "texto":
        a, b = estimativa.get("leitura_s"), estimativa.get("geracao_s")
        if a is None or b is None or (a + b) <= 0:
            return None
        ql, qg = r["llm_leitura_prompt"], r["llm_geracao"]
        fl = r.get("llm_leitura_prompt_faixa") or (ql, ql)
        fg = r.get("llm_geracao_faixa") or (qg, qg)
        # Razão equivalente para a tarefa inteira, pesada pelo tempo de cada parte.
        q = (a + b) / (a / ql + b / qg)
        faixa = ((a + b) / (a / fl[0] + b / fg[0]), (a + b) / (a / fl[1] + b / fg[1]))
    else:
        return None
    q_lento, q_rapido = min(faixa), max(faixa)
    if maq.pouca_energia:   # sair da Pouca Energia: o tempo encolhe
        s2, mn, mx = s * q, s_min * q_lento, s_max * q_rapido
    else:                   # entrar na Pouca Energia: o tempo cresce
        s2, mn, mx = s / q, s_min / q_rapido, s_max / q_lento
    return {"segundos": s2, "min": min(mn, s2), "max": max(mx, s2), "vezes": s2 / mostrado, "nome": nome,
            "origem": "estimado", "fonte": "quedas_da_referencia"}


# ---------------------------------------------------------------------------
# Texto
# ---------------------------------------------------------------------------
def duracao_humana(segundos):
    if segundos is None:
        return None
    s = float(segundos)
    if s < 0.95:
        return "menos de 1 s"
    if s < 10:
        return ("%.1f s" % s).replace(".", ",")
    if s < 90:
        return "%d s" % round(s)
    if s < 3600:
        m, r = divmod(int(round(s)), 60)
        return "%d min" % m if r < 5 or m >= 10 else "%d min %d s" % (m, r)
    h, r = divmod(int(round(s / 60.0)), 60)
    return "%d h" % h if r == 0 else "%d h %d min" % (h, r)


def faixa_humana(estimativa):
    """'de 8 a 11 s' quando a faixa muda o texto; senão, o valor só."""
    if not estimativa or estimativa.get("segundos") is None:
        return None
    a, b = duracao_humana(estimativa["min"]), duracao_humana(estimativa["max"])
    if a == b:
        return a
    if a == "menos de 1 s":
        return "até " + b
    if a.endswith(" s") and b.endswith(" s") and "min" not in a and "min" not in b and "menos" not in a:
        return "de %s a %s" % (a[:-2], b)
    return "de %s a %s" % (a, b)


def mil(tokens):
    """32768 tokens aparecem como '32 mil', do jeito que os programas mostram (32K)."""
    return int(round(tokens / 1024.0))


def numero(v, casas=1):
    """Número no formato brasileiro."""
    if v is None:
        return "-"
    if abs(v) >= 100 or casas == 0:
        texto = "{:,.0f}".format(v)
    else:
        texto = ("{:,.%df}" % casas).format(v)
    return texto.replace(",", "X").replace(".", ",").replace("X", ".")
