/*
 * The control map (docs/adr/doug-0152-auditable-ai-governance.md, part 3): ISO/IEC 42001:2023 Annex A and the
 * logging, monitoring, access and incident controls of ISO/IEC 27001:2022 Annex A, each with what this product can
 * show for it. `product`: the product's own records evidence it. `shared`: the records evidence part of it and the
 * organization does the rest. `organization`: the product holds nothing that proves it (a policy, a role, people's
 * competence); the Statement of Applicability says so plainly. Titles are the standards' own, in English. `verify`
 * marks a title whose exact wording should be checked against the published standard.
 */

/** The pack's files a control may point at (`EVIDENCE_FILES` in pack.ts names them). */
export type EvidenceKey =
  | "inventory"
  | "impact-assessments"
  | "access-reviews"
  | "oversight"
  | "provider-data-flows"
  | "incidents"
  | "guardrail-history"
  | "approval-rules-history"
  | "approvals"
  | "audit-trail"
  | "audit-integrity";

export type ControlSupport = "product" | "shared" | "organization";
export type ControlStandard = "ISO/IEC 42001:2023" | "ISO/IEC 27001:2022";

export interface Control {
  standard: ControlStandard;
  id: string;
  title: string;
  support: ControlSupport;
  evidence: EvidenceKey[];
  /** How the product supports it, one honest line (English and Brazilian Portuguese). */
  how: { en: string; "pt-BR": string };
  /** What stays the organization's to do. */
  orgDuty?: { en: string; "pt-BR": string };
  verify?: true;
}

const A = "ISO/IEC 42001:2023" as const;
const S = "ISO/IEC 27001:2022" as const;

const NOTHING = {
  en: "Nothing in the product evidences this.",
  "pt-BR": "Nada no produto evidencia isto.",
};

const org = (id: string, title: string, duty: Control["orgDuty"], extra: Partial<Control> = {}): Control => ({
  standard: A,
  id,
  title,
  support: "organization",
  evidence: [],
  how: NOTHING,
  orgDuty: duty,
  ...extra,
});

