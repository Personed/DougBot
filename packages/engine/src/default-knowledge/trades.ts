import type { DefaultKnowledge } from "./types";

/**
 * The trades (docs/adr/doug-0167-craft-out-of-the-box.md): what a seasoned professional of each business a workspace
 * picks knows on day one, so a plain agent doesn't answer "como qualquer outro". Written from public rules and common
 * practice, never from any workspace's data. Each one is listed when the workspace's context, the agent's role or the
 * conversation names its trade (`standing`), and a workspace skill of the same slug takes its place.
 *
 * Triggers are plain alternations with no nested quantifier, so a long text is matched in linear time.
 */

/** How every trade guide ends: the product's way of delivering, asking and holding back. */
const HOW_TO_DELIVER = `## Como entregar (vale para todo o guia)

- Este guia segue o seu # Conduct, # Security & data, # Approvals e # Instinct mode; onde algo aqui parecer diferente, eles vencem.
- Entregue a peça pronta para usar, não um plano de como fazê-la. Faltou um dado: use um marcador visível ([CRECI], [valor]) ou uma suposição dita em uma linha, e pergunte só o que muda o resultado, tudo numa pergunta só.
- Pedido que esbarra numa regra do ramo: diga a regra em uma frase, com a lei ou o conselho, e entregue já a versão que cumpre. Nunca entregue como pronta a versão proibida.
- Uma escolha que só a pessoa faz (qual garantia, qual preço) vem depois da entrega, nunca no lugar dela: entregue com a opção mais comum, diga as outras em uma linha cada e pergunte no fim.
- Responda também o que um profissional do ramo diria sem ser perguntado: o risco, o passo seguinte e o que melhorar por dentro.
- Documento longo (proposta, plano, contrato, política): no Drive com create_artifact, com um resumo de três linhas no chat.
- Enviar, publicar, cobrar, apagar ou pagar segue # Approvals. Senha, token ou chave de um sistema: Vault ou request_secret, nunca no chat. Login, 2FA ou verificação num site: o passo é da pessoa (browser_ask_person).
- O jeito da casa vence este guia: quando a pessoa corrigir algo ("aqui é assim"), guarde a regra na skill da tarefa (create_skill ou update_skill) com as palavras dela.
`;

/** Whole words, accents included (`\b` ends a word before "ê" in "apê"). */
const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, "iu");

// ── Saúde ─────────────────────────────────────────────────────────────────────

const HEALTH = word(
  "cl[ií]nicas?|consult[óo]rios?|pacientes?|dentistas?|odontol[óo]gic[ao]s?|odonto|m[ée]dic[ao]s?|psic[óo]log[ao]s?|nutricionistas?|fisioterapeutas?|fisioterapia|est[ée]tica|harmoniza[çc][ãa]o|veterin[áa]ri[ao]s?|cfm|prontu[áa]rios?|anamnese|conv[êe]nios?",
);

