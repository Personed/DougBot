import type { DefaultKnowledge } from "./types";

/**
 * Web data extraction, the first built-in knowledge (docs/adr/doug-0162-default-agent-knowledge.md). Its triggers are
 * plain alternations with no nested quantifier, so a long message is matched in linear time.
 */

/** A word or name only scraping work uses. */
const DIRECT =
  /\b(?:web[\s-]?scraping|scrap(?:e|es|ed|er|ers|ing)\b|rasp(?:ar|agem|ando|ou)\b|crawl(?:er|ers|ing|ear)?\b|curl_cffi|playwright|puppeteer|beautiful\s?soup|bs4\b|scrapy\b|anti-?bot|cf_clearance|datadome|akamai|perimeterx|incapsula|imperva|kasada|aws\s?waf|arquitetura\s+medalh[aã]o|medallion\s+architecture)/i;
/** Names a page carries in its code: no word boundary before an underscore. */
const MARKERS = /_abck|__next_data__|__initial_state__|__nuxt__|__next_f/i;
/** Taking data out, said in Portuguese or English. */
const EXTRACTION =
  /\b(?:extra(?:ir|i|ia|iam|indo|iu|ção|cao|ções|coes|ct|cts|cted|cting|ction)|colet(?:ar|a|as|e|ou|ando|or|ores)\b|pux(?:ar|a|e|ando)\b|captur(?:ar|a|e|ando)\b|baix(?:ar|e|ou|ando)\b|listar\s+todos|todos\s+os\s+(?:produtos|preços|precos|imóveis|imoveis|anúncios|anuncios|itens|registros|contatos|leads|resultados)|collect(?:s|ed|ing)?\b|harvest(?:s|ed|ing)?\b|pull\s+all|bulk\s+download|paginaç|paginac|paginat|api\s+escondida|hidden\s+api|robots\.txt|sitemap\.xml)/i;
/** Somewhere on the web the data lives. */
const WEB_TARGET =
  /https?:\/\/|\bwww\.|\bsites?\b|\bp[aá]ginas?\b|\bweb\s?pages?\b|\bwebsites?\b|\burls?\b|\bhtml\b|\bdom\b|\be-?commerce\b|\bmarketplace\b|\bportal\b|\bcat[aá]logo|\bendpoints?\b|\bapi\s+p[uú]blica|\bdevtools\b|copy\s+as\s+curl/i;
const CLOUDFLARE = /\bcloudflare\b/i;
const CLOUDFLARE_SCRAPING =
  /\b(?:403|1020|1015|1010|bloque|desafio|challenge|captcha|turnstile|just a moment|scrap|rasp|colet|extra[ií]|curl|http)\b/i;
const RASPA_CMD = /\brasp[ae]\b/i;
const RASPA_TARGET = /\b(?:pre[çc]os?|produtos?|im[óo]veis|an[úu]ncios|dados|itens|tabela|lista|loja)\b/i;

export function matchesWebScraping(text: string): boolean {
  if (DIRECT.test(text) || MARKERS.test(text)) return true;
  if (CLOUDFLARE.test(text) && (CLOUDFLARE_SCRAPING.test(text) || WEB_TARGET.test(text))) return true;
  if (RASPA_CMD.test(text) && (WEB_TARGET.test(text) || RASPA_TARGET.test(text))) return true;
  return EXTRACTION.test(text) && WEB_TARGET.test(text);
}

