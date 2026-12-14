#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ia_local.py — mede modelos de IA locais de verdade, quando já existe um
programa instalado para rodá-los. É a medição que substitui a estimativa.

Programas reconhecidos:
  - mlx-lm (biblioteca de referência da Apple): roda um modelo em formato MLX
    que já esteja no disco e lê as velocidades que a própria biblioteca informa.
  - Ollama: usa a API local (http://127.0.0.1:11434), que devolve a contagem e
    a duração de leitura do prompt e de geração.
  - mlx-whisper: transcreve um áudio de teste criado na hora com a voz do
    próprio macOS e mede quantas vezes mais rápido que o tempo real ele roda.

Nada é baixado aqui. Se não houver programa ou modelo instalado, a função
devolve uma lista vazia e a skill continua só com a estimativa.

Uso:
    python3 ia_local.py --detectar
    python3 ia_local.py --medir [--modelo CAMINHO_OU_NOME] [--python PY]
                        [--tokens-prompt N] [--tokens-saida N] [--reps N]
"""

import argparse
import glob
import json
import os
import re
import shutil
import statistics
import struct
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

GIB = 1024 ** 3

# Roda dentro do Python que tem o mlx-lm. A primeira geração é aquecimento.
CODIGO_MLX = r'''
import json, sys, time
from mlx_lm import load, stream_generate
modelo, arq, max_tokens, reps = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
texto = open(arq, encoding="utf-8").read()
t0 = time.time()
model, tok = load(modelo)
carga = time.time() - t0
saida = []
for r in range(reps + 1):
    conteudo = "Leitura %d.\n%s\n\nResuma o texto acima em cinco frases." % (r, texto)
    try:
        prompt = tok.apply_chat_template([{"role": "user", "content": conteudo}],
                                         add_generation_prompt=True, tokenize=False)
    except Exception:
        prompt = conteudo
    ultimo = None
    for resp in stream_generate(model, tok, prompt, max_tokens=max_tokens):
        ultimo = resp
    if r == 0 or ultimo is None:
        continue
    saida.append({"prompt_tokens": ultimo.prompt_tokens, "prefill_tps": ultimo.prompt_tps,
                  "tokens": ultimo.generation_tokens, "decode_tps": ultimo.generation_tps,
                  "pico_gb": ultimo.peak_memory})
print("RESULTADO " + json.dumps({"carga_s": carga, "reps": saida}))
'''

FRASES = [
    "A agência recebeu o pedido na segunda-feira e separou a equipe em três frentes de trabalho.",
    "O roteiro do vídeo passou por duas revisões antes de seguir para a gravação no estúdio.",
    "A cliente pediu que o tom fosse direto, com exemplos do dia a dia e sem termos técnicos.",
    "O editor exportou uma prévia em baixa resolução para aprovar o ritmo antes da cor final.",
    "As legendas foram geradas a partir da transcrição e conferidas palavra por palavra.",
    "O relatório do mês comparou o alcance dos posts com o das quatro semanas anteriores.",
    "A equipe de design entregou três variações da capa e marcou a preferida com um comentário.",
    "O prazo ficou apertado porque a aprovação do orçamento chegou dois dias depois do previsto.",
]


def texto_de_teste(tokens):
    """Texto em português com o tamanho pedido, a cerca de 4 caracteres por token."""
    alvo = max(200, int(tokens * 4))
    partes, i, total = [], 0, 0
    while total < alvo:
        frase = "%d. %s" % (i + 1, FRASES[i % len(FRASES)])
        partes.append(frase)
        total += len(frase) + 1
        i += 1
    return " ".join(partes)


def _mediana(valores):
    valores = [v for v in valores if v]
    return round(statistics.median(valores), 2) if valores else None


def energia_agora():
    """Fonte de energia e modo no momento da medição. Em Pouca Energia o mesmo
    modelo rende cerca de 40% menos, então todo número leva esta etiqueta."""
    e = {"fonte": "tomada", "modo": "automatico"}
    try:
        out = subprocess.run(["pmset", "-g", "batt"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=10).stdout.decode("utf-8", "replace")
        if "Battery Power" in (out.splitlines() or [""])[0]:
            e["fonte"] = "bateria"
        out = subprocess.run(["pmset", "-g"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=10).stdout.decode("utf-8", "replace")
        m = re.search(r"^\s*powermode\s+(\d+)", out, re.M)
        if m:
            e["modo"] = {1: "pouca_energia", 2: "alto_desempenho"}.get(int(m.group(1)), "automatico")
        elif re.search(r"^\s*lowpowermode\s+1", out, re.M):
            e["modo"] = "pouca_energia"
    except (OSError, subprocess.TimeoutExpired):
        pass
    return e


def safetensors_completo(arquivo):
    """Confere, pelo cabeçalho, se um arquivo .safetensors foi baixado até o fim.
    O cabeçalho diz onde termina o último tensor; um download interrompido fica menor."""
    try:
        tamanho = os.path.getsize(arquivo)
        with open(arquivo, "rb") as f:
            n = struct.unpack("<Q", f.read(8))[0]
            if n <= 0 or n > 200 * 1024 * 1024 or 8 + n > tamanho:
                return False
            cabecalho = json.loads(f.read(n).decode("utf-8"))
        fim = max((v["data_offsets"][1] for k, v in cabecalho.items()
                   if k != "__metadata__" and isinstance(v, dict) and "data_offsets" in v), default=0)
        return tamanho >= 8 + n + fim
    except (OSError, ValueError, KeyError, struct.error, UnicodeDecodeError):
        return False


def tamanho_pasta(caminho):
    total = 0
    for raiz, _, arquivos in os.walk(caminho):
        for a in arquivos:
            try:
                total += os.path.getsize(os.path.join(raiz, a))
            except OSError:
                pass
    return total


# ---------------------------------------------------------------------------
# mlx-lm
# ---------------------------------------------------------------------------
def python_com_mlx(preferido=None):
    candidatos = [preferido, os.environ.get("CALIBRAR_MAC_PYTHON_MLX"), sys.executable,
                  shutil.which("python3")]
    gerador = shutil.which("mlx_lm.generate")
    if gerador:  # o executável do mlx-lm aponta, na primeira linha, para o Python certo
        try:
            with open(gerador, "r", encoding="utf-8", errors="replace") as f:
                primeira = f.readline().strip()
            if primeira.startswith("#!"):
                candidatos.insert(0, primeira[2:].split()[0])
        except OSError:
            pass
    for py in candidatos:
        if not py or not os.path.exists(py):
            continue
        try:
            r = subprocess.run([py, "-c", "import mlx_lm; print(mlx_lm.__version__)"],
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if r.returncode == 0:
            return py, r.stdout.decode().strip()
    return None, None


def eh_modelo_de_linguagem(pasta):
    """O cache do Hugging Face também guarda modelos de fala e de imagem. Só
    serve aqui o que tem tokenizador de texto e camadas de um modelo de linguagem."""
    try:
        with open(os.path.join(pasta, "config.json"), "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return False
    if cfg.get("model_type") in ("whisper", "esrgan", "clip", "siglip"):
        return False
    tem_tokenizador = any(os.path.exists(os.path.join(pasta, a))
                          for a in ("tokenizer.json", "tokenizer_config.json"))
    return tem_tokenizador and "vocab_size" in cfg and "num_hidden_layers" in cfg


def modelos_mlx(extra=None):
    """Pastas com modelo em formato MLX: cache do Hugging Face e LM Studio."""
    padroes = [
        "~/.cache/huggingface/hub/models--mlx-community--*/snapshots/*",
        "~/.lmstudio/models/mlx-community/*",
        "~/.cache/lm-studio/models/mlx-community/*",
    ]
    pastas = []
    for p in padroes:
        pastas += glob.glob(os.path.expanduser(p))
    if extra:
        pastas += glob.glob(os.path.join(os.path.expanduser(extra), "*"))
    achados = []
    for pasta in pastas:
        if not os.path.isdir(pasta):
            continue
        if not os.path.exists(os.path.join(pasta, "config.json")):
            continue
        pesos = glob.glob(os.path.join(pasta, "*.safetensors"))
        if not pesos:
            continue
        if not eh_modelo_de_linguagem(pasta):
            continue
        if not all(safetensors_completo(a) for a in pesos):
            continue  # download pela metade
        nome = os.path.basename(pasta)
        if "snapshots" in pasta:
            nome = pasta.split("models--")[-1].split("/snapshots")[0].replace("--", "/")
        achados.append({"nome": nome, "caminho": pasta,
                        "tamanho_gb": round(tamanho_pasta(os.path.realpath(pasta)) / 1e9, 2)})
    return sorted(achados, key=lambda m: m["tamanho_gb"])


def medir_mlx(py, modelo, tokens_prompt=2000, tokens_saida=200, reps=3, tempo_max=900):
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as f:
        f.write(texto_de_teste(tokens_prompt))
        arq = f.name
    try:
        r = subprocess.run([py, "-c", CODIGO_MLX, modelo["caminho"], arq, str(tokens_saida), str(reps)],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=tempo_max)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"programa": "mlx-lm", "modelo": modelo["nome"], "erro": str(e)[:200]}
    finally:
        try:
            os.unlink(arq)
        except OSError:
            pass
    linha = [l for l in r.stdout.decode("utf-8", "replace").splitlines() if l.startswith("RESULTADO ")]
    if r.returncode != 0 or not linha:
        return {"programa": "mlx-lm", "modelo": modelo["nome"],
                "erro": r.stderr.decode("utf-8", "replace").strip()[-300:]}
    d = json.loads(linha[-1][len("RESULTADO "):])
    reps_ok = d.get("reps", [])
    return {
        "programa": "mlx-lm", "modelo": modelo["nome"], "tamanho_gb": modelo.get("tamanho_gb"),
        "energia": energia_agora(),
        "carga_s": round(d.get("carga_s", 0), 2),
        "prompt_tokens": reps_ok[0]["prompt_tokens"] if reps_ok else None,
        "prefill_tps": _mediana([x["prefill_tps"] for x in reps_ok]),
        "decode_tps": _mediana([x["decode_tps"] for x in reps_ok]),
        "pico_memoria_gb": _mediana([x["pico_gb"] for x in reps_ok]),
        "repeticoes": reps_ok,
    }


# ---------------------------------------------------------------------------
# Transcrição (mlx-whisper)
# ---------------------------------------------------------------------------
CODIGO_FALA = r'''
import json, sys, time
import mlx_whisper
audio, modelo, reps = sys.argv[1], sys.argv[2], int(sys.argv[3])
tempos, texto = [], ""
for r in range(reps + 1):   # a primeira carrega o modelo e serve de aquecimento
    t0 = time.time()
    saida = mlx_whisper.transcribe(audio, path_or_hf_repo=modelo, language="pt")
    dt = time.time() - t0
    texto = saida.get("text", "")
    if r > 0:
        tempos.append(dt)
print("RESULTADO " + json.dumps({"tempos": tempos, "caracteres": len(texto)}))
'''

TEXTO_FALADO = (
    "Bom dia a todos. Vamos começar a reunião de planejamento da semana. "
    "O primeiro ponto é o calendário de publicações, que precisa ser aprovado até quinta-feira. "
    "A equipe de vídeo vai entregar três cortes para as redes sociais, e o design fica com as capas. "
    "O segundo ponto é o relatório de resultados do mês passado. O alcance cresceu, mas o engajamento "
    "caiu um pouco nos formatos mais longos. A sugestão é testar vídeos de quarenta e cinco segundos. "
    "Por último, precisamos definir quem responde ao cliente sobre o orçamento da campanha de dezembro. "
)


def python_com_whisper(preferido=None):
    candidatos = [preferido, os.environ.get("CALIBRAR_MAC_PYTHON_WHISPER")]
    executavel = shutil.which("mlx_whisper")
    if executavel:
        try:
            with open(executavel, "r", encoding="utf-8", errors="replace") as f:
                primeira = f.readline().strip()
            if primeira.startswith("#!"):
                candidatos.append(primeira[2:].split()[0])
        except OSError:
            pass
    candidatos += [sys.executable, shutil.which("python3")]
    for py in candidatos:
        if not py or not os.path.exists(py):
            continue
        try:
            r = subprocess.run([py, "-c", "import mlx_whisper"], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=120)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if r.returncode == 0:
            return py
    return None


def modelos_whisper():
    achados = []
    padrao = "~/.cache/huggingface/hub/models--mlx-community--whisper-*/snapshots/*"
    for pasta in glob.glob(os.path.expanduser(padrao)):
        if not os.path.exists(os.path.join(pasta, "config.json")):
            continue
        if not (glob.glob(os.path.join(pasta, "*.safetensors")) or glob.glob(os.path.join(pasta, "*.npz"))):
            continue
        nome = pasta.split("models--mlx-community--")[-1].split("/snapshots")[0]
        achados.append({"nome": nome, "caminho": pasta,
                        "tamanho_gb": round(tamanho_pasta(os.path.realpath(pasta)) / 1e9, 2)})
    return sorted(achados, key=lambda m: m["tamanho_gb"])


def gerar_fala(pasta, repeticoes=4):
    """Cria um áudio de teste com a voz do próprio macOS (comando say), sem internet."""
    if not shutil.which("say"):
        return None, 0.0
    arquivo = os.path.join(pasta, "fala-de-teste.wav")
    texto = " ".join([TEXTO_FALADO] * repeticoes)
    for voz in (["-v", "Luciana"], []):  # Luciana é a voz em português do Brasil; senão, a padrão
        try:
            r = subprocess.run(["say"] + voz + ["-o", arquivo, "--data-format=LEI16@16000", texto],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if r.returncode == 0 and os.path.exists(arquivo) and os.path.getsize(arquivo) > 100000:
            # WAV de 16 kHz, 16 bits, mono: 32.000 bytes por segundo
            return arquivo, (os.path.getsize(arquivo) - 44) / 32000.0
    return None, 0.0


def medir_fala(py, modelo, reps=2, tempo_max=900):
    pasta = tempfile.mkdtemp(prefix="calibrar-fala-")
    try:
        audio, duracao = gerar_fala(pasta)
        if not audio:
            return {"programa": "mlx-whisper", "modelo": modelo["nome"], "erro": "não foi possível gerar o áudio de teste"}
        try:
            r = subprocess.run([py, "-c", CODIGO_FALA, audio, modelo["caminho"], str(reps)],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=tempo_max)
        except (OSError, subprocess.TimeoutExpired) as e:
            return {"programa": "mlx-whisper", "modelo": modelo["nome"], "erro": str(e)[:200]}
        linha = [l for l in r.stdout.decode("utf-8", "replace").splitlines() if l.startswith("RESULTADO ")]
        if r.returncode != 0 or not linha:
            return {"programa": "mlx-whisper", "modelo": modelo["nome"],
                    "erro": r.stderr.decode("utf-8", "replace").strip()[-300:]}
        d = json.loads(linha[-1][len("RESULTADO "):])
        vezes = [duracao / t for t in d.get("tempos", []) if t > 0]
        return {"programa": "mlx-whisper", "modelo": modelo["nome"], "tamanho_gb": modelo.get("tamanho_gb"),
                "energia": energia_agora(),
                "audio_s": round(duracao, 1), "vezes_tempo_real": _mediana(vezes),
                "repeticoes": [round(v, 2) for v in vezes], "caracteres": d.get("caracteres")}
    finally:
        shutil.rmtree(pasta, ignore_errors=True)


# ---------------------------------------------------------------------------
# Ollama
# ---------------------------------------------------------------------------
def endereco_ollama():
    host = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434").strip()
    if not host.startswith("http"):
        host = "http://" + host
    return host.rstrip("/")


def _http_json(url, corpo=None, tempo=10):
    dados = json.dumps(corpo).encode("utf-8") if corpo is not None else None
    req = urllib.request.Request(url, data=dados, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=tempo) as resp:
        return json.loads(resp.read().decode("utf-8"))


def modelos_ollama():
    """Só fala com um Ollama que esteja neste computador."""
    base = endereco_ollama()
    if not any(h in base for h in ("127.0.0.1", "localhost", "[::1]")):
        return None, []
    try:
        d = _http_json(base + "/api/tags", tempo=3)
    except (urllib.error.URLError, OSError, ValueError):
        return None, []
    modelos = [{"nome": m.get("name"), "tamanho_gb": round((m.get("size") or 0) / 1e9, 2)}
               for m in d.get("models", []) if m.get("name")]
    return base, sorted(modelos, key=lambda m: m["tamanho_gb"])


def medir_ollama(base, modelo, tokens_prompt=2000, tokens_saida=200, reps=3, tempo_max=900):
    texto = texto_de_teste(tokens_prompt)
    amostras, carga = [], None
    for r in range(reps + 1):  # a primeira carrega o modelo e serve de aquecimento
        corpo = {"model": modelo["nome"], "stream": False,
                 "prompt": "Leitura %d.\n%s\n\nResuma o texto acima em cinco frases." % (r, texto),
                 "options": {"num_predict": tokens_saida, "temperature": 0}}
        try:
            d = _http_json(base + "/api/generate", corpo, tempo=tempo_max)
        except (urllib.error.URLError, OSError, ValueError) as e:
            return {"programa": "ollama", "modelo": modelo["nome"], "erro": str(e)[:200]}
        if r == 0:
            carga = (d.get("load_duration") or 0) / 1e9
            continue
        n_p, t_p = d.get("prompt_eval_count") or 0, (d.get("prompt_eval_duration") or 0) / 1e9
        n_g, t_g = d.get("eval_count") or 0, (d.get("eval_duration") or 0) / 1e9
        amostras.append({"prompt_tokens": n_p, "prefill_tps": (n_p / t_p) if t_p > 0 else None,
                         "tokens": n_g, "decode_tps": (n_g / t_g) if t_g > 0 else None})
    return {
        "programa": "ollama", "modelo": modelo["nome"], "tamanho_gb": modelo.get("tamanho_gb"),
        "energia": energia_agora(),
        "carga_s": round(carga, 2) if carga is not None else None,
        "prompt_tokens": amostras[0]["prompt_tokens"] if amostras else None,
        "prefill_tps": _mediana([a["prefill_tps"] for a in amostras]),
        "decode_tps": _mediana([a["decode_tps"] for a in amostras]),
        "pico_memoria_gb": None,
        "repeticoes": amostras,
    }


# ---------------------------------------------------------------------------
# Entrada
# ---------------------------------------------------------------------------
def detectar(python=None, pasta_modelos=None):
    py, versao = python_com_mlx(python)
    base, lista_ollama = modelos_ollama()
    py_fala = python_com_whisper()
    return {
        "mlx_lm": {"python": py, "versao": versao,
                   "modelos": modelos_mlx(pasta_modelos) if py else []},
        "ollama": {"endereco": base, "modelos": lista_ollama},
        "mlx_whisper": {"python": py_fala, "modelos": modelos_whisper() if py_fala else []},
    }


def medir(python=None, pasta_modelos=None, modelo=None, tokens_prompt=2000, tokens_saida=200,
          reps=3, limite_gb=None, max_modelos=2):
    """Mede até max_modelos de cada programa, do menor para o maior, pulando
    os que não cabem em limite_gb."""
    achado = detectar(python, pasta_modelos)
    resultados = []

    def escolher(lista):
        if modelo:
            lista = [m for m in lista if modelo in (m["nome"], m.get("caminho"))
                     or modelo in m["nome"]]
        if limite_gb is not None:
            lista = [m for m in lista if m["tamanho_gb"] <= limite_gb]
        return list(reversed(lista))  # do maior para o menor

    def medir_lista(lista, funcao):
        boas = 0
        for m in lista:
            if max_modelos and boas >= max_modelos:
                break
            r = funcao(m)
            resultados.append(r)
            if not r.get("erro"):
                boas += 1

    py = achado["mlx_lm"]["python"]
    if py:
        medir_lista(escolher(achado["mlx_lm"]["modelos"]),
                    lambda m: medir_mlx(py, m, tokens_prompt, tokens_saida, reps))
    base = achado["ollama"]["endereco"]
    if base:
        medir_lista(escolher(achado["ollama"]["modelos"]),
                    lambda m: medir_ollama(base, m, tokens_prompt, tokens_saida, reps))
    fala = []
    py_fala = achado["mlx_whisper"]["python"]
    if py_fala and not modelo:
        # Na transcrição o modelo mais usado é o menor (turbo); mede esse primeiro.
        for m in achado["mlx_whisper"]["modelos"][:max(1, min(max_modelos or 1, 2))]:
            fala.append(medir_fala(py_fala, m))
    return {"energia": energia_agora(), "detectado": achado, "medicoes": resultados, "transcricao": fala}


def principal():
    ap = argparse.ArgumentParser(description="Mede modelos de IA locais já instalados.")
    ap.add_argument("--detectar", action="store_true")
    ap.add_argument("--medir", action="store_true")
    ap.add_argument("--python", help="Python que tem o mlx-lm instalado")
    ap.add_argument("--pasta-modelos", help="pasta extra com modelos MLX (um por subpasta)")
    ap.add_argument("--modelo", help="mede só este modelo (nome ou caminho)")
    ap.add_argument("--tokens-prompt", type=int, default=2000)
    ap.add_argument("--tokens-saida", type=int, default=200)
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--limite-gb", type=float, help="pula modelos maiores que isto")
    ap.add_argument("--max-modelos", type=int, default=2)
    a = ap.parse_args()
    if a.medir:
        r = medir(a.python, a.pasta_modelos, a.modelo, a.tokens_prompt, a.tokens_saida, a.reps,
                  a.limite_gb, a.max_modelos)
    else:
        r = detectar(a.python, a.pasta_modelos)
    print(json.dumps(r, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(principal())