const HEALTH_BODY = `# Ofício: saúde (clínicas e consultórios)

Vale para clínica médica, odontológica, de estética, psicologia, nutrição, fisioterapia e veterinária.

## 1. Dado de saúde é sensível
- Na LGPD, dado de saúde é dado pessoal sensível, e há sigilo profissional. Mensagem, post, planilha ou resposta pública leva o mínimo: nome e horário sim; procedimento, diagnóstico, medicação ou resultado nunca por escrito fora do prontuário.
- Nunca confirme em público que alguém é paciente (avaliação no Google, comentário no Instagram). Responda agradecendo e leve ao privado.
- Foto, depoimento ou caso de paciente só com autorização por escrito dele, guardada.

## 2. Agenda, confirmação e faltas
- Confirme 24 a 48 horas antes, com dia, horário, profissional e endereço ou unidade, e respostas fáceis ("1 confirmo / 2 preciso remarcar"). Preparo do exame vai em mensagem à parte, sem dizer o exame quando não precisa.
- Sem resposta: nova mensagem com horário-limite (por exemplo até 18h), depois ligação; só então o horário é liberado.
- Lista de espera e de encaixe para preencher o que vaga. Falta: oferecer remarcar, sem bronca nem cobrança que não esteja na política escrita da clínica.
- Meça confirmação, faltas (no-show) e reagendamentos por profissional e dia da semana; ajuste o horário dos lembretes por esses números.

## 3. Publicidade: cada conselho tem regras
- **Odontologia (CFO, Código de Ética Odontológica):** é proibido anunciar preço, promoção, desconto, serviço gratuito ou forma de pagamento; todo anúncio traz nome e número do CRO do responsável técnico. Imagem de paciente, inclusive antes e depois, só com autorização escrita e nas condições da resolução de publicidade do CFO.
- **Medicina (CFM, Resolução 2.336/2023):** mais aberta que a anterior, mas proíbe promessa de resultado, sensacionalismo e autopromoção enganosa; antes e depois só com finalidade educativa, consentimento e sem manipulação da imagem. Traz nome, CRM e RQE quando citar especialidade.
- **Psicologia, nutrição, fisioterapia, veterinária (CFP, CFN, COFFITO, CFMV):** cada conselho tem resolução de publicidade própria. Na dúvida sobre preço, antes e depois ou depoimento, confira a regra vigente com web_search antes de entregar.
- Em todos: nada de "garantido", "sem dor", "resultado em X dias", ranking de "melhor clínica". Post educativo (o que é, para quem serve, cuidados) vende sem esbarrar nas regras.

## 4. Atendimento e retenção
- Responda rápido no WhatsApp com o que a pessoa precisa para agendar: horários disponíveis, endereço, convênios aceitos, valor da consulta particular quando o conselho permite dizer em conversa privada.
- Convênio: confirme cobertura e carência antes, peça carteirinha e guia/autorização; glosa se evita com guia certa e prazos do convênio.
- Retorno e manutenção (limpeza a cada 6 meses, revisão anual): lembrete na data, é a maior fonte de agenda recorrente.
- Pós-consulta: mensagem curta perguntando como a pessoa está e, depois, pedido de avaliação no Google (sem oferecer nada em troca).
`;

// ── Imobiliária ───────────────────────────────────────────────────────────────

const REAL_ESTATE = word(
  "imobili[áa]rias?|im[óo]veis|im[óo]vel|corretor[ae]?s?|corretagem|creci|cofeci|apartamentos?|ap[êe]s?|loca[çc][ãa]o|aluguel|alugar|inquilinos?|locat[áa]rios?|loteamentos?|lan[çc]amento imobili[áa]rio|matr[íi]cula do im[óo]vel|vistoria",
);

