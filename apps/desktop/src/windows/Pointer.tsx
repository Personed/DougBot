import { DougLogoImage } from "@talos/ui";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../app";
import type {
  PointerAgent,
  PointerCreateTaskResult,
  PointerMessage,
  PointerOpenPayload,
  PointerTargets,
  PointerWorkspace,
  ScreenHitRect,
  ScreenHitTarget,
} from "../host/types";
import "../pointer/pointer.css";
import { suggestAgentForScreen } from "../pointer/suggest-agent";

type Phase = "pointing" | "composer" | "chat";

interface PinnedScreen {
  id: string;
  hit: ScreenHitTarget;
}

const MAX_PINS = 5;

const CARD_WIDTH = 460;
const PILL_WIDTH = 470;
const PILL_HEIGHT = 48;
const CARD_HEIGHT = 430;
const MARGIN = 14;

/** Deterministic accent color for any app badge (Calendar, Slack, Safari, Notion, etc.). */
function appBadgeColor(app: string): string {
  const lower = app.toLowerCase();
  if (lower.includes("calendar") || lower.includes("calend")) return "#ef4444";
  if (lower.includes("slack")) return "#611f69";
  if (lower.includes("safari") || lower.includes("chrome") || lower.includes("arc") || lower.includes("browser"))
    return "#2563eb";
  if (lower.includes("message") || lower.includes("whatsapp")) return "#16a34a";
  if (lower.includes("notion")) return "#18181b";
  if (lower.includes("code") || lower.includes("cursor")) return "#0284c7";
  if (lower.includes("figma")) return "#a855f7";
  if (lower.includes("mail")) return "#3b82f6";
  let hash = 0;
  for (let i = 0; i < app.length; i += 1) hash = (hash * 31 + app.charCodeAt(i)) | 0;
  const palette = ["#16a34a", "#0891b2", "#7c3aed", "#db2777", "#ea580c", "#2563eb"];
  return palette[Math.abs(hash) % palette.length] ?? "#16a34a";
}

function appInitial(app: string): string {
  return (app.trim()[0] ?? "A").toUpperCase();
}

function snippetOf(hit: ScreenHitTarget, max = 46): string {
  const raw = hit.selection || hit.label || hit.text || hit.windowTitle || "";
  const flat = raw.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function clamp(v: number, low: number, high: number): number {
  return Math.max(low, Math.min(v, Math.max(low, high)));
}

/** Places the floating pill or card cleanly under (or above) the pointed element, clamped to viewport. */
function anchorPosition(
  rect: ScreenHitRect | null,
  vw: number,
  vh: number,
  width: number,
  height: number,
): { left: number; top: number } {
  if (!rect) {
    return {
      left: Math.round(clamp((vw - width) / 2, MARGIN, vw - width - MARGIN)),
      top: Math.round(clamp(vh * 0.22, MARGIN, vh - height - MARGIN)),
    };
  }
  const preferredLeft = rect.x + rect.width / 2 - width / 2;
  const left = Math.round(clamp(preferredLeft, MARGIN, vw - width - MARGIN));
  const belowTop = rect.y + rect.height + 12;
  if (belowTop + height <= vh - MARGIN) {
    return { left, top: Math.round(belowTop) };
  }
  const aboveTop = rect.y - height - 12;
  if (aboveTop >= MARGIN) {
    return { left, top: Math.round(aboveTop) };
  }
  return { left, top: Math.round(clamp(vh - height - MARGIN, MARGIN, vh - height - MARGIN)) };
}

/** Lightweight inline markdown renderer for agent replies in the floating card. */
function renderReplyMarkdown(text: string): ReactNode {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];

  const renderInline = (line: string, keyPrefix: string): ReactNode[] => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    let offset = 0;
    return parts.map((part) => {
      const k = `${keyPrefix}-${offset}`;
      offset += part.length;
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return <strong key={`${k}-b`}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return <code key={`${k}-c`}>{part.slice(1, -1)}</code>;
      }
      return part;
    });
  };

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    let itemOffset = 0;
    blocks.push(
      <ul key={key}>
        {listItems.map((item) => {
          const itemKey = `${key}-${itemOffset}`;
          itemOffset += item.length + 1;
          return <li key={itemKey}>{renderInline(item, itemKey)}</li>;
        })}
      </ul>,
    );
    listItems = [];
  };

  let lineOffset = 0;
  for (const raw of lines) {
    const k = `l-${lineOffset}`;
    lineOffset += raw.length + 1;
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-•*]\s+(.+)$/);
    if (bullet?.[1]) {
      listItems.push(bullet[1]);
      continue;
    }
    flushList(`ul-${k}`);
    if (line.trim() === "") continue;
    blocks.push(<p key={`p-${k}`}>{renderInline(line, `p-${k}`)}</p>);
  }
  flushList("ul-end");
  return blocks;
}

