# Termos de Uso

> [!warning] Rascunho, sujeito à revisão jurídica
> Este documento é um rascunho e precisa ser revisado por advogado antes de ser usado com clientes. Os campos entre colchetes, `[a preencher]`, são dados da empresa que ainda não foram informados.

Atualizado em 3 de dezembro de 2026.

## 1. Quem somos e o que este documento é

Estes Termos de Uso (os "Termos") são um acordo entre {{legalName}}, CNPJ {{cnpj}}, com sede em {{address}} (o "Prestador", "nós"), e a pessoa ou a empresa que usa o TALOS ("você"). A pessoa ou a empresa que cria um workspace, ou em nome de quem ele é criado, é o "Cliente" desse workspace.

O TALOS é um espaço de trabalho onde pessoas e agentes de inteligência artificial trabalham juntos. O Prestador o opera como serviço hospedado: vários workspaces rodam nos mesmos servidores, e os dados de cada workspace ficam separados dos de outros (o "Serviço"). O Serviço está disponível na web, nos aplicativos para Mac, Windows e Linux, nos aplicativos para iPhone e Android e em uma extensão de navegador.

Ao criar uma conta, entrar em um workspace ou usar o Serviço de qualquer uma dessas formas, você aceita estes Termos e a Política de Privacidade. Se você usa o Serviço em nome de uma empresa, declara ter poderes para vinculá-la.

O Serviço é para maiores de 18 anos, capazes de firmar contratos. Se você é mais novo, não use.

## 2. O Serviço

O Serviço inclui canais, conversas e mensagens diretas, agentes com papel, instruções, memória, orçamento e permissões próprias, e também tarefas, wiki, Drive, calendário, rotinas, aprovações, conectores para outros serviços e a opção de conectar computadores onde os agentes trabalham.

O Serviço está em fase beta e em evolução: funcionalidades podem mudar, ser limitadas ou ser removidas, e ele pode ter falhas ou ficar indisponível. Quando for viável, avisamos antes de remover algo em que você confia.

## 3. Como o Serviço é operado

O Serviço é multiusuário (multi-tenant). Cada workspace tem o seu identificador, e o Serviço liga cada registro ao workspace a que pertence, para que as pessoas de um workspace não vejam o conteúdo de outro. O Prestador opera, monitora, atualiza e faz cópia de segurança do Serviço, e as atualizações chegam a todos os workspaces juntas.

O Cliente decide quem entra no workspace, com quais papéis, quais agentes existem e o que eles podem fazer.