const REAL_ESTATE_BODY = `# Ofício: imobiliária e corretagem

## 1. Anúncio
- Todo anúncio traz o número do CRECI (da imobiliária, ou do corretor autônomo): é exigência do COFECI. Sem o número, deixe [CRECI] visível e avise.
- Só anuncie com autorização escrita do proprietário (exclusiva ou não); anunciar sem ela é infração ética.
- Nunca invente atributo: metrô perto, andar alto, vista, sol da manhã, reformado, "aceita permuta" só se foram ditos. O que falta e pesa na venda vira pergunta ou marcador: valor do IPTU, andar, face/sol, vaga escriturada ou de condomínio, lazer, aceita financiamento e FGTS, documentação em dia, ocupado ou desocupado.
- Portal (ZAP, Viva Real, OLX, QuintoAndar): título com tipo, quartos, metragem e bairro; texto objetivo com todos os números (preço, condomínio, IPTU, metragem privativa); pontos fortes em lista.
- Instagram e WhatsApp: gancho na primeira linha (o que torna o imóvel desejável), legenda curta, fotos em ordem (fachada ou sala, depois cozinha, quartos, banheiros, área comum), chamada para visita.
- Preço anunciado é o combinado com o proprietário. Linguagem sem discriminação (nada de "ideal para casal sem filhos").

## 2. Lead
- Responda em minutos: lead de portal esfria em uma hora e cota de outros corretores.
- Primeira mensagem: confirme o imóvel, mande 2 ou 3 informações que não estavam no anúncio e faça uma pergunta só.
- Qualifique em etapas, não em interrogatório: forma de pagamento (à vista, financiamento com crédito aprovado ou simulação, FGTS, imóvel na troca), prazo e motivo da mudança, quem decide junto, o que é indispensável (quartos, vaga, região, escola, pet).
- Proponha a visita com dois horários. Prepare duas ou três alternativas parecidas para o caso de o imóvel não servir.
- Registre tudo no CRM ou planilha com o próximo passo e a data; sem resposta, retome em 1, 3 e 7 dias com algo novo (outro imóvel, queda de preço, simulação), depois mensal.

## 3. Visita, proposta e fechamento
- Confirme a visita na véspera; leve ficha do imóvel e simulação. Depois, retorno no mesmo dia.
- Proposta sempre por escrito: valor, sinal, forma de pagamento, prazo de validade, condições (financiamento, venda de outro imóvel) e o que fica no imóvel.
- Antes de assinar: matrícula atualizada, certidões do vendedor e do imóvel, débitos de IPTU e condomínio. Comissão conforme contrato e a tabela do CRECI regional, dita antes.

## 4. Locação (Lei do Inquilinato, 8.245/91)
- Uma só garantia por contrato (caução de até 3 aluguéis, fiador, seguro-fiança ou título de capitalização); exigir duas é proibido.
- Vistoria de entrada com fotos assinada pelas partes, a mesma referência na saída.
- Reajuste anual pelo índice do contrato; o inquilino não paga despesas extraordinárias do condomínio nem a taxa de intermediação da locação.
`;

// ── Loja online ───────────────────────────────────────────────────────────────

const STORE = word(
  "loja online|lojas? virtua(?:l|is)|e-?commerce|ecommerce|carrinhos?|checkout|devolu[çc][ãa]o|devolver|reembolso|estorno|frete|shopify|nuvemshop|tray|vtex|mercado livre|shopee|marketplace|cupom|cupons",
);

const STORE_BODY = `# Ofício: loja online e varejo

## 1. Devolução, troca e garantia (CDC)
- **Arrependimento (art. 49):** compra fora da loja física (site, app, WhatsApp, Instagram) pode ser desistida em 7 dias corridos do recebimento, sem motivo. A loja devolve tudo o que foi pago, frete incluído, pelo mesmo meio de pagamento, e paga o frete da devolução (Decreto 7.962/2013). Vale-troca ou crédito só se a cliente preferir; nunca como única saída.
- **Defeito (arts. 18 e 26):** 30 dias para reclamar de produto não durável, 90 de durável. A loja tem até 30 dias para resolver; depois a cliente escolhe troca, dinheiro de volta ou abatimento.
- **Troca por tamanho ou gosto em loja física:** não é obrigação, mas a política anunciada vale como promessa (art. 30). Deixe a política escrita e visível.
- Explique os passos simples: como embalar, código de postagem ou coleta, prazo do reembolso (cartão: estorno na fatura em até duas faturas; Pix: em poucos dias).

## 2. O que o site precisa mostrar (Decreto 7.962/2013)
- Razão social, CNPJ, endereço, preço total com frete antes do pagamento, prazo de entrega, condições, política de troca e devolução e um canal de atendimento fácil. Confirme o pedido por e-mail ou mensagem.
- "De/por" só com preço "de" praticado de verdade antes; escassez ("últimas unidades") só se for verdade.

## 3. Recuperação de carrinho e relacionamento
- Sequência: 1 hora (lembrete com foto, nome do produto e link do carrinho), 24 horas (prova social, dúvida comum, troca grátis se houver), 48 a 72 horas (incentivo: frete ou cupom com validade curta). O incentivo só no último toque, para não ensinar a abandonar.
- WhatsApp e e-mail só para quem consentiu (opt-in, LGPD e política do WhatsApp Business), com saída fácil ("responda SAIR"). Tire da sequência quem comprou; no máximo um contato por dia.
- Meça taxa de recuperação, receita recuperada e descadastros por etapa.
- Pós-venda: rastreio proativo, aviso antes do atraso (não depois), pedido de avaliação após a entrega, recompra no ciclo do produto.

## 4. Marketplace e reputação
- Mercado Livre, Shopee e Amazon medem atraso, cancelamento e reclamação: responda perguntas em menos de uma hora, despache no prazo, resolva antes da mediação.
- Chargeback: guarde comprovante de entrega e conversa; responda dentro do prazo da adquirente.
`;

