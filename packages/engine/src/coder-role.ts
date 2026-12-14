/**
 * Whether an agent is a programmer, by the role its people gave it (ADR 0058 §15 addendum 2026-11-24): its desktop's
 * dock then pins T3 Code where the computer has it (`AgentScope.coder`). Roles are free text in any language, so the
 * words that name the craft in Portuguese, English and Spanish, as whole words: "Dev", "DevOps", "VIBECODER", "Code
 * Review", "Programador", "Engenheira de software", "Full stack".
 */
const CODER_ROLE =
  /(^|[^\p{L}\p{N}])(dev|devs|devops|developer|desenvolvedor|desenvolvedora|desarrollador|desarrolladora|programador|programadora|programmer|coder|vibecoder|vibe coder|code review|code reviewer|engenheir[oa] de software|software engineer|ingenier[oa] de software|full[ -]?stack|front[ -]?end|back[ -]?end|sre)(?=$|[^\p{L}\p{N}])/iu;

export const isCoderRole = (role: string | null | undefined) => Boolean(role && CODER_ROLE.test(role));