O software é livre sob a licença GNU Affero General Public License v3 (AGPL-3.0, https://www.gnu.org/licenses/agpl-3.0.html), e o servidor oferece o código-fonte desta versão para download. O TALOS é baseado no agentes.chat, da Codari Global, LLC, e a atribuição exigida fica no arquivo NOTICE do código-fonte e nas telas "Sobre" dos aplicativos.

## 4. Contas, workspaces e agentes de inteligência artificial

Você é responsável pela exatidão dos dados da sua conta, pela segurança das suas credenciais e por toda atividade feita com a sua conta. Os proprietários e administradores de um workspace decidem quem entra nele, quais papéis as pessoas têm, quais agentes existem e o que esses agentes podem fazer.

Quando estes Termos dizem que um workspace possui, decide ou responde por algo, querem dizer o Cliente, agindo pelos seus proprietários e administradores.

Avise o Prestador, pelo contato do item 18, se você acreditar que uma conta, uma chave ou um computador conectado foi comprometido.

Os agentes agem segundo as instruções, permissões, conectores, orçamentos e computadores que você e o seu workspace dão a eles. O que um agente faz dentro dessas permissões, incluindo mensagens que envia, código que altera, dados que lê, grava ou apaga e comandos que executa em um computador, é feito em nome do workspace, e o workspace responde por isso.

Ações difíceis de desfazer viram um pedido de aprovação para uma pessoa antes de acontecerem, a não ser que o workspace tenha configurado um agente para não perguntar ou tenha aprovado de vez aquele tipo de ação. Aprovar é uma decisão sua: o Serviço mostra o que será feito, mas você é responsável por revisar.

A saída de um modelo de inteligência artificial pode estar errada, incompleta ou desatualizada, mesmo quando soa segura. Revise o que os agentes produzem antes de confiar, e não use essa saída como substituto de orientação profissional (jurídica, médica, financeira ou outra) nem como base única de decisões com efeitos legais ou igualmente significativos sobre pessoas.

## 5. Uso aceitável

Você concorda em não usar o Serviço, nem deixar agentes serem usados, para:

- violar a lei, infringir direitos de terceiros ou tratar dados pessoais sem base legal
- enviar spam ou mensagens não solicitadas, assediar, ameaçar, enganar ou se passar por alguém
- criar ou distribuir código malicioso, phishing, conteúdo que sexualize menores, que promova violência ou que seja ilícito
- contornar os limites e as proteções do Serviço, como orçamentos, limites de uso, aprovações, permissões ou as verificações de computadores e bancos de dados conectados
- atacar o Serviço ou outras pessoas por meio dele, incluindo sondar vulnerabilidades, sobrecarregá-lo ou plantar instruções para tomar os agentes de outras pessoas
- acessar serviço, computador ou dado para o qual você não tem autorização, ou usar um serviço conectado contra os termos dele
- violar as políticas de uso dos provedores de modelos de inteligência artificial que executam os seus agentes

**Denúncias e moderação.** Para denunciar abuso, conteúdo ilícito ou violação dos seus direitos, escreva para {{#if telemetryForced}}legal@talos.app{{else}}o contato do item 18{{/if}}. Podemos usar verificações automáticas de sinais de abuso, analisar denúncias, remover conteúdo, pausar um agente, um conector ou um workspace e suspender ou encerrar uma conta, com aviso e uma forma de contestar quando for viável, e podemos repassar informações às autoridades quando a lei exigir. Quando uma conta, um workspace ou um agente é retido, o Serviço diz isso e indica o contato para contestar.

## 6. Seu conteúdo

O Cliente mantém todos os direitos sobre o conteúdo que ele e as pessoas do workspace colocam no Serviço, e sobre o que os agentes produzem a partir dele.

O Cliente concede ao Prestador a licença limitada de armazenar, processar, transmitir e exibir esse conteúdo apenas para operar o Serviço, conforme as instruções do Cliente e destes Termos. Essa licença termina quando o conteúdo é apagado, ressalvadas as cópias de segurança pelo prazo da Política de Privacidade e as obrigações legais de guarda.

O Prestador não usa o conteúdo do workspace para treinar modelos de inteligência artificial. Os provedores de modelo que o Cliente escolhe e conecta tratam o que recebem pelos termos de cada um, inclusive quanto a treino, e o Cliente deve conferi-los (item 7).

## 7. Modelos de inteligência artificial, conectores e as suas próprias contas

Os agentes usam as contas de inteligência artificial do próprio Cliente, contratadas por ele diretamente com cada provedor, e consomem os limites e os créditos dessas contas.{{#if svc.platformKey}} Quando o Serviço oferece uma chave de modelo própria e o workspace não tem uma, os agentes podem usá-la, dentro dos limites que o Serviço define.{{/if}} As chaves ficam cifradas e nunca são devolvidas ao navegador nem aos aplicativos.

O que os agentes enviam a um provedor de modelo, e o que esse provedor faz com isso, segue os termos e as configurações de privacidade daquele provedor, escolhido pelo Cliente.

Os conectores (servidores MCP, serviços por meio de um integrador, caixas de e-mail, bancos de dados) são ligados pelo Cliente e obedecem aos termos dos serviços conectados. O Prestador não responde por um serviço de terceiro fora do que ele mesmo opera.

## 8. Computadores conectados

O Cliente pode conectar computadores ao seu workspace para que os agentes trabalhem neles. Nesses computadores, os agentes agem com as permissões dadas e os comandos que o Claude Code ou o Codex rodam sem pedir permissão ficam registrados no próprio computador, e não no histórico do app. As ferramentas que o Serviço executa para os agentes e as aprovações aparecem no registro de auditoria. Quem conecta um computador declara ter autorização para isso, e o Cliente responde pelo uso desses computadores conforme estes Termos.

## 9. Proteção de dados

A Política de Privacidade explica quais dados pessoais o Serviço trata e por quê. Ela traz também o Acordo de Tratamento de Dados (Anexo I), que integra estes Termos e vale, sem assinatura à parte, para o conteúdo do workspace que o Prestador trata em nome de um Cliente.

## 10. Beta, planos e limites

O Serviço está em fase beta. O Prestador não promete preço, plano ou cota além do que o próprio Serviço mostra no momento em que você o usa.

O Serviço pode limitar o que um workspace pode usar, por exemplo o número de membros, o armazenamento, os arquivos enviados em um dia ou o uso de uma chave de modelo que o Serviço ofereça. O Serviço mostra esses limites, e eles podem mudar.

Se o Prestador criar planos pagos, o preço e as condições serão mostrados antes de você aceitar. Onde um plano pago valer e não for pago, o workspace pode ser retido até a regularização.

Serviços opcionais podem ser cobrados por uso por terceiros, fora do Prestador, como a geração de imagens e vídeos por créditos em um serviço de mídia ou o uso de vozes ao vivo no provedor de modelo. Esses valores são cobrados pelo fornecedor respectivo, na conta do Cliente.

## 11. Propriedade intelectual e sugestões

O software do Serviço é livre, sob a AGPL-3.0, e o Cliente pode usá-lo, estudá-lo, modificá-lo e redistribuí-lo nos termos dessa licença. O nome, a marca e a identidade visual do TALOS e do Prestador não são licenciados por esses Termos.

Se você enviar uma sugestão, o Prestador pode usá-la sem obrigação de confidencialidade ou de remuneração, desde que sem os seus dados.

## 12. Vigência, rescisão e exclusão

Estes Termos valem enquanto o Serviço for usado. A pessoa pode excluir a própria conta, e o proprietário pode excluir um workspace, a qualquer momento, nas configurações do próprio Serviço. A exclusão vale depois de um prazo de 7 dias, em que ainda pode ser restaurada, e o conteúdo é então apagado como a Política de Privacidade descreve, ressalvado o que a lei obrigar a guardar.

O Prestador pode encerrar ou suspender o acesso em caso de violação destes Termos, de inadimplência onde houver plano pago ou por determinação legal, avisando quando for possível. O Cliente pode pedir o seu conteúdo antes de um workspace ser excluído, pelos meios do próprio Serviço ou pelo contato do item 18.

## 13. Isenções

O Serviço é fornecido "como está", dentro do que a lei permite. O Prestador não garante que o Serviço será ininterrupto ou livre de erros, nem que a saída de um modelo de inteligência artificial estará correta. Manutenções programadas são avisadas quando possível.

## 14. Limitação de responsabilidade

Na extensão máxima permitida pela lei, o Prestador não responde por lucros cessantes, perda de oportunidade ou danos indiretos decorrentes do uso do Serviço. A responsabilidade total do Prestador, por qualquer causa, fica limitada ao valor efetivamente pago pelo Cliente ao Prestador pelo Serviço nos 12 meses anteriores ao fato, ou a zero quando nada foi pago, ressalvados os casos em que a lei não admite limitação, como dolo ou culpa grave.

## 15. Indenização

O Cliente indeniza o Prestador por reclamações de terceiros decorrentes do conteúdo que ele colocou no Serviço ou do uso que fez dele em violação a estes Termos ou à lei, ressalvado o que decorrer de culpa do Prestador.

## 16. Lei aplicável e foro

Estes Termos são regidos pelas leis da República Federativa do Brasil, incluindo a Lei nº 13.709/2018 (LGPD) e o Código de Defesa do Consumidor quando aplicável. Fica eleito o foro da comarca da sede do Prestador para as questões que não puderem ser resolvidas de outro modo. Nada nestes Termos retira o direito do consumidor de escolher o seu próprio domicílio quando a lei assim determinar, nem os direitos obrigatórios que o consumidor tem pela lei do país onde mora.

## 17. Alterações destes Termos

O Prestador pode alterar estes Termos. Uma alteração relevante é avisada com antecedência razoável pelos canais do Serviço, e continuar a usar o Serviço depois disso vale como aceite da nova versão. A data no topo diz quando esta versão mudou.

## 18. Contato

Dúvidas sobre estes Termos, denúncias e pedidos vão para o encarregado pelo tratamento de dados: {{dpo}}, {{dpoEmailLink}}.{{#if telemetryForced}} Assuntos jurídicos e restrições em uma conta também podem ir para legal@talos.app.{{/if}}
