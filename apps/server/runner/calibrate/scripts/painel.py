#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""painel.py — monta o painel HTML a partir da recomendação.

O painel é um arquivo só, sem nada carregado da internet: o modelo em
modelo/painel.html recebe os dados da recomendação como JSON embutido. Abre em
qualquer navegador, em tema claro ou escuro.

Só biblioteca padrão; funciona a partir do Python 3.9.
"""

import argparse
import datetime
import json
import os
import sys

PASTA_SCRIPTS = os.path.dirname(os.path.abspath(__file__))
MODELO = os.path.join(os.path.dirname(PASTA_SCRIPTS), "modelo", "painel.html")
CASA = os.path.expanduser(os.environ.get("CALIBRAR_MAC_HOME", "~/.calibrar-mac"))


def json_para_html(objeto):
    """JSON seguro para ficar dentro de <script type="application/json">."""
    texto = json.dumps(objeto, ensure_ascii=False, separators=(",", ":"))
    return (texto.replace("</", "<\\/").replace("<!--", "<\\!--")
            .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


SECOES = ["cabecalho", "areas", "niveis", "tempos", "config", "ajustes", "comparacao", "medido", "achados", "leitura"]


def montar(recomendacao, area=None, nivel=None, perfil=None, comparacao=None, embutido=False, so_area=False,
           secoes=None, completo=None):
    """Devolve o HTML do painel.

    area, nivel   o que aparece selecionado ao abrir (padrão: a área da
                  recomendação e o nível recomendado)
    perfil        o perfil salvo, para marcar o nível que está em uso
    comparacao    resultado de 'calibrar.py comparar', para a seção antes e depois
    embutido      sem fundo de página, para mostrar dentro de outro aplicativo
    so_area       leva só a área escolhida, para um arquivo menor
    secoes        lista das seções que entram, na ordem (padrão: todas; ver SECOES)
    completo      caminho do painel completo, citado no rodapé de um painel parcial
    """
    if secoes:
        invalidas = [s for s in secoes if s not in SECOES]
        if invalidas:
            raise ValueError("Seções desconhecidas: %s. Seções: %s" % (", ".join(invalidas), ", ".join(SECOES)))
    rec = recomendacao
    area = area or rec.get("area") or (perfil or {}).get("area")
    if area and area not in rec["areas"]:
        raise ValueError("Área desconhecida: %s" % area)
    if nivel and area and nivel not in rec["areas"][area]["niveis"]:
        raise ValueError("Nível desconhecido: %s" % nivel)
    if so_area and area:
        rec = dict(rec)
        rec["areas"] = {area: rec["areas"][area]}
        rec["ordem_das_areas"] = [area]
    dados = {
        "rec": rec,
        "inicial": {"area": area, "nivel": nivel},
        "perfil": {"area": perfil.get("area"), "nivel": perfil.get("nivel")} if perfil else None,
        "comparacao": comparacao,
        "secoes": list(secoes) if secoes else None,
        "completo": completo,
        "gerado": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    with open(MODELO, "r", encoding="utf-8") as f:
        html = f.read()
    html = html.replace("__MODO__", "embutido" if embutido else "pagina", 1)
    return html.replace("__DADOS__", json_para_html(dados), 1)


def gravar(html, saida):
    os.makedirs(os.path.dirname(os.path.abspath(saida)), mode=0o700, exist_ok=True)
    with open(saida, "w", encoding="utf-8") as f:
        f.write(html)
    return saida


def _ler(caminho):
    with open(caminho, "r", encoding="utf-8") as f:
        return json.load(f)


def principal():
    ap = argparse.ArgumentParser(description="Monta o painel HTML da skill calibrar-mac.")
    ap.add_argument("--recomendacao", default=os.path.join(CASA, "recomendacao.json"))
    ap.add_argument("--area", help="área selecionada ao abrir")
    ap.add_argument("--nivel", help="nível selecionado ao abrir")
    ap.add_argument("--perfil", help="perfil.json, para marcar o nível em uso")
    ap.add_argument("--comparacao", help="JSON de 'calibrar.py comparar'")
    ap.add_argument("--embutido", action="store_true", help="sem fundo de página")
    ap.add_argument("--so-area", action="store_true", help="leva só a área escolhida")
    ap.add_argument("--secoes", help="seções que entram, separadas por vírgula: " + ",".join(SECOES))
    ap.add_argument("--completo", help="caminho do painel completo, citado no rodapé de um painel parcial")
    ap.add_argument("--saida", default=os.path.join(CASA, "painel.html"))
    a = ap.parse_args()
    try:
        html = montar(_ler(a.recomendacao), a.area, a.nivel,
                      _ler(a.perfil) if a.perfil and os.path.exists(a.perfil) else None,
                      _ler(a.comparacao) if a.comparacao else None, a.embutido, a.so_area,
                      [s.strip() for s in a.secoes.split(",") if s.strip()] if a.secoes else None, a.completo)
    except (OSError, ValueError) as e:
        sys.stderr.write("Não foi possível montar o painel: %s\n" % e)
        return 2
    print(gravar(html, a.saida))
    return 0


if __name__ == "__main__":
    sys.exit(principal())