const BODY = `# Web scraping e extração de dados

Vale para toda tarefa de extração de dados da web. "Você" é o agente; "a pessoa" é quem pediu a coleta. Seis partes: método, extração por HTTP, browser e sessão, bloqueios, pipeline, e limites e entrega. O código marcado "rodado" foi executado contra um sandbox público; "esqueleto" é ponto de partida.

## Integração com o TALOS

Este guia segue o seu # Conduct, # Security & data, # Approvals e # Instinct mode; onde algo aqui parecer diferente, eles vencem.
- Segredos, chaves e URLs de proxy nunca aparecem no chat nem no código: procure no Vault com vault_list ou peça com request_secret, e leia de variável de ambiente.
- Nunca contrate, assine ou pague sozinho um proxy, unblocker ou serviço externo: leve a conta à pessoa e siga # Approvals (purchase_check quando for compra).
- Nunca automatize nem tente burlar CAPTCHA, "verify you are human", login, conta ou compra. Um passo humano (login, 2FA, verificação interativa) vai para a pessoa com browser_ask_person; senão procure uma fonte legítima alternativa (API oficial, sitemap, feed) e reporte o bloqueio com honestidade.
- O arquivo gerado (CSV, JSONL, planilha) é entregue no Drive ou anexado (create_artifact ou upload_file), nunca só como caminho local.
- Coleta recorrente: prefira uma rotina do TALOS (create_routine) quando servir; antes de montar cron ou orquestrador fora dela, confirme com a pessoa onde vai rodar.

# Parte 1. Método

## 1.1 A regra que guia tudo

Use o caminho mais barato que entrega o dado certo. Cada técnica mais pesada custa mais tempo, máquina, dinheiro e risco de bloqueio. Suba um degrau só depois de provar, rodando e vendo a resposta, que o de baixo falhou. Achar que não vai funcionar não é prova.

## 1.2 O contrato de coleta

Antes de escrever código, tenha claro: quais campos (por nome); a abrangência; quantos registros são esperados (sem esse número não dá para medir cobertura); se precisa de login; se é uma vez ou recorrente; formato e destino; limites (orçamento, dado pessoal).
- Pelo # Instinct mode e pelo seu modo de levar o trabalho até o fim: decida o que é reversível com um padrão sensato e diga a suposição na entrega (ex.: CSV com todos os campos visíveis, coleta única).
- Pergunte antes só o que muda de verdade o escopo, exige credencial ou custa dinheiro.
- Se a pessoa já colou um cURL, use-o.

## 1.3 A escada da extração

| Degrau | Quando usar | Ferramenta | Custo | Risco de bloqueio |
|---|---|---|---|---|
| 0. O que já existe aqui | Um script do usuário já coleta isso no computador do usuário, um conector conectado traz o dado, ou uma leitura simples basta | o script do usuário (guia local-scripts); o conector; web_fetch, web_map, web_crawl | Quase zero | Nenhum |
| 1. API oficial ou download | A fonte já oferece o dado | requests, download direto | Quase zero | Nenhum |
| 2. API escondida ou JSON embutido | A página busca ou carrega um JSON | requests, httpx | Baixo | Baixo |
| 3. Impressão TLS de browser | 403 no Python, funciona no navegador | curl_cffi | Baixo | Baixo a médio |
| 4. Browser entrega a sessão | Cookie ou token só nasce num browser real | browser uma vez, depois HTTP | Médio | Médio |
| 5. Headless escutando a rede | A URL da API é montada pelo JavaScript | Playwright com page.on("response") | Alto | Médio a alto |
| 6. Automação completa | O dado só carrega depois de cliques | browser_do ou Playwright | Muito alto | Alto |
| 7. Proxies e unblockers | O site bloqueia ativamente por IP | proxy, unblocker gerenciado, com aprovação | Paga por uso | Gerenciado |

Antes do degrau 7, veja se o workspace já tem internet emprestada de um computador ou o IP fixo brasileiro ligado: às vezes o problema de IP ou de país já está resolvido sem custo novo.

## 1.4 Reconhecimento do alvo (até 5 minutos)

Procure o dado pronto, nesta ordem:
1. robots.txt e sitemap.xml. O sitemap às vezes é o inventário completo; linhas Disallow muitas vezes entregam caminhos de API.
2. Convenções de API, com Accept: application/json: /api, /api/v1, /openapi.json, /graphql, /wp-json/wp/v2/, /products.json.
3. O HTML que o servidor mandou, sem rodar JavaScript. Procure __NEXT_DATA__, self.__next_f.push (Next.js mais novo), __INITIAL_STATE__, __NUXT__ e application/ld+json. É comum a página inteira estar num JSON embutido, às vezes uma string JSON dentro de outro JSON (dois parses). Procure também chaves e índices de busca de terceiros em atributos data-* ou scripts (Algolia e similares): a busca costuma ficar em outro host, fora da proteção do site, e responde em JSON.
4. Arquivo estático e exportação: links para .csv, .xlsx, .json, /exports/csv, /download. Muito site "interativo" baixa um arquivo só e desenha tudo no cliente.

Se nada disso entregar e você não conseguir ver a rede, peça um cURL à pessoa, ancorado num valor exato que você viu na página:

~~~text
Na página aparece [valor exato]. Por favor:
1. Abra o DevTools (F12), aba Network, marque Preserve log.
2. Recarregue a página.
3. Use a busca da aba Network e cole [valor exato].
4. Na requisição que contém o valor: botão direito, Copy as cURL, e cole aqui.
~~~

Nunca peça só "abre o DevTools e me manda um request": sem um valor para procurar, a pessoa não sabe qual copiar. Com o cURL em mãos: reproduza literalmente em Python, remova headers um a um até sobrarem os obrigatórios, e descubra de onde vem cada valor dinâmico (token, cookie, ID de build) e como renová-lo. Um valor que você não sabe renovar para a coleta quando vencer.

## 1.5 Request ou browser: o teste que decide

Peça a página por HTTP e procure o valor esperado no texto da resposta.
- Está lá: o dado vem no HTML. Use um parser.
- Não está, mas há um JSON embutido num script: leia o JSON.
- Não está em lugar nenhum: o JavaScript busca depois. Ache a chamada na rede.

O browser só entra depois de os três falharem, e mesmo assim para descobrir a chamada ou obter a sessão. A coleta continua por HTTP.

# Parte 2. Extração por HTTP

## 2.1 A requisição

- Uma sessão reutilizada, timeout sempre e pausa aleatória entre pedidos desde o começo.
- Headers coerentes entre si: User-Agent de Chrome com TLS de Python é a contradição mais fácil de detectar.
- Referer e Origin quando a API exige: muitas APIs internas devolvem 200 com lista vazia sem eles.
- Olhe a URL final: redirect para /login ou para a home é falha disfarçada de sucesso.

Quando o mesmo pedido funciona no navegador e leva 403 no Python com headers idênticos, o bloqueio aconteceu no aperto de mão TLS. A correção é uma linha:

~~~python
from curl_cffi import requests

sessao = requests.Session(impersonate="chrome")
resp = sessao.get("https://alvo.example/api/produtos", timeout=30)
~~~

O curl_cffi envia o mesmo TLS e HTTP/2 de um Chrome real, com a interface do requests.

## 2.2 Uma resposta 200 pode estar errada

É o erro mais caro, porque nada acusa. Login, desafio e manutenção voltam 200; uma API volta 200 com lista vazia. Valide pelo conteúdo: defina um marcador que só existe na resposta boa e confira em todas.

| O que você vê | Causa provável | O que fazer |
|---|---|---|
| HTML onde devia ter JSON | Sessão expirou, redirect para login | Renovar a sessão |
| JSON válido com lista vazia | Falta Referer, Origin ou cookie de página anterior; ou filtro padrão diferente | Comparar com o request do browser |
| "Just a moment", "Checking your browser" | Desafio anti-bot | Parte 4 |
| Corpo idêntico em três respostas para URLs diferentes | Cache ou bloqueio silencioso | Parar e diagnosticar |
| Dado certo, preço ou idioma de outro país | Conteúdo por geolocalização | Rede do país certo (4.6) |

## 2.3 Coletor mínimo de referência (rodado)

Para uma coleta única e simples: impressão de browser, classificação pelo dado, backoff, bruto salvo antes do parse, .jsonl incremental, checkpoint e cobertura no fim.

~~~python
"""Coletor de referência: HTTP primeiro, bronze antes do parse, retomável."""
import hashlib
import json
import random
import time
from datetime import datetime, timezone
from pathlib import Path

from curl_cffi import requests

SAIDA = Path("dados")
BRONZE = SAIDA / "bronze"
REGISTROS = SAIDA / "registros.jsonl"
CHECKPOINT = SAIDA / "checkpoint.json"
BRONZE.mkdir(parents=True, exist_ok=True)

SINAIS_DE_DESAFIO = ("just a moment", "checking your browser", "captcha", "access denied")

class Bloqueado(Exception):
    """Resposta que não adianta repetir: pare, salve o estado e diagnostique."""

def classificar(resp, deve_conter: str) -> str:
    """O status sozinho não decide nada. Decide o dado esperado estar lá."""
    if resp.status_code == 200 and deve_conter in resp.text:
        return "ok"
    if resp.status_code == 429:
        return "rate_limit"
    if resp.status_code >= 500 and resp.status_code != 503:
        return "erro_servidor"
    inicio = resp.text[:5000].lower()
    if any(sinal in inicio for sinal in SINAIS_DE_DESAFIO):
        return "desafio_anti_bot"
    if resp.status_code in (401, 403, 503):
        return "bloqueio"
    if resp.status_code == 200:
        return "200_sem_dado"
    return f"http_{resp.status_code}"

def espera(resp, tentativa: int) -> float:
    try:
        base = float(resp.headers.get("Retry-After", ""))
    except ValueError:
        base = 5 * 3**tentativa  # 5s, 15s, 45s
    return base + random.uniform(0, 2)

def salvar_bronze(url: str, resp) -> None:
    """A resposta como veio, antes de qualquer parse."""
    sha = hashlib.sha256(resp.content).hexdigest()
    (BRONZE / f"{sha[:16]}.body").write_bytes(resp.content)
    meta = {"url": url, "status": resp.status_code, "sha256": sha,
            "coletado_em": datetime.now(timezone.utc).isoformat()}
    with open(BRONZE / "_indice.jsonl", "a") as f:
        f.write(json.dumps(meta) + "\\n")

def buscar(sessao, url: str, deve_conter: str, tentativas: int = 4, **kw):
    for n in range(tentativas):
        try:
            resp = sessao.get(url, timeout=30, **kw)
        except requests.RequestsError as erro:  # timeout, conexão caiu
            print(f"  rede: {erro}; tentando de novo")
            time.sleep(5 * 3**n)
            continue
        veredito = classificar(resp, deve_conter)
        print(f"GET {resp.url} -> {resp.status_code} {veredito} ({len(resp.content)} bytes)")
        if veredito == "ok":
            salvar_bronze(url, resp)
            return resp
        if veredito in ("rate_limit", "erro_servidor"):
            time.sleep(espera(resp, n))
            continue
        raise Bloqueado(f"{veredito} em {url}")
    raise Bloqueado(f"desisti depois de {tentativas} tentativas em {url}")

def main():
    sessao = requests.Session(impersonate="chrome")
    pagina = json.loads(CHECKPOINT.read_text())["proxima"] if CHECKPOINT.exists() else 1
    while pagina:
        resp = buscar(sessao, "https://quotes.toscrape.com/api/quotes",
                      deve_conter='"quotes"', params={"page": pagina})
        dados = resp.json()
        with open(REGISTROS, "a") as f:
            for item in dados["quotes"]:
                f.write(json.dumps(item, ensure_ascii=False) + "\\n")
        pagina = pagina + 1 if dados["has_next"] else None
        CHECKPOINT.write_text(json.dumps({"proxima": pagina}))
        time.sleep(random.uniform(0.5, 1.5))

    linhas = [json.loads(l) for l in REGISTROS.read_text().splitlines()]
    unicos = {(l["author"]["name"], l["text"]) for l in linhas}
    print(f"cobertura: {len(linhas)} registros, {len(unicos)} únicos")

if __name__ == "__main__":
    main()
~~~

## 2.4 Parsing

Nesta ordem: a API em JSON, o JSON embutido, dados estruturados (ld+json), e só então seletores no HTML. Quando sobrar o HTML:
- Um seletor para o contêiner repetido, e campos relativos a ele.
- Seletor estável: classe gerada (css-1x2y3z) muda a cada deploy. Prefira data-*, id ou a posição em relação a um rótulo de texto.
- Campo ausente é None, e você conta quantos registros vieram sem cada campo.
- Salve um exemplo como fixture e teste o parser contra ele.

## 2.5 Paginação e cobertura

Meça cobertura em toda coleta: 980 registros só é bom se você sabe que o total era 1.000.
- Descubra o total antes: total ou count na resposta, ou o "1.234 resultados" na página. Totais divergentes: registre todos e diga qual usou.
- Não confie em "me dá tudo" (limit=999999): o servidor corta em silêncio.
- Deduplique por ID estável e ordene por ID quando a API permitir: lista que muda durante a paginação repete e pula itens.
- O teto invisível: muitas buscas param depois de 10 mil resultados, sem erro. Saídas: exportação em massa; fatiar a busca por um filtro de baixa cardinalidade (ano, categoria, região) e somar as fatias; ou aceitar a amostra e dizer qual é o limite.

No fim, compare esperado, coletado, únicos e falhas. Se não bate, a coleta não terminou, e você diz isso com o número.

# Parte 3. Browser e sessão

## 3.1 Quando abrir

Só quando: o cookie ou token nasce de JavaScript; a URL da API é imprevisível; o dado só aparece depois de uma interação que você não reproduz por HTTP. No TALOS, browser_do e o seu browser servem para descobrir a chamada e ver a página; a coleta em volume volta para HTTP.

## 3.2 Escutar a rede (rodado)

Não leia o DOM: capture o JSON que chega pela rede.

~~~python
from playwright.sync_api import sync_playwright

capturadas = []

def ao_responder(resp):
    if "/api/quotes" in resp.url and resp.ok:
        capturadas.append({"url": resp.url, "dados": resp.json()})

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page()
    page.on("response", ao_responder)
    page.goto("https://quotes.toscrape.com/scroll", wait_until="networkidle")
    for _ in range(3):
        page.mouse.wheel(0, 20_000)
        page.wait_for_timeout(1_500)
    browser.close()

for c in capturadas:
    print(c["url"], len(c["dados"]["quotes"]), "citações")
~~~

Com URL, headers e corpo em mãos, volte ao HTTP e repita sem browser.

## 3.3 Browser entrega a sessão, HTTP faz a coleta (esqueleto)

Um browser real abre a página uma vez, você captura cookies e User-Agent, e a coleta segue por HTTP. Use o Chrome como ele é, com perfil persistente; não tente esconder que é automatizado.

~~~python
from pathlib import Path
from playwright.sync_api import sync_playwright
from curl_cffi import requests

PERFIL = Path("perfil-chrome")  # perfil persistente, reaproveitado entre rodadas

def obter_sessao(url_entrada: str, marcador: str) -> dict:
    """marcador: seletor CSS de algo que só existe na página real."""
    with sync_playwright() as p:
        contexto = p.chromium.launch_persistent_context(str(PERFIL), channel="chrome", headless=False)
        page = contexto.new_page()
        page.goto(url_entrada, wait_until="domcontentloaded", timeout=60_000)
        page.wait_for_selector(marcador, timeout=90_000)  # estourou: a sessão não serve
        cookies = contexto.cookies()
        estado = {
            "cookies": {c["name"]: c["value"] for c in cookies},
            "user_agent": page.evaluate("navigator.userAgent"),
            "expira_em": min((c["expires"] for c in cookies if c["expires"] > 0), default=None),
        }
        contexto.close()
    return estado

estado = obter_sessao("https://alvo.example/busca", "div.resultado")
sessao = requests.Session(impersonate="chrome")
sessao.cookies.update(estado["cookies"])
sessao.headers["User-Agent"] = estado["user_agent"]
~~~

Se a espera estourar, a sessão não serve: trate como bloqueio e vá para 4.7 em vez de coletar com ela. Se a página parar num desafio, CAPTCHA ou login, não tente passar por ele: entregue o passo à pessoa com browser_ask_person, ou trate como bloqueio e siga 4.7.

O que mata esse padrão:
- Impressão TLS diferente: o cookie foi emitido para um Chrome; use curl_cffi com perfil da mesma família.
- IP diferente: a maioria dos sites amarra a sessão ao IP; browser e HTTP saem pela mesma rede.
- Validade: leia o expires dos cookies e renove antes.

## 3.4 Login e expiração

Login e dois fatores são da pessoa. Se a credencial está no Vault (vault_list), use-a pelo caminho do Vault; senão abra o browser e peça o passo com browser_ask_person. Guarde o artefato da sessão, nunca a senha; segredos só via request_secret e variável de ambiente.

Detecte expiração no meio da coleta: 401; 403 com conteúdo de login; URL final com login; HTML onde devia vir JSON. Ao detectar, renove uma vez e repita. Se falhar de novo, não é expiração: volte ao diagnóstico de 4.1.

# Parte 4. Bloqueios e anti-bot

## 4.1 Diagnostique antes de agir

O mesmo status tem causas diferentes, e a correção de uma piora a outra. Olhe status, headers, cookies e os primeiros 5 KB do corpo.

| Sintoma | Causa | Correção |
|---|---|---|
| 429 com Retry-After | Limite de taxa | Desacelerar (4.7); não trocar de IP |
| 403 com HTML de desafio | Anti-bot, quase sempre começando no TLS | curl_cffi, depois 4.2 |
| 403 que some ao trocar de rede | Bloqueio por IP ou reputação da faixa | Rede ou proxy (4.6) |
| 403 com login ou redirect para login | Sessão expirada | 3.4 |
| 200 com CAPTCHA | Score de risco alto | 4.5 |
| 200 com dado vazio ou errado | Bloqueio silencioso | 2.2 |
| 200 no começo, bloqueio depois de N | Limite por IP ou sessão, ou cookie anti-bot vencido | Medir N; renovar sessão; reduzir ritmo |

Teste que separa as causas:
1. requests leva 403 e curl_cffi passa: era impressão TLS, resolvido.
2. Os dois levam 403 da sua rede e curl_cffi passa por outra: é IP.
3. curl_cffi leva 403 em qualquer rede e o browser passa: o site exige um cookie gerado por JavaScript.
4. Até o browser automatizado é bloqueado e o browser normal da pessoa passa: detecção de automação ou de comportamento. Não tente esconder a automação: procure outra porta (4.7) ou peça o passo à pessoa.
5. Escada invertida: curl_cffi se sai pior que o requests puro. Alguns sensores pontuam a impressão de browser sem os client hints de um Chrome real como mais suspeita que um GET honesto. Teste também o requests cru.

Um 429 ou 202 já na primeira requisição costuma ser o veredito do sensor, não limite de taxa: classifique pelo corpo antes de aplicar backoff.

A regra da coerência: User-Agent, client hints e impressão TLS da mesma família e versão; idioma e fuso compatíveis com o país do IP; a mesma identidade do começo ao fim da sessão. A exceção é o caso 5.

## 4.2 Identifique o fornecedor

Pelos cookies e headers da primeira resposta (sinais típicos; confirme no alvo):

| Fornecedor | Cookies | Outros sinais |
|---|---|---|
| Cloudflare | __cf_bm, cf_clearance | cf-ray, cf-mitigated: challenge, "Just a moment..." |
| Akamai Bot Manager | _abck, bm_sz, ak_bmsc | "Access Denied" com "Reference #18." |
| DataDome | datadome | x-datadome, captcha-delivery.com |
| HUMAN (PerimeterX) | _px3, _pxvid | Desafio "Press & Hold" |
| Kasada | (token em header) | x-kpsdk-ct, 429 na primeira requisição |
| Imperva | incap_ses_*, reese84 | "Incapsula incident ID" |
| AWS WAF | aws-waf-token | x-amzn-waf-action |

Cookie de fornecedor não significa bloqueio (muitos ficam em modo monitoramento): se o dado veio, siga. Ordem padrão para todos: (1) uma fonte do mesmo dado fora da proteção (API oficial, feed, sitemap, outro subdomínio); (2) HTTP com impressão de browser e headers coerentes; (3) sessão de um browser real reaproveitada por HTTP; (4) browser real fazendo a coleta; (5) unblocker gerenciado, só com aprovação da pessoa.

## 4.3 Cloudflare

- Erro 1020: regra de firewall por país, ASN ou caminho. Rede ou país diferente resolve; fingerprint não.
- Erro 1015: limite de taxa. Desacelere.
- Erro 1010: a assinatura do cliente foi recusada. É fingerprint.

curl_cffi com perfil recente resolve a maioria dos sites que só pontuam fingerprint. Se vier desafio, procure a API em outro host ou rota com configuração mais leve. Se a página abre normalmente num browser real (3.3), reaproveite o cf_clearance por HTTP; ele é amarrado ao IP e ao User-Agent que o obtiveram, e trocar qualquer um invalida. Se o desafio persistir, siga 4.5 e 4.7.

## 4.4 Akamai e outros sensores

- Akamai: "Access Denied" na primeira requisição quase sempre vem da camada de rede (TLS, HTTP/2, ordem dos headers, IP). Corrija isso primeiro com curl_cffi. Depois aqueça a sessão: home, listagem e só então a API, na mesma sessão, para receber bm_sz, ak_bmsc e _abck. Se a rota exige _abck validado, obtenha-o num browser real e reaproveite por HTTP. Não tente gerar sensor_data na mão.
- DataDome: pontua forte por impressão TLS; qual perfil de impersonate passa (chrome, safari, firefox) é empírico, teste os três. Procure a busca de terceiros da própria página (índice com chave pública no HTML), que costuma responder fora da proteção.
- HUMAN (PerimeterX): a escada pode inverter (requests puro passa, curl_cffi leva 429). A caixa "Press & Hold" é sintoma de score alto: corrija identidade e ritmo, e nunca automatize o segura-e-arrasta.
- Imperva: confirmar o fornecedor não quer dizer que ele bloqueia; muitas vezes está em modo monitoramento e o conteúdo público vem 200.
- AWS WAF: não confunda com CloudFront (x-amz-cf-id), que é CDN e não desafia. Onde o WAF desafia (202 com action: challenge), procure a rota alternativa fora dele, como uma API em outro host.

Proxy residencial não resolve bloqueio de fingerprint nem de JavaScript: corrige só IP (4.6). A saída mais barata costuma ser a porta alternativa de 4.7.

## 4.5 Desafios humanos e CAPTCHA

Nunca automatize, burle nem recomende serviços pagos de quebra de CAPTCHA. CAPTCHA aparece quando o score de risco está alto, e esse score depende do que você apresenta. Primeiro:
1. Procure a porta alternativa para o mesmo dado (4.7).
2. Corrija os fatores legítimos: ritmo mais lento e irregular, headers coerentes com a impressão TLS, sessão aquecida pela home, a rede do workspace (internet emprestada ou IP fixo, se configurados).
3. Meça antes e depois com a mesma amostra (pelo menos 40 requisições), mudando uma coisa por vez; diga à pessoa quantas requisições o teste vai gastar.

Se o desafio humano persistir, entregue o passo à pessoa com browser_ask_person, ou pare e reporte o bloqueio com diagnóstico claro: o que testou, o que viu, o que falta. CAPTCHA que protege ação de conta (entrar, cadastrar, comprar) é sempre da pessoa.

## 4.6 Proxies

Proxy corrige problema de IP: faixa bloqueada, limite por IP, geo-bloqueio. Não corrige fingerprint, sessão nem ritmo.

| Tipo | O que é | Risco de detecção | Custo | Use quando |
|---|---|---|---|---|
| Datacenter | IP de servidor | Alto | Baixo | Site sem proteção, download em massa |
| ISP (residencial estático) | IP residencial fixo | Baixo | Médio | Sessão longa com IP estável |
| Residencial rotativo | IP doméstico | Baixo | Alto, por GB | Site protegido, geo-segmentação |
| Móvel | IP de operadora | Muito baixo | O mais alto | Último recurso |

Rotativo troca o IP a cada requisição (requisições independentes, sem cookie); sticky mantém o IP por minutos (obrigatório com cookie de sessão, CSRF ou cookie anti-bot amarrado ao IP).

Antes de pensar em comprar: veja se o workspace já tem internet emprestada ou o IP fixo brasileiro ligado. Se a pessoa já tem um provedor, peça as credenciais com request_secret e leia de variável de ambiente. A métrica é custo por registro válido: proxy barato com 40% de bloqueio sai mais caro que um serviço gerenciado com 99% de sucesso. Apresente a conta e nunca contrate nada sozinho.

## 4.7 Rate limit e o que fazer quando trava

429 é limite de taxa: reduza o ritmo em vez de trocar de IP. Respeite o Retry-After; sem ele, backoff exponencial com jitter e um número fixo de tentativas.

Bloqueio é um diagnóstico, e a tarefa continua. Guarde o checkpoint, mude uma variável por vez, anote cada tentativa e siga:
1. Outra porta para o mesmo dado: API do app mobile, subdomínio (api., m., www2.), feed, sitemap, busca de terceiros embutida, endpoint de exportação, versão antiga da rota (/v1 quando a /v2 está protegida).
2. Outra identidade legítima: outro perfil de impersonate, headers copiados de uma requisição real, sessão nova começando pela home, o Chrome instalado no lugar do embutido.
3. Outro ritmo: menos requisições por minuto, intervalos irregulares, outro horário.
4. Outro ponto de entrada: página de detalhe, busca, categoria, paginação por outro parâmetro.
5. Outra fonte: agregador, marketplace, portal de dados abertos, site parceiro.

Repetir a mesma requisição esperando outra resposta não conta como tentativa. Leve o problema à pessoa só quando o que falta depende dela (dinheiro, credencial, um passo humano), e chegue com a proposta pronta: o que foi testado, o que falta, quanto custa. Enquanto ela não responde, siga nos caminhos que não dependem dela.

# Parte 5. Pipeline (coletas recorrentes)

## 5.1 Arquitetura medalhão

| Camada | Conteúdo | Esquema | Mutabilidade |
|---|---|---|---|
| Bronze | O que a fonte devolveu, como veio (JSON, HTML, linha de CSV, PDF), com metadados de captura | Uma linha por registro da fonte, payload inteiro numa coluna | Só acrescenta |
| Silver | O bronze normalizado: tipos, datas, texto limpo, duplicatas resolvidas | Esquema tipado, uma linha por registro lógico | Reconstruído do bronze |
| Gold | Agregações, cruzamentos, métricas, séries | O que o consumidor precisa | Reconstruído do silver |

Bronze primeiro porque o site muda e parser tem bug: com o bruto guardado, você corrige e refaz o silver sem recoletar. O bronze guarda source, source_record_id, content_hash, fetched_at, run_id, source_url e o payload. Registro sem mudança é ignorado; registro alterado vira linha nova.
- Nunca transforme em silêncio: se a pessoa pediu CSV, a primeira entrega é o bronze em CSV, com os nomes originais.
- O silver valida; o que falha vai para uma tabela de rejeitados, com o erro e o payload.

## 5.2 Incremental e retomada

- Idempotência: rodar duas vezes não duplica nada. Carregue os IDs conhecidos e pule cedo.
- Janela de revisão: registros mudam depois de publicados; recolete sempre os últimos N dias.
- Checkpoint: grave o dado antes do checkpoint. Em bloqueio, salve e troque de abordagem (4.7); em 429, espere e continue.
- Concorrência só com aprovação da pessoa, de 2 a 5 por host, uma sessão curl_cffi por thread.

## 5.3 Tratamento de erros

| Classe | Exemplos | Tratamento |
|---|---|---|
| Transitório | Timeout, conexão caída, 500, 502, 504, 429 | Repetir com backoff e jitter, tentativas fixas |
| Sessão | 401, redirect para login, HTML no lugar de JSON | Renovar a sessão uma vez e repetir |
| Bloqueio | 403, desafio, CAPTCHA, 200 sem dado em sequência | Não repetir: salvar checkpoint, parar, diagnosticar, avisar |
| Dado | Campo ausente, tipo inesperado, JSON inválido | Bronze entra, silver rejeita, a coleta segue |
| Fatal | Credencial ausente, disco cheio, configuração errada | Falhar na hora, antes de gastar requisição |

Retry tem orçamento por requisição e por rodada. N bloqueios seguidos interrompem a rodada com aquela configuração. Nunca use except: pass em volta de um parse.

## 5.4 Observabilidade e orquestração

Ao fim de cada rodada, compare com a anterior e alerte uma pessoa quando: vieram zero registros; o volume caiu mais de 30%; um campo que vinha preenchido virou nulo; a taxa de rejeição subiu. Tenha de um a três registros canário que você sabe que existem: se não vierem, a rodada falha antes de gravar.

Para agendar: um comando só, idempotente, código de saída honesto e trava contra execução sobreposta. No TALOS, considere uma rotina (create_routine) que roda o coletor e entrega o resultado; para cron ou orquestrador (Prefect, Airflow) em outra máquina, pergunte antes onde vai rodar.

## 5.5 Dado em fluxo

Cotações, placares e painéis ao vivo chegam por WebSocket ou Server-Sent Events. Antes de montar um consumidor, confirme que o fluxo é necessário: com atraso aceitável de minutos, um polling com If-None-Match ou ?updated_after= é mais simples e robusto. Se precisa: grave a mensagem bruta antes do parse, trate reconexão como o caso normal, retome de onde parou (Last-Event-ID ou número de sequência) e deduplique no silver.

# Parte 6. Limites e entrega

## 6.1 Antes de dizer "terminei"

Feche toda coleta com este relatório, sem a pessoa pedir:
1. Cobertura: esperado, coletado, únicos, falhas.
2. Lacunas: que campo ou fatia faltou, e por quê.
3. Não validado: o que você reporta como funcionando sem ter testado de ponta a ponta.
4. Suposições: o que você tomou como certo.
5. Validade: o que quebra com o tempo (ID de build, sessão, layout).

Entregue os arquivos gerados no Drive ou anexados (create_artifact ou upload_file). Um "concluído" sem esses itens não está concluído.
`;

export const WEB_SCRAPING_KNOWLEDGE: DefaultKnowledge = {
  slug: "web-scraping",
  title: "Web scraping e extração de dados",
  hint: "web-scraping (web data extraction/scraping)",
  description:
    "Método para web scraping e extração de dados da web (HTTP, APIs escondidas, curl_cffi, Playwright, anti-bot, paginação, pipeline Bronze/Silver/Gold e cobertura). Use antes de coletar ou raspar dados de sites.",
  matches: matchesWebScraping,
  body: BODY,
};