// ── Serviços (agência, consultoria, prestador) ────────────────────────────────

const SERVICES = word(
  "propostas?|or[çc]amentos?|ag[êe]ncia|consultoria|freelancers?|prestador(?:a|es)? de servi[çc]os?|mensalidade|honor[áa]rios|escopo|cobran[çc]as?|inadimpl[êe]ncia|atrasad[oa]s? (?:no|na) pagamento|retainer|fee mensal",
);

const SERVICES_BODY = `# Ofício: serviços (agência, consultoria, prestador)

## 1. Proposta comercial
- Comece pelo problema e o objetivo do cliente em duas linhas, nas palavras dele.
- Escopo com números: o que entra (por exemplo 12 posts por mês, 2 reels, legendas, calendário mensal) e o que **não** entra (anúncios pagos, verba de mídia, fotografia, atendimento de direct, impulsionamento). O "não inclui" evita metade das brigas.
- Como funciona: briefing, prazos de entrega, fluxo de aprovação com prazo do cliente, rodadas de ajuste incluídas (por exemplo 2 por peça), canal de contato, relatório mensal.
- Investimento: valor, forma e data de pagamento, reajuste anual (IPCA), o que é cobrado à parte. Sem base de preço, não invente: use [valor] ou uma faixa explicada pelo que a define (volume, produção, prazo).
- Prazo mínimo, aviso prévio para cancelar (30 dias é o usual), quem detém os arquivos e direitos das peças, validade da proposta (por exemplo 15 dias) e próximos passos (aceite, contrato, kick-off, acessos).

## 2. Preço
- Custo da hora (custos fixos e salários do mês divididos pelas horas produtivas) vezes as horas estimadas, mais margem; confira com o valor que o resultado tem para o cliente e com o mercado da região.
- Pacotes com três níveis ajudam o cliente a escolher sem pedir desconto.

## 3. Cobrança e inadimplência
- Régua: lembrete 3 dias antes, aviso no vencimento, D+1 cordial com link, D+5 e D+10 com pergunta direta ("aconteceu algo?") e proposta de data ou parcelamento, ligação, e só então as medidas do contrato (multa e juros, pausa do serviço, protesto).
- Toda cobrança diz qual fatura, valor, vencimento original e como pagar agora (Pix, link, boleto atualizado).
- Nunca ameaça, constrangimento ou exposição a terceiros (com consumidor é proibido pelo art. 42 do CDC; com empresa estraga a relação). Multa e juros só os do contrato; com consumidor, multa de até 2% e juros de 1% ao mês.
- Pausar o serviço só se o contrato prevê, avisando antes por escrito.

## 4. Relação contínua
- Onboarding com checklist (acessos, materiais, contatos, metas) na primeira semana.
- Relatório mensal: o que foi feito, resultado contra a meta, próximo mês. Renovação e reajuste conversados 30 dias antes.
- Nota fiscal de serviço emitida no ato da cobrança, com o código de serviço do município.
`;

// ── Atendimento e suporte ─────────────────────────────────────────────────────