/** Simulated desktop elements when previewing `?window=pointer` in the browser dev harness. */
const DEMO_ELEMENTS: Array<{ id: string; hit: ScreenHitTarget }> = [
  {
    id: "calendar",
    hit: {
      app: "Calendar",
      windowTitle: "December 2026",
      role: "AXGroup",
      label: "Launch review",
      text: "Launch review — 11 AM to 12 PM (Wed 9)",
      rect: { x: 28, y: 28, width: 320, height: 112 },
    },
  },
  {
    id: "slack",
    hit: {
      app: "Slack",
      windowTitle: "#support · Acme Labs",
      role: "AXStaticText",
      label: "Jenny 9:21 AM",
      text: "I'll write back to all three. where does this actually stand?",
      rect: { x: 368, y: 28, width: 320, height: 112 },
    },
  },
  {
    id: "vscode",
    hit: {
      app: "VS Code",
      windowTitle: "pointer.ts — DougBot",
      role: "AXTextArea",
      label: "TypeError: Cannot read properties of undefined",
      text: "TypeError: Cannot read properties of undefined (reading 'channelId') at ask (pointer.ts:524)",
      rect: { x: 28, y: 160, width: 320, height: 112 },
    },
  },
  {
    id: "figma",
    hit: {
      app: "Figma",
      windowTitle: "Campanha Q4 — Criativo Reels",
      role: "AXGroup",
      label: "Hero Headline",
      text: "Aponte na tela e resolva sem trocar de app — CTA principal do anúncio",
      rect: { x: 368, y: 160, width: 320, height: 112 },
    },
  },
];

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}

