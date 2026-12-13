import { describe, expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import i18next, { type TFunction } from "i18next";
import type { ApprovalEmail, RunStep } from "../src/index";
import { approvalEndedAt } from "../src/lib/approval-kind";
import {
  approvalChange,
  approvalDetail,
  approvalEffects,
  approvalPlace,
  approvalTarget,
  approvalText,
  approvalWarning,
  stepsAround,
  whereOnCard,
} from "../src/lib/approval-review";
import { approvalDoing, approvalTitle, publicationFacts } from "../src/lib/approval-words";
import { siteName } from "../src/lib/sites";

const email: ApprovalEmail = {
  verb: "send",
  mailbox: "support@acme.com",
  provider: "iCloud",
  from: "support@acme.com",
  to: ["ana@acme.com"],
  cc: [],
  bcc: [],
  subject: "Re: Question",
  body: "Thanks!",
  original: null,
};

describe("the text a request will publish", () => {
  test("the longest of its text values, by key in any case, trimmed", () => {
    expect(
      approvalText({ params: { body: "Looks good", description: "A longer description of the change" }, email: null }),
    ).toEqual({ key: "description", text: "A longer description of the change" });
    expect(approvalText({ params: { Body: "  Ship it  " }, email: null })).toEqual({ key: "Body", text: "Ship it" });
  });

  test("only text keys count: a long title, a number or blank text is no text", () => {
    expect(
      approvalText({ params: { title: "A title much longer than the body itself", body: "Short" }, email: null }),
    ).toEqual({ key: "body", text: "Short" });
    expect(approvalText({ params: { body: "   ", text: 42, comment: null }, email: null })).toBeNull();
    expect(approvalText({ params: {}, email: null })).toBeNull();
  });

  test("an email shows as the email, never as its text", () => {
    expect(approvalText({ params: { body: "Thanks!" }, email })).toBeNull();
  });
});

describe("a request's publication schedule", () => {
  test("shows the local date, time and zone while retaining the submitted timestamp", () => {
    const publish_at = "2026-12-13T01:00:00Z";
    const request = { params: { account: "  @cafeaurora  ", publish_at } };
    const local = publicationFacts(request, "pt-BR", "America/Sao_Paulo");
    const utc = publicationFacts(request, "pt-BR", "UTC");
    expect(local.line).toMatch(/@cafeaurora.*12 de dez\..*22:00.*(BRT|GMT-3)/);
    expect(utc.when).toMatch(/13 de dez\..*01:00/);
    expect(local.original).toBe(publish_at);
  });
});

describe("where a request acts", () => {
  test("a repository and its issue or pull request", () => {
    expect(approvalTarget({ params: { owner: "acme", repo: "loja", issue_number: 45 } })).toBe("acme/loja #45");
    expect(approvalTarget({ params: { owner: "acme", repo: "loja", pullNumber: "12" } })).toBe("acme/loja #12");
    expect(approvalTarget({ params: { org: "acme", repository: "loja", pr: 7 } })).toBe("acme/loja #7");
  });

  test("a repository already written with its owner keeps it; a number that isn't one is left out", () => {
    expect(approvalTarget({ params: { owner: "other", repo: "acme/loja" } })).toBe("acme/loja");
    expect(approvalTarget({ params: { repo: "acme/loja", number: "abc" } })).toBe("acme/loja");
    expect(approvalTarget({ params: { repo: "loja" } })).toBe("loja");
  });

  test("a channel with its #, a path, a project; null when its values don't say", () => {
    expect(approvalTarget({ params: { channel: "infra" } })).toBe("#infra");
    expect(approvalTarget({ params: { channel: "#infra" } })).toBe("#infra");
    expect(approvalTarget({ params: { path: "docs/plan.md" } })).toBe("docs/plan.md");
    expect(approvalTarget({ params: { project: "site" } })).toBe("site");
    expect(approvalTarget({ params: { issue_number: 45 } })).toBeNull();
    expect(approvalTarget({ params: {} })).toBeNull();
  });
});

describe("what a request does to the outside", () => {
  const of = (tool: string, scope: string, params: Record<string, unknown> = {}, connector: string | null = null) =>
    approvalEffects({ tool, scope, params, connector });

  test("a send leaves the company for good; a publish leaves it", () => {
    expect(of("send_email", "mail:send")).toEqual({ effect: "external", undo: "irreversible" });
    expect(of("linkedin_publish_post", "custom:conn-social:write", {}, "custom:conn-social")).toEqual({
      effect: "external",
      undo: null,
    });
  });

  test("a merge can be undone; a deploy goes to production, as does a value that names it", () => {
    expect(of("merge_pull_request", "github:pr.merge", {}, "github")).toEqual({ effect: null, undo: "reversible" });
    expect(of("run_workflow", "github:actions.run", {}, "github")).toEqual({
      effect: "production",
      undo: "reversible",
    });
    expect(of("update_config", "custom:conn-ops:write", { env: "prod" })).toEqual({ effect: "production", undo: null });
  });

  test("a draft sends nothing and can be deleted", () => {
    expect(of("draft_email", "mail:draft")).toEqual({ effect: "unsent", undo: "deletable" });
  });

  test("a read only reads, also through a connector", () => {
    expect(of("get_issue", "custom:conn-linear:approval", {}, "custom:conn-linear")).toEqual({
      effect: "readsOnly",
      undo: null,
    });
    expect(of("list_rows", "custom:conn-db:read")).toEqual({ effect: "readsOnly", undo: null });
  });

  test("a connector's write lands outside the app; one of our own tools says nothing", () => {
    expect(of("update_issue", "custom:conn-linear:write", {}, "custom:conn-linear")).toEqual({
      effect: "external",
      undo: null,
    });
    expect(of("goal_upsert", "panel:write")).toEqual({ effect: null, undo: null });
  });
});

describe("a run's steps around a request", () => {
  const T0 = Date.parse("2026-11-04T10:00:00.000Z");
  const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
  const step = (seq: number, kind: string, seconds: number, data: Record<string, unknown> = {}): RunStep => ({
    seq,
    kind,
    data,
    createdAt: at(seconds),
  });
  const seqs = (steps: RunStep[]) => steps.map((s) => s.seq);
  // Asked at 0 s, decided at 300 s: the approved call was made at the ask and answered after the decision.
  const steps = [
    step(1, "model_call", -120),
    step(2, "tool_call", -60, { toolUseId: "t1", name: "get_pull_request" }),
    step(3, "tool_result", -59, { toolUseId: "t1" }),
    step(4, "tool_call", 0, { toolUseId: "t2", name: "merge_pull_request" }),
    step(5, "model_call", 120),
    step(6, "tool_result", 301, { toolUseId: "t2" }),
    step(7, "model_call", 360),
  ];

  test("approved: what it did before it asked, then the approved call with its answer and what followed", () => {
    const around = stepsAround(steps, { createdAt: at(0), decidedAt: at(300), status: "approved" });
    expect(seqs(around.before)).toEqual([1, 2, 3]);
    // The held call moves after, first; a step between the ask and the decision is in neither.
    expect(seqs(around.after)).toEqual([4, 6, 7]);
  });

  test("a call answered before the decision stays before", () => {
    const answered = steps.map((s) => (s.seq === 6 ? { ...s, createdAt: at(200) } : s));
    const around = stepsAround(answered, { createdAt: at(0), decidedAt: at(300), status: "approved" });
    expect(seqs(around.before)).toEqual([1, 2, 3, 4]);
    expect(seqs(around.after)).toEqual([7]);
  });

  test("waiting, refused or approved without a time: nothing after, nothing moved", () => {
    const pending = stepsAround(steps, { createdAt: at(0), decidedAt: null, status: "pending" });
    expect(seqs(pending.before)).toEqual([1, 2, 3, 4]);
    expect(pending.after).toEqual([]);
    const refused = stepsAround(steps, { createdAt: at(0), decidedAt: at(300), status: "refused" });
    expect(seqs(refused.before)).toEqual([1, 2, 3, 4]);
    expect(refused.after).toEqual([]);
    expect(stepsAround(steps, { createdAt: at(0), decidedAt: null, status: "approved" }).after).toEqual([]);
  });

  test("a run that asked again later splits at this request's own time", () => {
    const around = stepsAround(steps, { createdAt: at(-60), decidedAt: null, status: "pending" });
    expect(seqs(around.before)).toEqual([1, 2]);
  });
});

describe("ADR 0273 request review helpers", () => {
  const tOf = (lng: string): TFunction => {
    const instance = i18next.createInstance();
    void instance.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
    return instance.t;
  };
  const pt = tOf("pt-BR");
  const en = tOf("en");

  test("approvalPlace and whereOnCard show only what the title doesn't already say", () => {
    expect(approvalPlace({ params: { owner: "acme", repo: "loja", pullNumber: 12 } })).toBe("acme/loja");
    expect(approvalPlace({ params: { channel: "sales" } })).toBe("#sales");
    expect(
      whereOnCard("acme/loja", "Atualizar a descrição do PR #12", { kind: "connector", name: "GitHub", logo: true }),
    ).toEqual({
      card: "acme/loja",
      marked: true,
    });
    expect(
      whereOnCard("acme/loja", "Merge PR #12 in acme/loja", { kind: "connector", name: "GitHub", logo: true }),
    ).toEqual({
      card: "GitHub",
      marked: true,
    });
    expect(whereOnCard("#sales", "Enviar mensagem", { kind: "connector", name: "Painel", logo: false })).toEqual({
      card: "#sales · Painel",
      marked: false,
    });
    expect(whereOnCard("docs/a.md", "Enviar e-mail", { kind: "mail", name: "Gmail", logo: true })).toEqual({
      card: null,
      marked: false,
    });
  });

  test("approvalDetail drops raw params and repeats of title/service", () => {
    expect(
      approvalDetail(
        {
          tool: "github_update_pull_request",
          params: { owner: "acme", repo: "loja", pullNumber: 5 },
          connector: "github",
          detail: "owner=acme",
          email: null,
        },
        { title: "Atualizar a descrição do PR #5", service: "GitHub" },
      ),
    ).toBe("acme/loja");
    expect(
      approvalDetail(
        {
          tool: "github_merge_pull_request",
          params: { owner: "acme", repo: "loja", pullNumber: 5 },
          connector: "github",
          detail: "acme/loja",
          email: null,
        },
        { title: "Merge PR #5 in acme/loja", service: "GitHub" },
      ),
    ).toBe("GitHub");
    expect(approvalDetail({ tool: "send_email", params: {}, connector: null, detail: "", email })).toBe(
      "ana@acme.com · Re: Question",
    );
  });

  test("approvalChange identifies description, comment, message, and text; skips emails", () => {
    expect(
      approvalChange({ tool: "github_update_pull_request", params: { pullNumber: 12, body: "New body" }, email: null }),
    ).toEqual({ kind: "description", key: "body", text: "New body" });
    expect(approvalChange({ tool: "github_add_issue_comment", params: { body: "LGTM" }, email: null })).toEqual({
      kind: "comment",
      key: "body",
      text: "LGTM",
    });
    expect(approvalChange({ tool: "slack_send_message", params: { text: "Hello team" }, email: null })).toEqual({
      kind: "message",
      key: "text",
      text: "Hello team",
    });
    expect(approvalChange({ tool: "send_email", params: { body: "Thanks!" }, email })).toBeNull();
  });

  test("approvalWarning assigns danger strictly to production", () => {
    expect(approvalWarning({ tool: "vercel_deploy", scope: "vercel:deploy", params: {} })).toEqual({
      warning: "production",
      tone: "danger",
    });
    expect(
      approvalWarning({ tool: "update_config", scope: "custom:ops:write", params: { env: "production" } }),
    ).toEqual({
      warning: "production",
      tone: "danger",
    });
    expect(approvalWarning({ tool: "send_email", scope: "mail:send", params: {} })).toEqual({
      warning: "leaves",
      tone: "warn",
    });
    expect(approvalWarning({ tool: "github_delete_branch", scope: "github:refs.delete", params: {} })).toEqual({
      warning: "noUndo",
      tone: "warn",
    });
    expect(approvalWarning({ tool: "github_merge_pull_request", scope: "github:pr.merge", params: {} })).toEqual({
      warning: "revert",
      tone: "quiet",
    });
    expect(approvalWarning({ tool: "draft_email", scope: "mail:draft", params: {} })).toEqual({
      warning: "unsent",
      tone: "quiet",
    });
    expect(approvalWarning({ tool: "goal_upsert", scope: "panel:write", params: {} })).toBeNull();
  });

  test("approvalEndedAt prefers decidedAt, or runAt/expiresAt when expired", () => {
    expect(
      approvalEndedAt({
        status: "pending",
        decidedAt: null,
        expiresAt: "2026-10-01T10:15:00Z",
        runAt: null,
        executedAt: null,
      }),
    ).toBeNull();
    expect(
      approvalEndedAt({
        status: "approved",
        decidedAt: "2026-10-01T10:05:00Z",
        expiresAt: "2026-10-01T10:15:00Z",
        runAt: null,
        executedAt: null,
      }),
    ).toBe("2026-10-01T10:05:00Z");
    expect(
      approvalEndedAt({
        status: "expired",
        decidedAt: null,
        expiresAt: "2026-10-01T10:15:00Z",
        runAt: null,
        executedAt: null,
      }),
    ).toBe("2026-10-01T10:15:00Z");
    expect(
      approvalEndedAt({
        status: "expired",
        decidedAt: "2026-10-01T10:02:00Z",
        expiresAt: "2026-10-01T10:30:00Z",
        runAt: "2026-10-01T10:10:00Z",
        executedAt: null,
      }),
    ).toBe("2026-10-01T10:10:00Z");
  });

  test("GitHub action+object titles, approvalDoing lowercase, and siteName prefix stripping", () => {
    const updateBody = {
      tool: "github_update_pull_request",
      title: "GitHub: update PR",
      params: { owner: "acme", repo: "app", pullNumber: 128, body: "Nova descrição" },
      connector: "github",
      scope: "github:write",
      email: null,
    };
    expect(approvalTitle(pt, updateBody)).toBe("Atualizar a descrição do PR #128");
    expect(approvalTitle(en, updateBody)).toBe("Update the description of PR #128");
    expect(approvalDoing(pt, updateBody, "pt-BR")).toBe("atualizar a descrição do PR #128");

    expect(siteName("www.loja.exemplo")).toBe("loja.exemplo");
    expect(siteName("m.github.com")).toBe("github.com");
  });

  test("code-tool approvals always surface the concrete action instead of 'Run bash/python code'", () => {
    const legacy = {
      tool: "run_code",
      title: "Run bash code",
      scope: "sandbox:run",
      connector: null,
      email: null,
      params: { language: "bash", code: "curl -s https://api.mercadopago.com/v1/payments" },
    };

    const withWhy = {
      ...legacy,
      why: "Rodar código bash para somar os pagamentos de ontem no Mercado Pago. O relatório da manhã precisa do total.",
    };
    expect(approvalTitle(pt, withWhy)).toBe("Somar os pagamentos de ontem no Mercado Pago");
    expect(approvalDoing(pt, withWhy, "pt-BR")).toBe("somar os pagamentos de ontem no Mercado Pago");

    const withAction = {
      ...legacy,
      params: { ...legacy.params, action: "Consultar saldo da conta na Stripe" },
      why: "Preciso desse número para o fechamento.",
    };
    expect(approvalTitle(pt, withAction)).toBe("Consultar saldo da conta na Stripe");
    expect(approvalDoing(pt, withAction, "pt-BR")).toBe("consultar saldo da conta na Stripe");

    // Server English fallbacks localize to the viewer's language instead of showing English or "Rodar código".
    const withKeys = {
      tool: "run_code",
      title: "Use saved key PAY_TOKEN",
      scope: "sandbox:run",
      connector: null,
      email: null,
      params: { language: "python", code: "print(1)", keys: ["PAY_TOKEN"] },
      why: null,
    };
    expect(approvalTitle(pt, withKeys)).toBe("Usar a chave PAY_TOKEN");
    expect(approvalDoing(pt, withKeys, "pt-BR")).toBe("usar a chave PAY_TOKEN");
    expect(approvalTitle(en, withKeys)).toBe("Use saved key PAY_TOKEN");

    const bare = {
      ...legacy,
      title: "Run python code",
      params: { language: "python", code: "print(1)" },
      why: null,
    };
    expect(approvalTitle(pt, bare)).toBe("Executar uma ação no computador");
    expect(approvalDoing(pt, bare, "pt-BR")).toBe("executar uma ação no computador");
    expect(approvalTitle(en, bare)).toBe("Perform an action on the computer");

    const skill = {
      tool: "run_skill_script",
      title: "Run script report.py of the skill vendas",
      scope: "sandbox:run",
      connector: null,
      email: null,
      params: { skill: "vendas", path: "report.py" },
      why: null,
    };
    expect(approvalTitle(pt, skill)).toBe("Usar a habilidade vendas");
    expect(approvalTitle(en, skill)).toBe("Use the vendas skill");

    const admin = {
      tool: "run_as_admin",
      title: "Run as administrator",
      scope: "sandbox:run",
      connector: null,
      email: null,
      params: { script: "systemctl restart app" },
      why: null,
    };
    expect(approvalTitle(pt, admin)).toBe("Executar uma ação de administrador no computador");
    expect(approvalTitle(en, admin)).toBe("Perform an administrator action on the computer");
  });
});