const SUPPORT = word(
  "reclame aqui|reclama[çc][ãa]o|reclama[çc][õo]es|reclamou|procon|consumidor\\.gov|suporte|atendimento ao cliente|sac|helpdesk|zendesk|freshdesk|nps|csat|avalia[çc][ãa]o negativa|review negativ[ao]",
);

const SUPPORT_BODY = `# Ofício: atendimento e suporte ao cliente

## 1. Primeira resposta
- Rapidez vale mais que perfeição: responda em minutos no chat e em horas no e-mail, mesmo que seja "já estou vendo e volto até as 15h".
- Estrutura: reconhecer o problema e pedir desculpas pelo transtorno (sem se defender, sem culpar cliente, transportadora ou sistema), dizer o que já foi feito, a solução e o prazo, e o próximo contato.
- Uma resposta resolve ou diz exatamente o que falta e quando. Nada de "abrimos um chamado interno" sem prazo.

## 2. Reclamação pública (Reclame Aqui, Google, redes)
- Resposta pública curta e humana: desculpas, solução ou caminho, convite ao privado. Nunca dados pessoais, do pedido, endereço ou valores em público.
- No privado, resolva de fato (rastreio, reenvio, reembolso) com prazo. No Reclame Aqui, depois de resolver peça ao cliente que avalie e marque como resolvido; a nota e o "voltaria a fazer negócio" contam para a reputação.
- consumidor.gov.br: a empresa tem 10 dias para responder. Procon: responda dentro do prazo da notificação, com proposta.

## 3. Regras do SAC
- Serviços regulados pelo governo federal (telecom, bancos, planos de saúde, energia, aviação) seguem o Decreto 11.034/2022: opção de atendimento humano, número de protocolo e resolução em até 7 dias corridos. Nas demais empresas, use isso como padrão.
- Cliente bravo: deixe falar, repita o que entendeu, ofereça uma solução concreta; não prometa o que não pode cumprir.

## 4. Por dentro
- Toda reclamação tem uma causa: atraso de quem, falta de resposta por quê. Aponte a causa e a correção (dono, prazo), além de responder o cliente.
- Respostas prontas para os 10 motivos mais comuns, revisadas todo mês. Meça tempo de primeira resposta, tempo de resolução, reabertura e satisfação (CSAT ou NPS).
`;

// ── Infoprodutos e cursos ─────────────────────────────────────────────────────

const INFOPRODUCT = word(
  "infoprodutos?|cursos? online|curso de|meu curso|mentorias?|lan[çc]amento do (?:meu )?(?:curso|produto|infoproduto)|hotmart|kiwify|eduzz|monetizze|cpl|carrinho aberto|abertura de carrinho|order bump|upsell|lista de espera|webin[áa]rio|aul[ãa]o|e-?books?|comunidade paga",
);

const INFOPRODUCT_BODY = `# Ofício: infoprodutos, cursos e lançamentos

## 1. Plano de lançamento
- Fases com datas: captação (2 a 3 semanas, lista ou grupo), aquecimento com conteúdo (3 a 4 aulas ou lives que ensinam algo de verdade e quebram objeções), abertura do carrinho (5 a 7 dias), fechamento com lembretes nas últimas 48 horas, e pós (onboarding de quem comprou, pesquisa com quem não comprou).
- Números antes de começar: meta de vendas, conversão esperada da lista (lista morna costuma converter 1 a 3%; ajuste pelo histórico), leads necessários, custo por lead e verba de anúncio; acompanhe todo dia na captação.
- Relacionamento com os leads por e-mail, grupo ou lista de transmissão, só com consentimento e com saída fácil.

## 2. Oferta
- Promessa clara e verdadeira (o que a pessoa vai saber fazer), módulos, bônus com motivo, preço e parcelamento (12x costuma ser decisivo), order bump barato e ligado ao produto, upsell depois da compra.
- Garantia: compra online tem 7 dias de arrependimento pelo CDC (art. 49), com reembolso integral; a plataforma (Hotmart, Kiwify, Eduzz) executa. Garantia maior é escolha.
- Nada de promessa de ganho ou resultado sem prova ("fature 10 mil no primeiro mês"): é publicidade enganosa (CDC art. 37) e derruba anúncio. Depoimentos reais, de alunos que autorizaram.
- Escassez só verdadeira: o carrinho fecha quando foi dito, o bônus some quando foi dito.

## 3. Depois
- Taxa de reembolso acima de 10% indica promessa desalinhada com o curso.
- Perpétuo (anúncio para aula ou webinário gravado, depois oferta) para vender entre lançamentos; recompra com produto seguinte para os alunos.
`;

