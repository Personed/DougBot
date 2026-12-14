import type { ApiClient, DougTemplateMember, TeamTemplate } from "@talos/client";
import { ApiProvider } from "@talos/client";
import type { CompanyAnswers } from "@talos/client/lib/onboarding";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { MembersStep } from "@/features/onboarding/doug";
import { CompanyFields, type PickedFile } from "@/features/onboarding/steps";
import { ToastHost } from "@/ui";
import { AuthScaffold } from "@/ui/auth/AuthScaffold";

/*
 * The onboarding's company and Doug team screens on the board (docs/adr/doug-0042-onboarding-curto.md): the app's own
 * components over sample data, one address each (`/onboarding-empresa`, `/time-doug-quem`), to be looked at in a
 * browser.
 */

const member = (
  handle: string,
  name: string,
  role: string,
  over: Partial<DougTemplateMember> = {},
): DougTemplateMember => ({
  handle,
  name,
  role,
  line: "",
  qg: null,
  channel: null,
  reportsTo: null,
  needsComputer: false,
  rightHand: false,
  routines: 0,
  skills: 0,
  ...over,
});

const MEMBERS: DougTemplateMember[] = [
  member("doug", "DOUG", "Braço direito · gerente da operação", { rightHand: true }),
  member("rosa", "ROSA", "Diretora de arte"),
  member("sony", "SONY", "Vídeo e motion", { needsComputer: true }),
  member("mark", "MARK", "Líder do QG de Tráfego", { qg: "trafego" }),
  ...[
    "Copywriter",
    "Diretor de Criativo",
    "Estrategista de Mídia",
    "Analista de Resultado",
    "Humanizador",
    "Gestor de Contas",
    "Pesquisador",
    "Revisor",
    "Financeiro de Tráfego",
  ].map((r, i) => member(`trafego-${i}`, r, r, { reportsTo: "mark" })),
  member("chess", "CHESS", "Estrategista"),
  member("kiara", "KIARA", "Financeiro"),
  member("junin", "JUNIN", "Código e automações", { needsComputer: true }),
];

const DOUG = {
  id: "doug",
  name: "Time Doug",
  sub: "",
  description:
    "Design, vídeo, tráfego, estratégia, social media, código e financeiro. Sem memória: aprendem a sua empresa.",
  team: { agents: [], newChannels: [], routines: [], skills: [] },
  members: MEMBERS,
} as unknown as TeamTemplate & { members: DougTemplateMember[] };

const fakeApi = (): ApiClient =>
  ({
    artifacts: { upload: async () => ({ id: "f1", title: "cardapio-2026.pdf" }) },
  }) as unknown as ApiClient;

/** A phone as wide as the browser gives it, the sky and the right hand above, as in the first run. */
function Phone({
  title,
  subtitle,
  progress,
  children,
}: {
  title: string;
  subtitle: string;
  progress: string;
  children: ReactNode;
}) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const [api] = useState(fakeApi);
  return (
    <QueryClientProvider client={qc}>
      <ApiProvider client={api}>
        <ToastHost>
          <View style={{ flex: 1 }}>
            <AuthScaffold
              sky="low"
              title={title}
              subtitle={subtitle}
              progress={progress}
              agent={{ color: "sky", eyes: "round", id: "doug", name: "Doug" }}
              onBack={() => {}}
              scrollToFocus
              toolbar
            >
              {children}
            </AuthScaffold>
          </View>
        </ToastHost>
      </ApiProvider>
    </QueryClientProvider>
  );
}

export function TimeDougEmpresa() {
  const [value, setValue] = useState<CompanyAnswers>({
    business: "store",
    line: "",
    site: "@padariaaurora",
    files: [],
  });
  const [files, setFiles] = useState<PickedFile[]>([
    { uri: "file:///cardapio.pdf", name: "cardapio-2026.pdf", type: "application/pdf" },
  ]);
  return (
    <Phone title="Conte sobre a sua empresa" subtitle="Oi, Ana. Eu sou o Doug." progress="Passo 1 de 2 · Sua empresa">
      <CompanyFields value={value} onChange={setValue} files={files} onFiles={setFiles} />
    </Phone>
  );
}

export function TimeDougQuem() {
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  return (
    <Phone
      title="Quem entra no seu time?"
      subtitle="Todos vêm marcados. Tire quem você não precisa."
      progress="Passo 2 de 2 · Seu time"
    >
      <MembersStep
        doug={DOUG}
        unchecked={unchecked}
        onToggle={(h) =>
          setUnchecked((s) => {
            const n = new Set(s);
            if (!n.delete(h)) n.add(h);
            return n;
          })
        }
        failed={null}
        creating={false}
        onCreate={() => {}}
      />
    </Phone>
  );
}