export const CONTROLS: readonly Control[] = [
  // A.2 Policies related to AI
  {
    standard: A,
    id: "A.2.2",
    title: "AI policy",
    support: "shared",
    evidence: ["guardrail-history"],
    how: {
      en: "Guardrails turn parts of a policy into enforced rules; every change to them is in the history.",
      "pt-BR": "As proteções tornam partes de uma política regras aplicadas; cada mudança nelas está no histórico.",
    },
    orgDuty: {
      en: "Write, approve and publish the AI policy.",
      "pt-BR": "Escrever, aprovar e publicar a política de IA.",
    },
  },
  org("A.2.3", "Alignment with other organizational policies", {
    en: "Align the AI policy with the other policies.",
    "pt-BR": "Alinhar a política de IA às demais políticas.",
  }),
  org("A.2.4", "Review of the AI policy", {
    en: "Review the AI policy at planned intervals.",
    "pt-BR": "Revisar a política de IA em intervalos planejados.",
  }),
  // A.3 Internal organization
  {
    standard: A,
    id: "A.3.2",
    title: "AI roles and responsibilities",
    support: "shared",
    evidence: ["inventory"],
    how: {
      en: "Each agent has a responsible person and an approvals mode in the inventory.",
      "pt-BR": "Cada agente tem uma pessoa responsável e um modo de aprovação no inventário.",
    },
    orgDuty: { en: "Define and assign the AI roles.", "pt-BR": "Definir e atribuir os papéis de IA." },
  },
  {
    standard: A,
    id: "A.3.3",
    title: "Reporting of concerns",
    support: "shared",
    evidence: ["incidents"],
    how: {
      en: "Concerns raised become entries in the incident register.",
      "pt-BR": "Preocupações relatadas viram registros no registro de incidentes.",
    },
    orgDuty: { en: "Set up and announce the reporting channel.", "pt-BR": "Criar e divulgar o canal de relato." },
  },
  // A.4 Resources for AI systems
  {
    standard: A,
    id: "A.4.2",
    title: "Resource documentation",
    support: "product",
    evidence: ["inventory"],
    how: {
      en: "The inventory is derived from each agent's configuration: model, provider, connectors, scopes.",
      "pt-BR": "O inventário vem da configuração de cada agente: modelo, provedor, conectores, escopos.",
    },
  },
  {
    standard: A,
    id: "A.4.3",
    title: "Data resources",
    support: "shared",
    evidence: ["inventory", "provider-data-flows"],
    how: {
      en: "Data classes each agent reaches and which provider received them.",
      "pt-BR": "Classes de dados que cada agente alcança e qual provedor as recebeu.",
    },
    orgDuty: { en: "Classify the organization's data.", "pt-BR": "Classificar os dados da organização." },
  },
  {
    standard: A,
    id: "A.4.4",
    title: "Tooling resources",
    support: "product",
    evidence: ["inventory"],
    how: {
      en: "Connectors and scopes granted to each agent, from its configuration.",
      "pt-BR": "Conectores e escopos dados a cada agente, da sua configuração.",
    },
  },
  {
    standard: A,
    id: "A.4.5",
    title: "System and computing resources",
    support: "shared",
    evidence: ["inventory"],
    how: {
      en: "Model, provider and where each agent runs.",
      "pt-BR": "Modelo, provedor e onde cada agente roda.",
    },
    orgDuty: { en: "Document the hosting and its capacity.", "pt-BR": "Documentar a hospedagem e sua capacidade." },
  },
  org("A.4.6", "Human resources", {
    en: "Document the people and competences behind AI systems.",
    "pt-BR": "Documentar as pessoas e competências por trás dos sistemas de IA.",
  }),
  // A.5 Assessing impacts of AI systems
  {
    standard: A,
    id: "A.5.2",
    title: "AI system impact assessment process",
    support: "shared",
    evidence: ["impact-assessments"],
    how: {
      en: "An assessment is asked when an agent is made or its reach grows.",
      "pt-BR": "Uma avaliação é pedida quando um agente é criado ou seu alcance cresce.",
    },
    orgDuty: { en: "Define the assessment criteria.", "pt-BR": "Definir os critérios da avaliação." },
  },
  {
    standard: A,
    id: "A.5.3",
    title: "Documentation of AI system impact assessments",
    support: "product",
    evidence: ["impact-assessments"],
    how: {
      en: "Each assessment is kept with its answers, risk tier, author and date.",
      "pt-BR": "Cada avaliação fica guardada com respostas, nível de risco, autor e data.",
    },
  },
  {
    standard: A,
    id: "A.5.4",
    title: "Assessing AI system impact on individuals or groups of individuals",
    support: "shared",
    evidence: ["impact-assessments"],
    how: {
      en: "The assessment records the answers; their judgment is the organization's.",
      "pt-BR": "A avaliação guarda as respostas; o julgamento é da organização.",
    },
    orgDuty: { en: "Judge the impact on people.", "pt-BR": "Julgar o impacto sobre as pessoas." },
  },
  org("A.5.5", "Assessing societal impacts of AI systems", {
    en: "Assess societal impacts.",
    "pt-BR": "Avaliar os impactos na sociedade.",
  }),
  // A.6 AI system life cycle
  org(
    "A.6.1.2",
    "Objectives for responsible development of AI system",
    { en: "Set the objectives.", "pt-BR": "Definir os objetivos." },
    { verify: true },
  ),
  org(
    "A.6.1.3",
    "Processes for responsible AI system design and development",
    {
      en: "Define the design and development processes.",
      "pt-BR": "Definir os processos de projeto e desenvolvimento.",
    },
    { verify: true },
  ),
  org("A.6.2.2", "AI system requirements and specification", {
    en: "Specify each AI system's requirements.",
    "pt-BR": "Especificar os requisitos de cada sistema de IA.",
  }),
  {
    standard: A,
    id: "A.6.2.3",
    title: "Documentation of AI system design and development",
    support: "shared",
    evidence: ["inventory", "audit-trail"],
    how: {
      en: "Each agent's configuration and every change to it are on record.",
      "pt-BR": "A configuração de cada agente e cada mudança nela ficam registradas.",
    },
    orgDuty: { en: "Record design decisions.", "pt-BR": "Registrar as decisões de projeto." },
  },
  org("A.6.2.4", "AI system verification and validation", {
    en: "Verify and validate agents before use.",
    "pt-BR": "Verificar e validar os agentes antes do uso.",
  }),
  {
    standard: A,
    id: "A.6.2.5",
    title: "AI system deployment",
    support: "shared",
    evidence: ["inventory", "audit-trail"],
    how: {
      en: "Who made or changed each agent, and when, is in the trail.",
      "pt-BR": "Quem criou ou mudou cada agente, e quando, está na trilha.",
    },
    orgDuty: { en: "Define the deployment plan.", "pt-BR": "Definir o plano de implantação." },
  },
  {
    standard: A,
    id: "A.6.2.6",
    title: "AI system operation and monitoring",
    support: "product",
    evidence: ["audit-trail", "oversight", "guardrail-history"],
    how: {
      en: "Every tool call, guardrail stop and approval is logged; oversight is measured.",
      "pt-BR": "Cada chamada de ferramenta, bloqueio e aprovação é registrado; a supervisão é medida.",
    },
  },
  {
    standard: A,
    id: "A.6.2.7",
    title: "AI system technical documentation",
    support: "shared",
    evidence: ["inventory"],
    how: {
      en: "The inventory card is the technical record of each agent.",
      "pt-BR": "O cartão do inventário é o registro técnico de cada agente.",
    },
    orgDuty: { en: "Keep documentation for each audience.", "pt-BR": "Manter documentação para cada público." },
  },
  {
    standard: A,
    id: "A.6.2.8",
    title: "AI system recording of event logs",
    support: "product",
    evidence: ["audit-trail", "audit-integrity"],
    how: {
      en: "The audit trail, append-only, with a hash chain anyone can verify.",
      "pt-BR": "A trilha de auditoria, só de acréscimo, com cadeia de hashes verificável.",
    },
  },
  // A.7 Data for AI systems
  org(
    "A.7.2",
    "Data for development and enhancement of AI system",
    {
      en: "Manage data used to develop or improve AI systems; agents here use providers' models.",
      "pt-BR": "Gerir dados usados para desenvolver ou melhorar IA; aqui os agentes usam modelos de provedores.",
    },
    { verify: true },
  ),
  org("A.7.3", "Acquisition of data", {
    en: "Document how data is acquired.",
    "pt-BR": "Documentar como os dados são obtidos.",
  }),
  org("A.7.4", "Quality of data for AI systems", {
    en: "Define and check data quality.",
    "pt-BR": "Definir e checar a qualidade dos dados.",
  }),
  {
    standard: A,
    id: "A.7.5",
    title: "Data provenance",
    support: "shared",
    evidence: ["provider-data-flows", "audit-trail"],
    how: {
      en: "Which provider received which class of data, and each tool call that read it.",
      "pt-BR": "Qual provedor recebeu qual classe de dados, e cada chamada que a leu.",
    },
    orgDuty: { en: "Record where source data comes from.", "pt-BR": "Registrar de onde vêm os dados de origem." },
  },
  org("A.7.6", "Data preparation", {
    en: "Define how data is prepared.",
    "pt-BR": "Definir como os dados são preparados.",
  }),
  // A.8 Information for interested parties of AI systems
  org("A.8.2", "System documentation and information for users", {
    en: "Tell users what the AI systems do.",
    "pt-BR": "Informar os usuários sobre o que os sistemas de IA fazem.",
  }),
  org("A.8.3", "External reporting", {
    en: "Provide a way for outside parties to report.",
    "pt-BR": "Oferecer um meio de relato a partes externas.",
  }),
  {
    standard: A,
    id: "A.8.4",
    title: "Communication of incidents",
    support: "shared",
    evidence: ["incidents"],
    how: {
      en: "The incident register says what happened, what it touched and the fix.",
      "pt-BR": "O registro de incidentes diz o que houve, o que foi afetado e a correção.",
    },
    orgDuty: { en: "Tell the people affected.", "pt-BR": "Comunicar as pessoas afetadas." },
  },
  org(
    "A.8.5",
    "Information for interested parties",
    { en: "Decide what to share and with whom.", "pt-BR": "Decidir o que compartilhar e com quem." },
    { verify: true },
  ),
  // A.9 Use of AI systems
  {
    standard: A,
    id: "A.9.2",
    title: "Processes for responsible use of AI systems",
    support: "shared",
    evidence: ["approvals", "approval-rules-history", "guardrail-history", "oversight"],
    how: {
      en: "Sensitive actions wait for a person; rules, guardrails and decisions are on record.",
      "pt-BR": "Ações sensíveis esperam uma pessoa; regras, proteções e decisões ficam registradas.",
    },
    orgDuty: { en: "Define the use processes.", "pt-BR": "Definir os processos de uso." },
  },
  org(
    "A.9.3",
    "Objectives for responsible use of AI system",
    { en: "Set the objectives for use.", "pt-BR": "Definir os objetivos de uso." },
    { verify: true },
  ),
  {
    standard: A,
    id: "A.9.4",
    title: "Intended use of the AI system",
    support: "shared",
    evidence: ["inventory"],
    how: {
      en: "Each agent's role and reach are in its inventory card.",
      "pt-BR": "O papel e o alcance de cada agente estão no seu cartão do inventário.",
    },
    orgDuty: { en: "State and enforce intended use.", "pt-BR": "Declarar e fazer valer o uso pretendido." },
  },
  // A.10 Third-party and customer relationships
  org("A.10.2", "Allocating responsibilities", {
    en: "Allocate responsibilities with third parties.",
    "pt-BR": "Distribuir responsabilidades com terceiros.",
  }),
  {
    standard: A,
    id: "A.10.3",
    title: "Suppliers",
    support: "shared",
    evidence: ["provider-data-flows", "inventory"],
    how: {
      en: "Which AI providers each agent uses and what data they received.",
      "pt-BR": "Quais provedores de IA cada agente usa e que dados receberam.",
    },
    orgDuty: { en: "Assess and contract the suppliers.", "pt-BR": "Avaliar e contratar os fornecedores." },
  },
  org("A.10.4", "Customers", {
    en: "Meet customers' expectations for AI.",
    "pt-BR": "Atender às expectativas dos clientes quanto à IA.",
  }),

  // ISO/IEC 27001:2022 Annex A: access, logging, monitoring, incidents.
  {
    standard: S,
    id: "A.5.15",
    title: "Access control",
    support: "shared",
    evidence: ["inventory", "access-reviews"],
    how: {
      en: "Agents act only within granted scopes; reviews keep or cut each grant.",
      "pt-BR": "Agentes agem só nos escopos dados; revisões mantêm ou cortam cada acesso.",
    },
    orgDuty: { en: "Write the access control policy.", "pt-BR": "Escrever a política de controle de acesso." },
  },
  {
    standard: S,
    id: "A.5.24",
    title: "Information security incident management planning and preparation",
    support: "organization",
    evidence: [],
    how: NOTHING,
    orgDuty: { en: "Plan incident management.", "pt-BR": "Planejar a gestão de incidentes." },
  },
  {
    standard: S,
    id: "A.5.25",
    title: "Assessment and decision on information security events",
    support: "shared",
    evidence: ["incidents", "audit-trail"],
    how: {
      en: "Events are in the trail; an incident links the rows it concerns.",
      "pt-BR": "Os eventos estão na trilha; um incidente aponta as linhas a que se refere.",
    },
    orgDuty: { en: "Decide which events are incidents.", "pt-BR": "Decidir quais eventos são incidentes." },
  },
  {
    standard: S,
    id: "A.5.26",
    title: "Response to information security incidents",
    support: "shared",
    evidence: ["incidents"],
    how: {
      en: "Each incident records its cause, fix and who closed it.",
      "pt-BR": "Cada incidente registra causa, correção e quem o encerrou.",
    },
    orgDuty: { en: "Respond following the plan.", "pt-BR": "Responder seguindo o plano." },
  },
  {
    standard: S,
    id: "A.5.27",
    title: "Learning from information security incidents",
    support: "shared",
    evidence: ["incidents"],
    how: {
      en: "Each incident records what keeps it from happening again.",
      "pt-BR": "Cada incidente registra o que impede que se repita.",
    },
    orgDuty: { en: "Act on the lessons.", "pt-BR": "Agir sobre as lições." },
  },
  {
    standard: S,
    id: "A.8.2",
    title: "Privileged access rights",
    support: "shared",
    evidence: ["access-reviews", "approval-rules-history"],
    how: {
      en: "Standing approvals and their removal are on record; reviews cover grants.",
      "pt-BR": "Aprovações permanentes e sua remoção ficam registradas; revisões cobrem os acessos.",
    },
    orgDuty: { en: "Restrict who holds privileges.", "pt-BR": "Restringir quem tem privilégios." },
  },
  {
    standard: S,
    id: "A.8.3",
    title: "Information access restriction",
    support: "product",
    evidence: ["inventory", "access-reviews"],
    how: {
      en: "Each agent reaches only its granted connectors and scopes, enforced on every call.",
      "pt-BR": "Cada agente alcança só os conectores e escopos dados, checados a cada chamada.",
    },
  },
  {
    standard: S,
    id: "A.8.15",
    title: "Logging",
    support: "product",
    evidence: ["audit-trail", "audit-integrity"],
    how: {
      en: "An append-only trail of people's changes and agents' calls, hash-chained.",
      "pt-BR": "Uma trilha só de acréscimo das mudanças e das chamadas dos agentes, encadeada por hash.",
    },
  },
  {
    standard: S,
    id: "A.8.16",
    title: "Monitoring activities",
    support: "shared",
    evidence: ["guardrail-history", "oversight", "audit-trail"],
    how: {
      en: "Guardrails detect and stop; oversight and the trail show what happened.",
      "pt-BR": "As proteções detectam e bloqueiam; a supervisão e a trilha mostram o que houve.",
    },
    orgDuty: { en: "Watch and act on what is detected.", "pt-BR": "Acompanhar e agir sobre o que é detectado." },
  },
];

/** A control's words in a locale the map carries (Portuguese for any `pt`, else English). */
export const controlLocale = (locale: string): "en" | "pt-BR" =>
  locale.toLowerCase().startsWith("pt") ? "pt-BR" : "en";