function formatRecTime(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export function Pointer() {
  const host = useHost();
  const { i18n } = useTranslation();
  const pt = i18n.language.toLowerCase().startsWith("pt");
  const isMacPlatform = host.platform === "mac";

  const [phase, setPhase] = useState<Phase>("pointing");
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 360, y: 220 });
  const [hovered, setHovered] = useState<ScreenHitTarget | null>(null);
  const [pins, setPins] = useState<PinnedScreen[]>([]);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<ScreenHitRect | null>(null);

  const [targets, setTargets] = useState<PointerTargets | null>(null);
  const [server, setServer] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [autoReason, setAutoReason] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [creatingTaskId, setCreatingTaskId] = useState<string | null>(null);
  const [createdTasks, setCreatedTasks] = useState<Record<string, PointerCreateTaskResult>>({});

  // Voice dictation state
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [recMs, setRecMs] = useState(0);

  const [channelId, setChannelId] = useState<string | null>(null);
  const [sinceIso, setSinceIso] = useState<string | null>(null);
  const [messages, setMessages] = useState<PointerMessage[]>([]);
  const [working, setWorking] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const justLockedRef = useRef(false);
  const manualAgentRef = useRef(false);
  const pinSeqRef = useRef(0);
  const lastScreenContextRef = useRef<ScreenHitTarget[]>([]);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recStartedAtRef = useRef(0);

  const locked = pins[pins.length - 1]?.hit ?? null;

  const stopMediaTracks = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  const loadTargets = useCallback(() => {
    void host
      .pointerTargets()
      .then((res) => {
        setTargets(res);
        setServer((cur) => cur ?? res.defaultServer);
        setOrgId((cur) => cur ?? res.defaultOrgId);
        setAgentId((cur) => cur ?? res.defaultAgentId);
      })
      .catch(() => {});
  }, [host]);

  useEffect(() => {
    loadTargets();
  }, [loadTargets]);

  useEffect(() => {
    return host.onPointerOpen((payload: PointerOpenPayload) => {
      stopMediaTracks();
      setRecording(false);
      setTranscribing(false);
      setRecMs(0);
      manualAgentRef.current = false;
      setAutoReason(null);
      setError(null);
      setPickerOpen(false);
      setDragStart(null);
      setDragRect(null);
      setCursor(payload.cursor);
      setHovered(null);
      setPins([]);
      setChannelId(null);
      setSinceIso(null);
      setMessages([]);
      setCreatedTasks({});
      setWorking(false);
      setStatusText(null);
      setDraft("");
      setPhase(payload.mode === "quick" ? "composer" : "pointing");
      loadTargets();
    });
  }, [host, loadTargets, stopMediaTracks]);

  const closeOverlay = useCallback(() => {
    stopMediaTracks();
    setRecording(false);
    setPickerOpen(false);
    void host.pointerHide().catch(() => {});
  }, [host, stopMediaTracks]);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setRecMs(Date.now() - recStartedAtRef.current);
    }, 200);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => () => stopMediaTracks(), [stopMediaTracks]);

  const allAgentOptions = useMemo(() => {
    if (!targets) return [];
    return targets.workspaces.flatMap((ws) => ws.agents.map((ag) => ({ ws, ag })));
  }, [targets]);

  const activeWorkspace: PointerWorkspace | null = useMemo(() => {
    if (!targets) return null;
    return targets.workspaces.find((w) => w.server === server && w.orgId === orgId) ?? targets.workspaces[0] ?? null;
  }, [targets, server, orgId]);

  const activeAgent: PointerAgent | null = useMemo(() => {
    if (!activeWorkspace) return null;
    return activeWorkspace.agents.find((a) => a.id === agentId) ?? activeWorkspace.agents[0] ?? null;
  }, [activeWorkspace, agentId]);

  const agentName = activeAgent?.name ?? "Doug";

  const cycleAgent = useCallback(() => {
    if (allAgentOptions.length < 2) return;
    const idx = allAgentOptions.findIndex((o) => o.ws.server === server && o.ws.orgId === orgId && o.ag.id === agentId);
    const next = allAgentOptions[(idx + 1) % allAgentOptions.length];
    if (!next) return;
    manualAgentRef.current = true;
    setAutoReason(null);
    setServer(next.ws.server);
    setOrgId(next.ws.orgId);
    setAgentId(next.ag.id);
    setChannelId(null);
  }, [allAgentOptions, server, orgId, agentId]);

  // Smart specialist auto-pick based on what the user pointed at (unless they manually picked an agent).
  useEffect(() => {
    if (manualAgentRef.current || !activeWorkspace) return;
    const sample = phase === "pointing" ? hovered : locked;
    if (!sample) return;
    const suggestion = suggestAgentForScreen(activeWorkspace.agents, sample);
    if (suggestion) {
      setAgentId(suggestion.agent.id);
      setAutoReason(suggestion.reason);
      setChannelId(null);
    } else if (autoReason) {
      const rightHand = activeWorkspace.agents.find((a) => a.isRightHand) ?? activeWorkspace.agents[0];
      if (rightHand) setAgentId(rightHand.id);
      setAutoReason(null);
      setChannelId(null);
    }
  }, [activeWorkspace, hovered, locked, phase, autoReason]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeOverlay();
      } else if (e.key === "Tab" && phase === "pointing") {
        e.preventDefault();
        cycleAgent();
      } else if (e.key === "Enter" && phase === "pointing" && pins.length > 0) {
        e.preventDefault();
        justLockedRef.current = true;
        setPhase("composer");
        void host.pointerLocked(true).catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeOverlay, cycleAgent, host, phase, pins.length]);

  useEffect(() => {
    if (phase === "composer" || phase === "chat") {
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [phase]);

  const scrollTrigger = `${messages.length}:${working}:${statusText ?? ""}`;
  useEffect(() => {
    if (bodyRef.current && scrollTrigger) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [scrollTrigger]);

  // Poll the DM channel while the floating mini-chat is open.
  useEffect(() => {
    if (phase !== "chat" || !server || !orgId || !channelId || !agentId) return;
    let active = true;
    const tick = () => {
      void host
        .pointerPoll(server, orgId, channelId, agentId, sinceIso ?? undefined)
        .then((res) => {
          if (!active) return;
          if (res.messages.length > 0) setMessages(res.messages);
          const hasAgentReply = res.messages.some((m) => m.authorType === "agent" && m.body.trim().length > 0);
          setWorking(res.working || (!hasAgentReply && sending));
          setStatusText(res.statusText);
        })
        .catch(() => {});
    };
    tick();
    const timer = setInterval(tick, working ? 650 : 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [host, phase, server, orgId, channelId, agentId, sinceIso, sending, working]);

  const enterPointing = () => {
    setPins([]);
    setPickerOpen(false);
    setPhase("pointing");
    void host.pointerLocked(false).catch(() => {});
  };

  const appendPin = (hit: ScreenHitTarget, keepPointing: boolean) => {
    pinSeqRef.current += 1;
    const pin: PinnedScreen = { id: `pin-${pinSeqRef.current}`, hit };
    setPins((prev) => (prev.length >= MAX_PINS ? [...prev.slice(1), pin] : [...prev, pin]));
    if (!keepPointing) {
      justLockedRef.current = true;
      setPhase("composer");
      void host.pointerLocked(true).catch(() => {});
    }
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (phase !== "pointing") return;
    const x = Math.round(e.clientX);
    const y = Math.round(e.clientY);
    setCursor({ x, y });

    if (dragStart) {
      const rx = Math.min(dragStart.x, x);
      const ry = Math.min(dragStart.y, y);
      const rw = Math.abs(x - dragStart.x);
      const rh = Math.abs(y - dragStart.y);
      if (rw >= 10 && rh >= 10) {
        setDragRect({ x: rx, y: ry, width: rw, height: rh });
      }
      return;
    }

    if (host.fake) {
      const match = DEMO_ELEMENTS.find(
        (d) =>
          x >= d.hit.rect.x &&
          x <= d.hit.rect.x + d.hit.rect.width &&
          y >= d.hit.rect.y &&
          y <= d.hit.rect.y + d.hit.rect.height,
      );
      setHovered(match?.hit ?? null);
      return;
    }

    void host
      .pointerHit(x, y)
      .then((hit) => setHovered(hit))
      .catch(() => {});
  };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (phase !== "pointing" || e.button !== 0) return;
    setDragStart({ x: Math.round(e.clientX), y: Math.round(e.clientY) });
    setDragRect(null);
  };

  const handleMouseUp = (e: MouseEvent<HTMLDivElement>) => {
    if (phase !== "pointing" || e.button !== 0) return;
    const start = dragStart;
    setDragStart(null);
    const multi = e.shiftKey;
    if (dragRect && dragRect.width >= 16 && dragRect.height >= 16) {
      const regionHit: ScreenHitTarget = hovered
        ? { ...hovered, rect: dragRect }
        : { app: "Screen", label: pt ? "Área selecionada" : "Selected area", rect: dragRect };
      setDragRect(null);
      appendPin(regionHit, multi);
      return;
    }
    setDragRect(null);
    if (hovered) {
      appendPin(hovered, multi);
      return;
    }
    if (start && !multi) {
      justLockedRef.current = true;
      if (pins.length === 0) setPins([]);
      setPhase("composer");
      void host.pointerLocked(true).catch(() => {});
    }
  };

  const handleBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if (justLockedRef.current) {
      justLockedRef.current = false;
      return;
    }
    if (phase === "pointing") return;
    if (e.target === e.currentTarget) closeOverlay();
  };

  const handleSubmit = async (overrideText?: string) => {
    const text = (overrideText ?? draft).trim();
    if (!text || sending) return;
    const ws = activeWorkspace;
    const ag = activeAgent;
    if (!ws || !ag) {
      setError(pt ? "Conecte-se a um workspace no DougBot para enviar." : "Sign in to a DougBot workspace to send.");
      return;
    }
    setError(null);
    setPickerOpen(false);
    setSending(true);
    setDraft("");

    const pinHits = pins.map((p) => p.hit);
    const primaryHit = pinHits[0] ?? null;
    if (pinHits.length > 0) lastScreenContextRef.current = pinHits;

    const startedAt = sinceIso ?? new Date(Date.now() - 2000).toISOString();
    if (!sinceIso) setSinceIso(startedAt);
    const optimistic: PointerMessage = {
      id: `local-${Date.now()}`,
      authorType: "person",
      authorId: "me",
      authorName: "",
      body: text,
      createdAt: new Date().toISOString(),
      screen: primaryHit ? { app: primaryHit.app, label: primaryHit.label, text: primaryHit.text } : null,
    };
    setMessages((prev) => [...prev, optimistic]);
    setWorking(true);
    setStatusText(null);
    setPhase("chat");

    try {
      const res = await host.pointerAsk({
        server: ws.server,
        orgId: ws.orgId,
        agentId: ag.id,
        channelId,
        text,
        screen: primaryHit,
        pins: pinHits.length > 1 ? pinHits : null,
        captureRect: primaryHit?.rect ?? null,
      });
      setChannelId(res.channelId);
      setServer(res.server);
      setOrgId(res.orgId);
      setAgentId(res.agentId);
      setPins([]);
    } catch (err) {
      setWorking(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const toggleVoice = async () => {
    const ws = activeWorkspace;
    const ag = activeAgent;
    if (!ws || !ag) {
      setError(pt ? "Conecte-se a um workspace para ditar por voz." : "Sign in to a workspace to dictate.");
      return;
    }
    if (transcribing) return;

    if (recording) {
      setRecording(false);
      if (host.fake) {
        setTranscribing(true);
        try {
          const res = await host.pointerTranscribe({
            server: ws.server,
            orgId: ws.orgId,
            agentId: ag.id,
            channelId,
            audioBase64: "AA==",
            mimeType: "audio/webm",
            durationMs: Math.max(500, Date.now() - recStartedAtRef.current),
            language: pt ? "pt" : "en",
          });
          if (res.channelId) setChannelId(res.channelId);
          if (res.text) setDraft((cur) => (cur.trim() ? `${cur.trim()} ${res.text}` : res.text));
          setTimeout(() => inputRef.current?.focus(), 20);
        } finally {
          setTranscribing(false);
        }
        return;
      }
      const mr = mediaRecorderRef.current;
      if (mr && mr.state !== "inactive") {
        mr.stop();
      } else {
        stopMediaTracks();
      }
      return;
    }

    setError(null);
    setRecMs(0);
    recStartedAtRef.current = Date.now();

    if (host.fake) {
      setRecording(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const durationMs = Math.max(300, Date.now() - recStartedAtRef.current);
        const type = recorder.mimeType || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type });
        stopMediaTracks();
        if (blob.size === 0) return;
        setTranscribing(true);
        void blobToBase64(blob)
          .then((audioBase64) =>
            host.pointerTranscribe({
              server: ws.server,
              orgId: ws.orgId,
              agentId: ag.id,
              channelId,
              audioBase64,
              mimeType: type,
              durationMs,
              language: pt ? "pt" : "en",
            }),
          )
          .then((res) => {
            if (res.channelId) setChannelId(res.channelId);
            if (res.text) setDraft((cur) => (cur.trim() ? `${cur.trim()} ${res.text}` : res.text));
            setTimeout(() => inputRef.current?.focus(), 20);
          })
          .catch(() => {
            setError(pt ? "Não consegui transcrever o áudio agora." : "Could not transcribe audio right now.");
          })
          .finally(() => {
            setTranscribing(false);
          });
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      stopMediaTracks();
      setError(pt ? "Permita o microfone para ditar por voz." : "Allow microphone access to dictate.");
    }
  };

  const handleHandoffNotch = async () => {
    const ws = activeWorkspace;
    const ag = activeAgent;
    if (!ws || !ag || !channelId) return;
    const latestAgent = [...messages].reverse().find((m) => m.authorType === "agent" && m.body.trim());
    const text =
      latestAgent?.body.trim() ||
      statusText ||
      (pt ? `${ag.name} está trabalhando nisso…` : `${ag.name} is working on it…`);
    const label = lastScreenContextRef.current[0]?.app;
    await host
      .pointerHandoffNotch({
        server: ws.server,
        orgId: ws.orgId,
        orgName: ws.orgName,
        agentId: ag.id,
        agentName: ag.name,
        agentLook: ag.look,
        channelId,
        text,
        label,
      })
      .catch(() => {});
  };

  const handlePasteReply = async (text: string) => {
    await host.pointerPasteReply(text).catch(() => {});
  };

  const handleCreateTask = async (msg: PointerMessage) => {
    const ws = activeWorkspace;
    const ag = activeAgent;
    if (!ws || creatingTaskId) return;
    setCreatingTaskId(msg.id);
    setError(null);
    const firstCtx = lastScreenContextRef.current[0];
    const firstLine = msg.body
      .split("\n")
      .map((l) =>
        l
          .replace(/^[-•*#\s]+/, "")
          .replace(/\*\*/g, "")
          .trim(),
      )
      .find((l) => l.length > 4);
    const title = firstCtx
      ? `${firstCtx.app}: ${(firstLine || snippetOf(firstCtx, 80) || "Ação da tela").slice(0, 120)}`
      : (firstLine || (pt ? "Tarefa criada pela tela" : "Task from screen")).slice(0, 140);
    const contextLines = lastScreenContextRef.current
      .map(
        (p, idx) =>
          `- ${lastScreenContextRef.current.length > 1 ? `#${idx + 1} ` : ""}**${p.app}**${p.label ? ` — ${p.label}` : ""}`,
      )
      .join("\n");
    const description = [
      contextLines ? `${pt ? "Contexto capturado" : "Screen context"}:\n${contextLines}` : "",
      msg.body.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const created = await host.pointerCreateTask({
        server: ws.server,
        orgId: ws.orgId,
        agentId: ag?.id ?? null,
        title,
        description,
      });
      setCreatedTasks((prev) => ({ ...prev, [msg.id]: created }));
    } catch {
      setError(pt ? "Não foi possível criar a tarefa agora." : "Could not create the task right now.");
    } finally {
      setCreatingTaskId(null);
    }
  };

  const renderAgentMenu = (centered: boolean) => {
    if (!pickerOpen || allAgentOptions.length === 0) return null;
    return (
      <div className={`pt-menu${centered ? " pt-menu--center" : ""}`} role="listbox">
        {allAgentOptions.map(({ ws, ag }) => {
          const selected = ws.server === server && ws.orgId === orgId && ag.id === agentId;
          return (
            <button
              key={`${ws.server}:${ws.orgId}:${ag.id}`}
              type="button"
              role="option"
              aria-selected={selected}
              className="pt-menu__item"
              onClick={() => {
                manualAgentRef.current = true;
                setAutoReason(null);
                setServer(ws.server);
                setOrgId(ws.orgId);
                setAgentId(ag.id);
                setChannelId(null);
                if (phase === "chat") {
                  setMessages([]);
                  setSinceIso(null);
                }
                setPickerOpen(false);
                setTimeout(() => inputRef.current?.focus(), 20);
              }}
            >
              <span className="pt-menu__who">
                <span className="pt-menu__name">{ag.name}</span>
                <span className="pt-menu__handle">@{ag.handle}</span>
              </span>
              <span className="pt-menu__org">{ws.orgName}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const activeHighlight = dragRect ?? (phase === "pointing" ? hovered?.rect : locked?.rect) ?? null;
  const activeTarget = phase === "pointing" ? hovered : locked;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const chipBelow = activeHighlight !== null && activeHighlight.y < 42;
  const chipPos = activeHighlight
    ? {
        left: Math.round(clamp(activeHighlight.x, MARGIN, vw - 260)),
        top: Math.round(chipBelow ? activeHighlight.y + activeHighlight.height + 8 : activeHighlight.y - 36),
      }
    : null;

  const anchor = anchorPosition(
    locked?.rect
      ? {
          ...locked.rect,
          height: locked.rect.height + (chipBelow && phase === "composer" ? 38 : 0),
        }
      : null,
    vw,
    vh,
    phase === "chat" ? CARD_WIDTH : PILL_WIDTH,
    phase === "chat" ? CARD_HEIGHT : PILL_HEIGHT,
  );

  const holdKeyLabel = isMacPlatform ? "⌥ direita" : "Alt direita";

  return (
    <div
      role="application"
      aria-label="DougBot Screen Pointer"
      className={`pt-root${phase === "pointing" ? " pt-root--pointing" : ""}`}
      onMouseMove={handleMouseMove}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onClick={handleBackdropClick}
      onKeyDown={(e) => {
        if (e.key === "Escape") closeOverlay();
      }}
    >
      {/* Simulated desktop elements in browser dev harness (?window=pointer) */}
      {host.fake && (
        <div className="pt-demo-bg" aria-hidden="true">
          {DEMO_ELEMENTS.map((item) => (
            <div key={item.id} className="pt-demo-card">
              <h4>{item.hit.app}</h4>
              <p>{item.hit.text}</p>
            </div>
          ))}
        </div>
      )}

      {/* Persistent numbered highlight boxes when multi-pinning (#1, #2, #3) */}
      {phase !== "chat" &&
        pins.length > 0 &&
        pins.map((pin, idx) => (
          <div
            key={pin.id}
            className="pt-pin-box"
            style={{
              left: pin.hit.rect.x,
              top: pin.hit.rect.y,
              width: pin.hit.rect.width,
              height: pin.hit.rect.height,
            }}
          >
            {pins.length > 1 && <span className="pt-pin-badge">#{idx + 1}</span>}
          </div>
        ))}

      {/* Live hover / drag green highlight box */}
      {activeHighlight && (phase === "pointing" || pins.length === 0) && (
        <div
          className={`pt-highlight${dragRect ? " pt-highlight--drag" : ""}`}
          style={{
            left: activeHighlight.x,
            top: activeHighlight.y,
            width: activeHighlight.width,
            height: activeHighlight.height,
          }}
        />
      )}

      {/* Floating context chip above/below the highlight box (single-pin mode) */}
      {activeTarget && chipPos && phase !== "chat" && pins.length <= 1 && (
        <section
          aria-label={activeTarget.app}
          className={`pt-chip${phase === "pointing" ? " pt-chip--passive" : ""}`}
          style={{ left: chipPos.left, top: chipPos.top }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <span className="pt-app-badge" style={{ background: appBadgeColor(activeTarget.app) }}>
            {appInitial(activeTarget.app)}
          </span>
          <span className="pt-chip__app">{activeTarget.app}</span>
          {snippetOf(activeTarget) && (
            <>
              <span className="pt-chip__sep" aria-hidden="true" />
              <span className="pt-chip__text">{snippetOf(activeTarget)}</span>
            </>
          )}
          {phase === "composer" && (
            <button
              type="button"
              className="pt-chip__clear"
              aria-label={pt ? "Remover seleção" : "Clear selection"}
              onClick={() => setPins([])}
            >
              ×
            </button>
          )}
        </section>
      )}

      {/* Custom crisp green cursor arrow + Doug pill while pointing */}
      {phase === "pointing" && (
        <>
          <div className="pt-cursor" style={{ left: cursor.x, top: cursor.y }}>
            <svg
              aria-hidden="true"
              className="pt-cursor__arrow"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="#22c55e"
              stroke="#ffffff"
              strokeWidth="1.8"
              strokeLinejoin="round"
            >
              <path d="M4 3l14 9-6.2 1.8L9 20 4 3z" />
            </svg>
            <span className="pt-cursor__pill">
              <DougLogoImage size={14} className="pt-cursor-logo" />
              <span>{agentName}</span>
            </span>
          </div>
          <div className="pt-hint">
            <span className="pt-hint__dot" />
            {pins.length > 0 ? (
              <>
                <span>
                  {pt
                    ? `${pins.length} ${pins.length === 1 ? "marcado" : "marcados"} · clique ou Enter`
                    : `${pins.length} pinned · click or Enter`}
                </span>
                <kbd className="pt-kbd">Shift</kbd>
                <span>{pt ? "+pin" : "+pin"}</span>
              </>
            ) : (
              <>
                <span>{pt ? "Clique ou arraste" : "Click or drag"}</span>
                <kbd className="pt-kbd">Shift</kbd>
                <span>{pt ? "vários" : "multi"}</span>
                <kbd className="pt-kbd">Tab</kbd>
                <span>{pt ? "agente" : "agent"}</span>
                <kbd className="pt-kbd">{holdKeyLabel}</kbd>
              </>
            )}
            <kbd className="pt-kbd">Esc</kbd>
          </div>
        </>
      )}

      {/* Floating composer pill with 1-click agent switcher + voice dictation */}
      {phase === "composer" && (
        <div
          role="dialog"
          aria-label={agentName}
          className="pt-pill-wrap"
          style={{ left: anchor.left, top: anchor.top }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {pins.length > 1 && (
            <div className="pt-pins-strip">
              {pins.map((pin, idx) => (
                <span key={pin.id} className="pt-pin-chip">
                  <span className="pt-pin-chip__num">#{idx + 1}</span>
                  <span className="pt-pin-chip__label">
                    {pin.hit.app}
                    {snippetOf(pin.hit, 22) ? ` · ${snippetOf(pin.hit, 22)}` : ""}
                  </span>
                  <button
                    type="button"
                    className="pt-chip__clear"
                    aria-label={pt ? `Remover pin #${idx + 1}` : `Remove pin #${idx + 1}`}
                    onClick={() => setPins((prev) => prev.filter((p) => p.id !== pin.id))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="pt-pill">
            <button
              type="button"
              className="pt-agent-pill"
              aria-expanded={pickerOpen}
              title={
                autoReason
                  ? pt
                    ? `Sugerido automaticamente (${autoReason}) — clique para trocar`
                    : `Auto-selected (${autoReason}) — click to switch`
                  : pt
                    ? "Trocar agente"
                    : "Switch agent"
              }
              onClick={() => setPickerOpen((v) => !v)}
            >
              <span className="pt-agent-pill__avatar">
                <DougLogoImage size={18} />
              </span>
              <span>{agentName}</span>
              {autoReason && <span className="pt-auto-tag">Auto</span>}
              <svg
                aria-hidden="true"
                className="pt-agent-pill__chev"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>

            <input
              ref={inputRef}
              className="pt-input"
              type="text"
              value={draft}
              placeholder={
                recording
                  ? pt
                    ? "Ouvindo… clique no microfone para parar"
                    : "Listening… click mic to stop"
                  : transcribing
                    ? pt
                      ? "Transcrevendo áudio…"
                      : "Transcribing…"
                    : pins.length > 1
                      ? pt
                        ? `Pergunte ao ${agentName} sobre os ${pins.length} itens...`
                        : `Ask ${agentName} about these ${pins.length} items...`
                      : locked
                        ? pt
                          ? `Pergunte ao ${agentName} sobre isso...`
                          : `Ask ${agentName} about this...`
                        : pt
                          ? `Mensagem para ${agentName}...`
                          : `Message ${agentName}...`
              }
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />

            {recording && <span className="pt-rec-time">{formatRecTime(recMs)}</span>}

            <button
              type="button"
              className={`pt-icon-btn${recording ? " pt-mic-btn--rec" : ""}`}
              disabled={transcribing}
              title={
                recording ? (pt ? "Parar gravação" : "Stop recording") : pt ? "Ditar por voz" : "Dictate with voice"
              }
              aria-label={recording ? (pt ? "Parar gravação" : "Stop recording") : pt ? "Ditar por voz" : "Dictate"}
              onClick={() => void toggleVoice()}
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </button>

            <button
              type="button"
              className="pt-icon-btn"
              title={pt ? "Apontar outro elemento" : "Point at screen"}
              aria-label={pt ? "Apontar na tela" : "Point at screen"}
              onClick={enterPointing}
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M5 3l14 9-6.5 1.5L10 20 5 3z" />
              </svg>
            </button>

            <button
              type="button"
              className="pt-send-btn"
              disabled={!draft.trim() || sending || recording || transcribing}
              aria-label={pt ? "Enviar" : "Send"}
              onClick={() => void handleSubmit()}
            >
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
          </div>
          {renderAgentMenu(false)}
          {error && <div className="pt-error">{error}</div>}
          {locked && !draft.trim() && !pickerOpen && !recording && (
            <div className="pt-quick-row">
              {(pins.length > 1
                ? pt
                  ? ["Comparar os itens", "Resumir tudo", "Cruzar informações"]
                  : ["Compare items", "Summarize all", "Cross-check"]
                : pt
                  ? ["Resumir", "O que mudou?", "Explicar", "Responder"]
                  : ["Summarize", "What changed?", "Explain", "Draft reply"]
              ).map((prompt) => (
                <button key={prompt} type="button" className="pt-quick-chip" onClick={() => void handleSubmit(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Expanded inline floating mini-chat card */}
      {phase === "chat" && (
        <div
          role="dialog"
          aria-label={agentName}
          className="pt-card"
          style={{ left: anchor.left, top: anchor.top }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="pt-card__head">
            <button type="button" className="pt-icon-btn" aria-label={pt ? "Fechar" : "Close"} onClick={closeOverlay}>
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>

            <button
              type="button"
              className="pt-agent-pill"
              onClick={() => setPickerOpen((v) => !v)}
              aria-expanded={pickerOpen}
            >
              <span className="pt-agent-pill__avatar">
                <DougLogoImage size={18} />
              </span>
              <span>{agentName}</span>
              <svg
                aria-hidden="true"
                className="pt-agent-pill__chev"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>

            <div className="pt-card__head-actions">
              {(isMacPlatform || host.fake) && channelId && (
                <button
                  type="button"
                  className="pt-notch-btn"
                  title={pt ? "Continuar no Notch do Mac" : "Continue in Mac Notch"}
                  onClick={() => void handleHandoffNotch()}
                >
                  <svg
                    aria-hidden="true"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <rect x="3" y="4" width="18" height="7" rx="3.5" />
                  </svg>
                  <span>Notch</span>
                </button>
              )}
              <button
                type="button"
                className="pt-icon-btn"
                title={pt ? "Abrir conversa no DougBot" : "Open conversation in DougBot"}
                aria-label={pt ? "Abrir conversa no DougBot" : "Open conversation in DougBot"}
                onClick={() => {
                  if (server && orgId) {
                    void host.pointerOpenChat(server, orgId, agentId, channelId).catch(() => {});
                  }
                }}
              >
                <svg
                  aria-hidden="true"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </button>
            </div>
          </div>

          {renderAgentMenu(true)}

          <div className="pt-card__body" ref={bodyRef}>
            {messages.map((m) => {
              const task = createdTasks[m.id];
              return (
                <div key={m.id} className={`pt-row pt-row--${m.authorType === "person" ? "user" : "agent"}`}>
                  {m.authorType === "person" && m.screen && (
                    <span
                      className="pt-app-badge"
                      title={`${m.screen.app}${m.screen.label ? `: ${m.screen.label}` : ""}`}
                      style={{ background: appBadgeColor(m.screen.app) }}
                    >
                      {appInitial(m.screen.app)}
                    </span>
                  )}
                  <div className={`pt-bubble pt-bubble--${m.authorType === "person" ? "user" : "agent"}`}>
                    {m.authorType === "person" ? m.body : renderReplyMarkdown(m.body)}
                  </div>
                  {m.authorType === "agent" && m.body.trim() && (
                    <div className="pt-actions">
                      <button
                        type="button"
                        className="pt-action-btn pt-action-btn--primary"
                        onClick={() => void handlePasteReply(m.body)}
                      >
                        {pt ? "Colar no app" : "Paste in app"}
                      </button>
                      {task ? (
                        <button
                          type="button"
                          className="pt-action-btn pt-action-btn--done"
                          onClick={() => {
                            if (server && orgId) {
                              void host.pointerOpenChat(server, orgId, agentId, channelId, task.path).catch(() => {});
                            }
                          }}
                        >
                          {pt ? `Tarefa #${task.number} ↗` : `Task #${task.number} ↗`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="pt-action-btn"
                          disabled={creatingTaskId === m.id}
                          onClick={() => void handleCreateTask(m)}
                        >
                          {creatingTaskId === m.id
                            ? pt
                              ? "Criando…"
                              : "Creating…"
                            : pt
                              ? "Criar tarefa"
                              : "Create task"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="pt-action-btn"
                        onClick={() => {
                          void navigator.clipboard?.writeText(m.body).catch(() => {});
                          setCopiedId(m.id);
                          setTimeout(() => setCopiedId((cur) => (cur === m.id ? null : cur)), 1400);
                        }}
                      >
                        {copiedId === m.id ? (pt ? "Copiado ✓" : "Copied ✓") : pt ? "Copiar" : "Copy"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {working && (
              <div className="pt-working">
                <span className="pt-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span>{statusText || (pt ? "Analisando..." : "Digging around...")}</span>
                {(isMacPlatform || host.fake) && channelId && (
                  <button type="button" className="pt-working__notch" onClick={() => void handleHandoffNotch()}>
                    {pt ? "Continuar no Notch" : "Move to Notch"}
                  </button>
                )}
              </div>
            )}

            {error && <div className="pt-error">{error}</div>}
          </div>

          <div className="pt-card__foot">
            <div className="pt-card__dock">
              <button
                type="button"
                className="pt-icon-btn"
                title={pt ? "Apontar outro elemento" : "Point at another element"}
                aria-label={pt ? "Apontar outro elemento" : "Point at another element"}
                onClick={enterPointing}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M5 3l14 9-6.5 1.5L10 20 5 3z" />
                </svg>
              </button>
              <input
                ref={inputRef}
                className="pt-input"
                type="text"
                value={draft}
                placeholder={
                  recording
                    ? pt
                      ? "Ouvindo…"
                      : "Listening…"
                    : transcribing
                      ? pt
                        ? "Transcrevendo…"
                        : "Transcribing…"
                      : pt
                        ? `Mensagem para ${agentName}...`
                        : `Message ${agentName}...`
                }
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
              {recording && <span className="pt-rec-time">{formatRecTime(recMs)}</span>}
              <button
                type="button"
                className={`pt-icon-btn${recording ? " pt-mic-btn--rec" : ""}`}
                disabled={transcribing}
                title={recording ? (pt ? "Parar gravação" : "Stop recording") : pt ? "Ditar por voz" : "Dictate"}
                aria-label={recording ? (pt ? "Parar gravação" : "Stop recording") : pt ? "Ditar por voz" : "Dictate"}
                onClick={() => void toggleVoice()}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 10a7 7 0 0 0 14 0" />
                  <line x1="12" y1="17" x2="12" y2="21" />
                </svg>
              </button>
              <button
                type="button"
                className="pt-send-btn"
                disabled={!draft.trim() || sending || recording || transcribing}
                aria-label={pt ? "Enviar" : "Send"}
                onClick={() => void handleSubmit()}
              >
                <svg
                  aria-hidden="true"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                >
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