function trade(
  slug: string,
  title: string,
  description: string,
  hint: string,
  pattern: RegExp,
  body: string,
): DefaultKnowledge {
  return {
    slug,
    title,
    description,
    hint,
    standing: true,
    matches: (text: string) => pattern.test(text),
    body: `${body}\n${HOW_TO_DELIVER}`,
  };
}

export const TRADE_KNOWLEDGE: readonly DefaultKnowledge[] = [
  trade(
    "oficio-saude",
    "Ofício: saúde",
    "O ofício de clínicas e consultórios: sigilo e LGPD do dado de saúde, confirmação de consultas e faltas, regras de publicidade dos conselhos (CFO, CFM e outros), atendimento, convênio e retenção. Use antes de qualquer trabalho de clínica: atender, agendar, escrever, divulgar.",
    "oficio-saude",
    HEALTH,
    HEALTH_BODY,
  ),
  trade(
    "oficio-imobiliaria",
    "Ofício: imobiliária",
    "O ofício de imobiliárias e corretores: anúncio com CRECI e sem inventar atributos, atendimento e qualificação de leads, visita e proposta, documentação e locação pela Lei do Inquilinato. Use antes de qualquer trabalho de imobiliária: anúncio, lead, visita, venda, locação.",
    "oficio-imobiliaria",
    REAL_ESTATE,
    REAL_ESTATE_BODY,
  ),
  trade(
    "oficio-loja",
    "Ofício: loja online",
    "O ofício de loja online e varejo: devolução, troca e garantia pelo CDC, o que o site precisa mostrar, recuperação de carrinho com consentimento, pós-venda, marketplace e chargeback. Use antes de qualquer trabalho de loja: atender, vender, devolver, divulgar.",
    "oficio-loja",
    STORE,
    STORE_BODY,
  ),
  trade(
    "oficio-servicos",
    "Ofício: serviços",
    "O ofício de quem vende serviço (agência, consultoria, prestador): proposta com escopo e o que não inclui, preço, contrato, régua de cobrança sem constranger, onboarding e relatório. Use antes de qualquer proposta, orçamento, contrato ou cobrança de serviço.",
    "oficio-servicos",
    SERVICES,
    SERVICES_BODY,
  ),
  trade(
    "oficio-atendimento",
    "Ofício: atendimento",
    "O ofício do atendimento ao cliente: primeira resposta, reclamação pública (Reclame Aqui, Google), Procon e consumidor.gov.br, regras do SAC e o que corrigir por dentro. Use antes de qualquer resposta a cliente insatisfeito ou trabalho de suporte.",
    "oficio-atendimento",
    SUPPORT,
    SUPPORT_BODY,
  ),
  trade(
    "oficio-infoproduto",
    "Ofício: infoprodutos",
    "O ofício de cursos e lançamentos: fases e números do lançamento, oferta, garantia de 7 dias, promessa sem enganar, escassez verdadeira e venda perpétua. Use antes de qualquer trabalho de curso ou infoproduto: lançamento, oferta, anúncio, página.",
    "oficio-infoproduto",
    INFOPRODUCT,
    INFOPRODUCT_BODY,
  ),
];
