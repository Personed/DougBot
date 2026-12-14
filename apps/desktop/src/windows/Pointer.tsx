import { shownName } from "@talos/client/lib/shown-name";
import { Button, Icon, type IconName, matchesWords, SearchSelect, Spinner, Tip } from "@talos/ui";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../app";
import type { PointerMessage, PointerOpenPayload, PointerTargets, ScreenHitTarget } from "../host/types";
import { Activity, Conversation, type SentTurn } from "../pointer/Conversation";
import { dismiss, usePanelMotion } from "../pointer/motion";
import { MAX_PINS, type Pin } from "../pointer/selection";
import { suggestAgentForScreen } from "../pointer/suggest-agent";
import { Face, PinnedFrames, sameHit, Targeting } from "../pointer/Targeting";
import { useDictation } from "../pointer/use-dictation";
import "../pointer/pointer.css";

const MAX_LENGTH = 4000;
const QUICK: [IconName, string, string][] = [
  ["list", "Resumir", "Summarize"],
  ["question", "Explicar", "Explain"],
  ["clock", "O que mudou?", "What changed?"],
  ["reply", "Responder", "Draft reply"],
];
const MULTI: typeof QUICK = [
  ["swap", "Comparar", "Compare"],
  ["list", "Resumir tudo", "Summarize all"],
  ["merge", "Cruzar informações", "Cross-check"],
];

function Pins({ pt, pins, remove }: { pt: boolean; pins: Pin[]; remove: (pin: Pin) => void }) {
  return (
    <div className="pt-pins" data-multi={pins.length > 1 || undefined}>
      {pins.map((pin, index) => {
        const { app, selection, label, text, windowTitle } = pin.hit;
        const content = (selection || label || text || windowTitle || "").trim();
        const detail = content.split("\n", 1)[0]?.trim();
        const description = detail && detail !== app ? `${app}: ${content.slice(0, 140).replace(/\s+/g, " ")}` : app;
        const sameApp = pins.some((other) => other !== pin && other.hit.app === app);
        return (
          <Tip button key={pin.id} tip={description} look="ac-tip--title" align="center">
            <Button
              size="sm"
              variant="ghost"
              className="pt-pin"
              onClick={() => remove(pin)}
              aria-label={`${pt ? "Remover" : "Remove"} ${index + 1}: ${description}`}
            >
              {pins.length > 1 ? <span className="pt-number">{index + 1}</span> : <Icon name="pointer" size={16} />}
              <span className="pt-pin__app">{sameApp && detail ? detail : app}</span>
              {pins.length === 1 && detail && detail !== app && <span className="pt-pin__detail">{detail}</span>}
              <Icon name="close" size={14} />
            </Button>
          </Tip>
        );
      })}
    </div>
  );
}

export function Pointer() {
  const host = useHost();
  const [session, setSession] = useState<{
    id: number;
    mode: PointerOpenPayload["mode"];
    cursor: PointerOpenPayload["cursor"];
  } | null>(host.fake ? { id: 0, mode: "pointing", cursor: { x: 120, y: 80 } } : null);
  const sequence = useRef(0);
  useLayoutEffect(() => {
    const unsubscribe = host.onPointerOpen(({ mode, cursor }) => setSession({ id: ++sequence.current, mode, cursor }));
    const hidden = () => {
      if (document.hidden && !host.fake) setSession(null);
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [host]);

  if (!session) return null;
  return (
    <PointerSession
      key={session.id}
      mode={session.mode}
      cursor={session.cursor}
      onClose={() => {
        if (session.id !== sequence.current) return;
        if (host.fake) setSession({ id: ++sequence.current, mode: "pointing", cursor: session.cursor });
        else {
          setSession(null);
          void host.pointerHide().catch(() => {});
        }
      }}
    />
  );
}

function PointerSession({
  mode,
  cursor,
  onClose,
}: Pick<PointerOpenPayload, "mode" | "cursor"> & { onClose: () => void }) {
  const host = useHost();
  const { i18n } = useTranslation();
  const pt = i18n.language.toLowerCase().startsWith("pt");
  const [pointing, setPointing] = useState(mode === "pointing");
  const [origin, setOrigin] = useState(cursor);
  const [hover, setHover] = useState<ScreenHitTarget | null>(null);
  const onHover = useCallback(
    (next: ScreenHitTarget | null) => setHover((previous) => (sameHit(previous, next) ? previous : next)),
    [],
  );
  const [pins, setPins] = useState<Pin[]>([]);
  const prior = useRef<Pin[] | null>(null);
  const sequence = useRef(0);
  const [targets, setTargets] = useState<PointerTargets | null>(null);
  const [chosen, setChosen] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [channel, setChannel] = useState<string | null>(null);
  const [since, setSince] = useState<string>();
  const [messages, setMessages] = useState<PointerMessage[]>([]);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const turns = useRef(new Map<string, SentTurn>());
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const chat = messages.length > 0;
  const { panel, grip, cancelMove } = usePanelMotion(pointing, pins);

  useEffect(() => {
    if (targets) return;
    let active = true;
    void host
      .pointerTargets()
      .then((result) => {
        if (active) setTargets(result);
      })
      .catch(() => {
        if (active) setTargets({ workspaces: [], defaultServer: null, defaultOrgId: null, defaultAgentId: null });
      });
    return () => {
      active = false;
    };
  }, [host, targets]);

  const options = useMemo(
    () =>
      targets?.workspaces.flatMap((workspace) =>
        workspace.agents.map((agent) => ({
          workspace,
          agent,
          value: JSON.stringify([workspace.server, workspace.orgId, agent.id]),
          label: shownName(agent.name),
          description: `@${agent.handle}`,
          group: targets.workspaces.some((other) => other !== workspace && other.orgName === workspace.orgName)
            ? `${workspace.orgName} · ${workspace.server.replace(/^https?:\/\//, "")}`
            : workspace.orgName,
          leading: <Face agent={agent} />,
        })),
      ) ?? [],
    [targets],
  );
  const initial =
    options.find(
      ({ workspace, agent }) =>
        workspace.server === targets?.defaultServer &&
        workspace.orgId === targets.defaultOrgId &&
        agent.id === targets.defaultAgentId,
    ) ?? options[0];
  const manual = preview ?? chosen;
  const suggestion =
    !manual && initial
      ? suggestAgentForScreen(initial.workspace.agents, pointing ? hover : (pins.at(-1)?.hit ?? null))
      : null;
  const selected = options.find((option) => option.value === chosen) ?? initial;
  const current =
    options.find((option) =>
      manual ? option.value === manual : option.workspace === initial?.workspace && option.agent === suggestion?.agent,
    ) ?? initial;
  const name = current?.label ?? "Doug";
  const destination = current
    ? { server: current.workspace.server, orgId: current.workspace.orgId, agentId: current.agent.id }
    : null;
  const focus = () => input.current?.focus({ preventScroll: true });
  const voice = useDictation(
    destination && { ...destination, channelId: channel },
    pt,
    (text, channelId) => {
      if (channelId) {
        setChosen(current?.value);
        setChannel(channelId);
      }
      setDraft((value) => [value.trim(), text].filter(Boolean).join(" "));
    },
    setError,
  );
  const dictating = voice.state !== "idle";
  const recording = voice.state === "recording";
  const busy = sending || dictating;
  const tooLong = draft.length > MAX_LENGTH && Array.from(draft.trim()).length > MAX_LENGTH;
  const disconnected = targets && !current;

  useLayoutEffect(() => {
    if (!pointing && !dictating && !sending) input.current?.focus({ preventScroll: true });
  }, [pointing, dictating, sending]);

  useEffect(() => {
    if (!channel || !since || !selected || sending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const { workspace, agent } = selected;
      const result = await host
        .pointerPoll(workspace.server, workspace.orgId, channel, agent.id, since)
        .catch(() => null);
      if (!active) return;
      if (result?.messages.length) {
        setMessages(result.messages);
        setWorking(result.working);
        setStatus(result.statusText);
      }
      timer = setTimeout(poll, result?.working ? 650 : 2000);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [host, channel, since, selected, sending]);

  const choose = (value: string) => {
    setChosen(value);
    if (value !== selected?.value) {
      setError(null);
      setChannel(null);
      setSince(undefined);
      setMessages([]);
      setWorking(false);
      setStatus(null);
      turns.current.clear();
    }
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };
  const close = () => {
    if (dictating) voice.cancel();
    dismiss(root.current, onClose);
  };
  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.isComposing ||
      panel.current?.querySelector('[aria-expanded="true"]')
    )
      return;
    event.preventDefault();
    if (cancelMove()) return;
    if (dictating) voice.cancel();
    else close();
  });
  const outside = useEffectEvent((event: PointerEvent) => {
    if (event.button === 0 && event.target === root.current && !panel.current?.querySelector('[aria-expanded="true"]'))
      close();
  });
  useEffect(() => {
    if (pointing) return;
    window.addEventListener("keydown", handleEscape);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", handleEscape);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [pointing]);

  const finish = (pinned: Pin[], cancelled = false) => {
    if (preview && !cancelled) choose(preview);
    setPreview(undefined);
    prior.current = null;
    setPins(pinned);
    setHover(null);
    setPointing(false);
    void host.pointerLocked(true).catch(() => {});
  };
  const pick = (hit: ScreenHitTarget | null, more: boolean) => {
    const existing = hit && pins.find((pin) => sameHit(pin.hit, hit));
    if (existing) {
      if (more) setPins(pins.filter((pin) => pin !== existing));
      else finish(pins);
      return;
    }
    const selected = hit ? [...pins, { id: `pin-${++sequence.current}`, hit }] : pins;
    if (!more || selected.length >= MAX_PINS) finish(selected);
    else setPins(selected);
  };
  const cycle = (step: number) => {
    if (!current || options.length < 2) return;
    const next = options[(options.indexOf(current) + step + options.length) % options.length];
    if (next) setPreview(next.value);
  };
  const submit = async (prompt = draft) => {
    const text = prompt.trim();
    if (!text || busy || !destination || !current || Array.from(text).length > MAX_LENGTH) return;
    const selection = pins.map((pin) => pin.hit);
    const screen = selection[0] ?? null;
    const key = `pending-${++sequence.current}`;
    const turn = { pins: selection, key };
    turns.current.set(key, turn);
    setChosen(current.value);
    setSending(true);
    setError(null);
    setDraft("");
    setStatus(null);
    setWorking(true);
    setMessages((items) => [
      ...items,
      {
        id: key,
        authorType: "person",
        authorId: "me",
        authorName: "",
        body: text,
        createdAt: new Date().toISOString(),
        screen,
      },
    ]);
    try {
      const result = await host.pointerAsk({
        ...destination,
        channelId: channel,
        text,
        screen,
        pins: selection.length > 1 ? selection : null,
        captureRect: screen?.rect ?? null,
      });
      turns.current.delete(key);
      turns.current.set(result.messageId, turn);
      setMessages((items) =>
        items.map((item) => (item.id === key ? { ...item, id: result.messageId, createdAt: result.createdAt } : item)),
      );
      setChannel(result.channelId);
      setSince((date) => date ?? result.createdAt);
      setPins([]);
    } catch {
      turns.current.delete(key);
      setMessages((items) => items.filter((item) => item.id !== key));
      setWorking(false);
      setDraft(prompt);
      setError(pt ? "Não foi possível enviar. Tente de novo." : "Couldn’t send. Try again.");
    } finally {
      setSending(false);
    }
  };
  const openChat = (path?: string) => {
    if (!destination) return;
    void host
      .pointerOpenChat(destination.server, destination.orgId, destination.agentId, channel, path)
      .catch(() => setError(pt ? "Não consegui abrir o TALOS." : "Couldn’t open TALOS."));
  };
  const handoff = async () => {
    if (!destination || !channel || !current) return;
    const latest = messages.findLast((message) => message.authorType === "agent" && message.body.trim());
    const context = messages.findLast((message) => message.screen);
    const result = await host
      .pointerHandoffNotch({
        ...destination,
        channelId: channel,
        agentName: name,
        orgName: current.workspace.orgName,
        agentLook: current.agent.look,
        text: (!working && latest?.body.trim()) || status || (pt ? `${name} está trabalhando…` : `${name} is working…`),
        label: context?.screen?.app,
      })
      .catch(() => null);
    if (!result?.handedOff) setError(pt ? "O Notch não está disponível." : "Notch is unavailable.");
    else if (host.fake) close();
  };

  const placeholder = chat
    ? pt
      ? "Continuar conversa…"
      : "Ask a follow-up…"
    : pins.length > 1
      ? pt
        ? `Sobre os ${pins.length} itens…`
        : `About these ${pins.length} items…`
      : pins.length
        ? pt
          ? "Pergunte sobre isso…"
          : "Ask about this…"
        : pt
          ? "Escreva aqui…"
          : "Write a message…";
  const addLabel = pins.length
    ? pt
      ? "Adicionar seleção"
      : "Add selection"
    : pt
      ? "Apontar na tela"
      : "Point at screen";
  const micLabel = recording ? (pt ? "Parar e transcrever" : "Stop and transcribe") : pt ? "Ditar por voz" : "Dictate";
  const remove = (pin: Pin) => {
    setPins((items) => items.filter((item) => item !== pin));
    focus();
  };

  return (
    <div className="pt-root" ref={root}>
      {!sending && <PinnedFrames pins={pins} pointing={pointing} />}
      {pointing ? (
        <Targeting
          pt={pt}
          agent={current?.agent}
          name={name}
          pins={pins}
          initial={origin}
          hover={hover}
          onHover={onHover}
          onPick={pick}
          onCycle={cycle}
          onUndo={() => setPins((items) => items.slice(0, -1))}
          onCancel={() => (prior.current ? finish(prior.current, true) : close())}
        />
      ) : (
        <div className="pt-panel" ref={panel} role="dialog" aria-label={name} data-chat={chat || undefined}>
          <div className="pt-glass" />
          <div className="pt-header" data-flow="head">
            <SearchSelect
              className="pt-agents"
              disabled={busy || options.length < 2}
              value={current?.value}
              options={options}
              aria-label={`${pt ? "Trocar agente" : "Switch agent"}: ${name}`}
              labels={
                pt
                  ? {
                      search: "Buscar agente",
                      searchPlaceholder: "Nome ou workspace",
                      list: "Agentes",
                      noResults: "Nenhum agente encontrado",
                    }
                  : {
                      search: "Find agent",
                      searchPlaceholder: "Name or workspace",
                      list: "Agents",
                      noResults: "No agents found",
                    }
              }
              matches={(option, query) =>
                matchesWords([option.label, option.description, option.group].join(" "), query)
              }
              renderValue={() => (
                <span className="pt-identity" key={current?.value}>
                  <Face agent={current?.agent} />
                  <b>{name}</b>
                  {suggestion && (
                    <span className="pt-auto">
                      <Icon name="sparkle" size={14} />
                      Auto
                    </span>
                  )}
                </span>
              )}
              onValueChange={choose}
            />
            <button type="button" className="pt-grip" aria-label={pt ? "Mover painel" : "Move panel"} {...grip} />
            {!chat && pins.length === 1 && <Pins pt={pt} pins={pins} remove={remove} />}
            {chat && channel && (
              <>
                {host.platform === "mac" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="shrink"
                    className="pt-notch"
                    disabled={busy}
                    aria-label={pt ? "Continuar no Notch" : "Continue in Notch"}
                    onClick={() => void handoff()}
                  >
                    Notch
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon="external"
                  disabled={busy}
                  aria-label={pt ? "Abrir no TALOS" : "Open in TALOS"}
                  onClick={() => openChat()}
                />
              </>
            )}
            <Button variant="ghost" size="sm" icon="close" aria-label={pt ? "Fechar" : "Close"} onClick={close} />
          </div>
          {chat && destination && (
            <Conversation
              {...destination}
              messages={messages}
              turns={turns.current}
              working={working}
              status={status}
              pt={pt}
              onOpen={openChat}
              onError={setError}
            />
          )}
          <div className="pt-foot" data-flow="dock">
            {!sending && (pins.length > 1 || (chat && pins.length === 1)) && (
              <Pins pt={pt} pins={pins} remove={remove} />
            )}
            {(error || disconnected || tooLong) && (
              <div role="alert" className="pt-error">
                <Icon name="alert" size={16} />
                <span>
                  {disconnected
                    ? pt
                      ? "Entre em um workspace no TALOS."
                      : "Sign in to a TALOS workspace."
                    : tooLong
                      ? pt
                        ? "Use até 4.000 caracteres."
                        : "Use up to 4,000 characters."
                      : error}
                </span>
                {disconnected && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="refresh"
                    aria-label={pt ? "Tentar de novo" : "Retry"}
                    onClick={() => setTargets(null)}
                  />
                )}
              </div>
            )}
            <div className="pt-dock">
              {dictating ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="close"
                    aria-label={pt ? "Cancelar ditado" : "Cancel dictation"}
                    onClick={voice.cancel}
                  />
                  <div className="pt-voice" role="status">
                    {recording ? (
                      <>
                        <Activity voice />
                        {pt ? "Ouvindo…" : "Listening…"}
                        <time>{voice.time}</time>
                      </>
                    ) : (
                      <>
                        <Spinner size={14} />
                        {voice.state === "starting"
                          ? pt
                            ? "Abrindo microfone…"
                            : "Starting mic…"
                          : pt
                            ? "Transcrevendo…"
                            : "Transcribing…"}
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={pins.length ? "plus" : "pointerTool"}
                    aria-label={addLabel}
                    disabled={sending || pins.length === MAX_PINS}
                    onClick={(event) => {
                      prior.current = pins;
                      setOrigin(event.detail ? { x: event.clientX, y: event.clientY } : cursor);
                      setError(null);
                      setPointing(true);
                    }}
                  />
                  <textarea
                    rows={1}
                    className="pt-input"
                    ref={input}
                    value={draft}
                    placeholder={placeholder}
                    readOnly={sending}
                    aria-label={pt ? "Mensagem" : "Message"}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      void submit();
                    }}
                  />
                </>
              )}
              {(!dictating || recording) && (
                <Button
                  variant={recording ? "primary" : "ghost"}
                  size="sm"
                  icon={recording ? "stop" : "mic"}
                  aria-label={micLabel}
                  disabled={sending || !current}
                  onClick={() => void voice.toggle()}
                />
              )}
              {!dictating && (
                <Button
                  className="pt-send"
                  size="sm"
                  variant="primary"
                  icon="send"
                  aria-label={pt ? "Enviar" : "Send"}
                  loading={sending || !targets}
                  disabled={!current || !draft.trim() || tooLong}
                  onClick={() => void submit()}
                />
              )}
            </div>
            {!chat && !!pins.length && !draft.trim() && !dictating && !disconnected && (
              <div className="pt-quick-row">
                {(pins.length > 1 ? MULTI : QUICK).map(([icon, portuguese, english]) => {
                  const prompt = pt ? portuguese : english;
                  return (
                    <Button
                      key={icon}
                      variant="ghost"
                      size="sm"
                      icon={icon}
                      disabled={!current}
                      onClick={() => void submit(prompt)}
                    >
                      {prompt}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
