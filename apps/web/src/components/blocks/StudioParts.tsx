import type { BlockChange, useBlockValues } from "@talos/client";
import { Button, Field, Icon, Input, Segmented, Textarea } from "@talos/ui";
import type { BlockViewPart, ChecklistStatus, StudioVoter } from "@talos/ui/blocks/spec";
import { type MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";

export type StudioValues = ReturnType<typeof useBlockValues>;

export interface StudioSayContext {
  say: (key: string, text: string) => void;
  said: ReadonlySet<string>;
  busy: boolean;
}

function SaidText() {
  const { t } = useTranslation();
  return <>{t("blocks.said")}</>;
}

/** Stacked micro-avatars showing teammate picks/votes on collaborative studio cards. */
export function VoterStack({ voters }: { voters: StudioVoter[] }) {
  if (voters.length === 0) return null;
  return (
    <span className="sb-voters" title={voters.map((v) => v.name).join(", ")}>
      {voters.slice(0, 4).map((v) => (
        <span key={v.id} className="sb-voter" title={v.name}>
          {v.initials}
        </span>
      ))}
    </span>
  );
}

/** Subtle attribution pill showing who changed a collaborative control last. */
export function ChangeNote({ change }: { change: BlockChange | undefined }) {
  if (!change?.name) return null;
  return <span className="sb-change-note">{change.name}</span>;
}

/** Weekly lineup (`Grade Semanal`) paired with 3x3 Instagram profile grid preview (`Raio-X 3x3`). */
export function ScheduleGridPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "schedule_grid" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const [mode, setMode] = useState<"week" | "grid">("week");
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const dayMap =
    typeof stateObj.days === "object" && stateObj.days !== null && !Array.isArray(stateObj.days)
      ? { ...(stateObj.days as Record<string, string>) }
      : {};
  const commitKey = `${p.key}.commit`;
  const commitSaid = speak.said.has(commitKey);

  const toggleItem = (id: string) => {
    const currentIds = p.items.filter((x) => x.selected).map((x) => x.id);
    const nextIds = currentIds.includes(id) ? currentIds.filter((x) => x !== id) : [...currentIds, id];
    values.set({ [p.stateKey]: { ...stateObj, selected: nextIds } });
  };

  const shiftDay = (id: string, currentDay: string) => {
    if (p.days.length < 2) return;
    const at = p.days.indexOf(currentDay);
    const nextDay = p.days[(at + 1) % p.days.length] ?? currentDay;
    values.set({ [p.stateKey]: { ...stateObj, days: { ...dayMap, [id]: nextDay } } });
  };

  const cycleCoverOrder = (idx: number) => {
    if (p.feedCovers.length < 2) return;
    const ids = p.feedCovers.map((c) => c.id);
    const nextIdx = (idx + 1) % ids.length;
    const tmp = ids[idx];
    const target = ids[nextIdx];
    if (!tmp || !target) return;
    ids[idx] = target;
    ids[nextIdx] = tmp;
    values.set({ [p.stateKey]: { ...stateObj, order: ids } });
  };

  return (
    <div className="sb-studio-card">
      <div className="sb-studio-head">
        <div className="sb-studio-titles">
          {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
          <small className="sb-studio-sub">
            {mode === "week" ? p.words.selectedCount : `${p.account || "@marca"} · ${p.words.coversHint}`}
          </small>
        </div>
        <Segmented
          size="sm"
          label={p.label || p.words.scheduleMode}
          value={mode}
          onValueChange={(v) => setMode(v as "week" | "grid")}
          options={[
            { value: "week", label: p.words.scheduleMode },
            { value: "grid", label: p.words.feedGridMode },
          ]}
        />
      </div>

      {mode === "week" ? (
        <ul className="sb-week-list">
          {p.items.map((item) => (
            <li key={item.id} className="sb-week-row" data-on={item.selected || undefined}>
              <button
                type="button"
                className="sb-week-check"
                aria-pressed={item.selected}
                onClick={() => toggleItem(item.id)}
              >
                <span className="spec-block__idea-check" aria-hidden="true">
                  {item.selected && <Icon name="check" size={14} />}
                </span>
                <b>{item.day}</b>
              </button>
              <div className="sb-week-body">
                <b>{item.title}</b>
                {(item.format || item.funnel || item.owner) && (
                  <small>{[item.format, item.funnel, item.owner].filter(Boolean).join(" · ")}</small>
                )}
              </div>
              {p.days.length >= 2 && (
                <Button variant="ghost" size="sm" onClick={() => shiftDay(item.id, item.day)}>
                  {p.words.moveDay}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="sb-feed-grid">
          {p.feedCovers.map((cover, idx) => (
            <button
              key={cover.id}
              type="button"
              className="sb-feed-cell"
              data-new="true"
              onClick={() => cycleCoverOrder(idx)}
            >
              <span className="sb-feed-badge">
                {p.words.newCoverTag} #{idx + 1}
              </span>
              <b>{cover.title}</b>
              <small>{[cover.day, cover.format].filter(Boolean).join(" · ")}</small>
            </button>
          ))}
          {p.published.slice(0, Math.max(0, 9 - p.feedCovers.length)).map((pub, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: published grid filler tiles keep array order
            <div key={idx} className="sb-feed-cell" data-tone={pub.tone || undefined}>
              <span className="sb-feed-old">{p.words.publishedTag}</span>
              <b>{pub.title}</b>
              {pub.format && <small>{pub.format}</small>}
            </div>
          ))}
        </div>
      )}

      {p.commitSay && (
        <div className="sb-studio-foot">
          <Button
            variant={commitSaid ? "default" : "primary"}
            size="sm"
            icon={commitSaid ? "check" : undefined}
            disabled={commitSaid || speak.busy || p.selectedCount === 0}
            onClick={() => speak.say(commitKey, p.commitSay)}
          >
            {commitSaid ? <SaidText /> : p.commitLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Rosa art proofing board with aspect ratio switcher, Safe Zone HUD overlay, and spatial revision pins. */
export function ArtReviewPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "art_review" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const approveKey = `${p.key}.approve`;
  const reviseKey = `${p.key}.revise`;
  const approveSaid = speak.said.has(approveKey);
  const reviseSaid = speak.said.has(reviseKey);

  const patchState = (patch: Record<string, unknown>) => {
    values.set({ [p.stateKey]: { ...stateObj, ...patch } });
  };

  const dropPin = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(5, Math.min(95, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
    const y = Math.max(5, Math.min(95, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
    const next = [...p.pins, { x, y, note: `Ponto ${x}%, ${y}%` }].slice(-12);
    patchState({ pins: next });
  };

  const addQuickPin = (note: string) => {
    const next = [...p.pins, { x: 42, y: Math.min(82, 26 + p.pins.length * 14), note }].slice(-12);
    patchState({ pins: next });
  };

  return (
    <div className="sb-studio-card">
      <div className="sb-studio-head">
        <div className="sb-studio-titles">
          {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
          <small className="sb-studio-sub">{p.words.tapPinHint}</small>
        </div>
        <div className="sb-studio-controls">
          <Segmented
            size="sm"
            label={p.words.ratio45}
            value={p.ratio}
            onValueChange={(v) => patchState({ ratio: v })}
            options={[
              { value: "4:5", label: p.words.ratio45 },
              { value: "9:16", label: p.words.ratio916 },
              { value: "1:1", label: p.words.ratio11 },
            ]}
          />
          <Button
            variant={p.safeZone ? "primary" : "default"}
            size="sm"
            onClick={() => patchState({ safeZone: !p.safeZone })}
          >
            {p.safeZone ? p.words.hideSafeZone : p.words.showSafeZone}
          </Button>
        </div>
      </div>

      {p.variants.length > 1 && (
        <div className="spec-block__filters" role="radiogroup" aria-label={p.label || p.activeVariant.label}>
          {p.variants.map((v) => (
            <button
              key={v.id}
              type="button"
              className="spec-block__filter"
              aria-pressed={v.id === p.activeVariantId}
              onClick={() => patchState({ variant: v.id })}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}

      <div className="sb-art-split">
        {/* biome-ignore lint/a11y/useSemanticElements: interactive proofing canvas records click coordinates */}
        <div
          role="button"
          tabIndex={0}
          className="sb-art-stage"
          data-ratio={p.ratio}
          data-tone={p.activeVariant.tone ?? "dark"}
          aria-label={p.words.tapPinHint}
          onClick={dropPin}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              addQuickPin(p.words.quickPins[0] ?? "Ajuste");
            }
          }}
        >
          {p.activeVariant.image && (
            <img className="sb-art-img" src={p.activeVariant.image} alt={p.activeVariant.label} loading="lazy" />
          )}
          <div className="sb-art-copy">
            {p.activeVariant.eyebrow && <span className="sb-art-eyebrow">{p.activeVariant.eyebrow}</span>}
            {p.activeVariant.title && <b>{p.activeVariant.title}</b>}
            {p.activeVariant.sub && <small>{p.activeVariant.sub}</small>}
          </div>
          {p.safeZone && (
            <div className="sb-sz-mask" aria-hidden="true">
              <div className="sb-sz-top">{p.words.safeZoneTop}</div>
              <div className="sb-sz-right">{p.words.safeZoneRight}</div>
              <div className="sb-sz-bot">{p.words.safeZoneBottom}</div>
            </div>
          )}
          {p.pins.map((pin, idx) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: ordered revision pins on canvas
              key={idx}
              className="sb-art-pin"
              style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
              aria-hidden="true"
            >
              {idx + 1}
            </span>
          ))}
        </div>

        <div className="sb-art-side">
          {p.pins.length === 0 ? (
            <p className="sb-studio-empty">{p.words.noPinsHint}</p>
          ) : (
            <ol className="sb-pin-list">
              {p.pins.map((pin, idx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: numbered pins match overlay numbers
                <li key={idx}>
                  <span className="sb-pin-num">#{idx + 1}</span>
                  <span>{pin.note}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="sb-pin-quick">
            {p.words.quickPins.map((qp) => (
              <Button key={qp} variant="ghost" size="sm" icon="plus" onClick={() => addQuickPin(qp)}>
                {qp}
              </Button>
            ))}
            {p.pins.length > 0 && (
              <Button variant="ghost" size="sm" icon="undo" onClick={() => patchState({ pins: [] })}>
                {p.words.clearPins}
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="sb-studio-foot">
        <Button
          variant="default"
          size="sm"
          icon={reviseSaid ? "check" : "pin"}
          disabled={reviseSaid || speak.busy}
          onClick={() => speak.say(reviseKey, p.reviseSay)}
        >
          {reviseSaid ? <SaidText /> : p.reviseLabel}
        </Button>
        <Button
          variant={approveSaid ? "default" : "primary"}
          size="sm"
          icon={approveSaid ? "check" : undefined}
          disabled={approveSaid || speak.busy}
          onClick={() => speak.say(approveKey, p.approveSay)}
        >
          {approveSaid ? <SaidText /> : p.approveLabel}
        </Button>
      </div>
    </div>
  );
}

/** Meta / Instagram / Google / LinkedIn ad card preview driven by hooks + slider/compute formulas. */
export function AdPreviewPart({ part: p }: { part: Extract<BlockViewPart, { kind: "ad_preview" }> }) {
  return (
    <div className="sb-ad-card">
      <div className="sb-ad-head">
        <div className="sb-ad-account">
          <span className="spec-block__ig-ava" aria-hidden="true" />
          <b>{p.account}</b>
        </div>
        <span className="sb-ad-badge">{p.badge}</span>
      </div>
      <div className="sb-ad-stage">
        {p.format && <span className="sb-ad-fmt">{p.format}</span>}
        <b className="sb-ad-title">{p.headline}</b>
        {p.body && <p className="sb-ad-body">{p.body}</p>}
        {p.art && <small className="sb-ad-art">{p.art}</small>}
      </div>
      {p.metrics.length > 0 && (
        <div className="sb-ad-metrics">
          {p.metrics.map((m) => (
            <div key={m.label} className="sb-ad-metric">
              <small>{m.label}</small>
              <b>{m.text}</b>
            </div>
          ))}
        </div>
      )}
      <div className="sb-ad-cta-row">
        <span className="sb-ad-platform">{p.platform.toUpperCase()}</span>
        <span className="sb-ad-cta">{p.cta}</span>
      </div>
    </div>
  );
}

/** Editable outbound message card shaped like its target channel (`email`, `linkedin`, `whatsapp`, `instagram`, `slack`). */
export function ChannelDraftPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "channel_draft" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const [editing, setEditing] = useState(false);
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const sendKey = `${p.key}.send`;
  const sent = speak.said.has(sendKey);

  const patch = (next: Record<string, unknown>) => values.set({ [p.stateKey]: { ...stateObj, ...next } });

  const hasMeta = Boolean(p.from || p.to || p.attachment || (p.subject && !editing));

  return (
    <div className="sb-studio-card" data-channel={p.channel}>
      <div className="sb-studio-head sb-draft-head">
        <div className="sb-draft-meta">
          <span className="sb-pill" data-channel-pill={p.channel}>
            <Icon name={p.channel === "linkedin" ? "link" : p.channel === "slack" ? "channel" : "message"} size={14} />
            {p.channelLabel}
          </span>
        </div>
        <div className="sb-studio-controls">
          <span className="sb-pill" data-draft-status={p.edited ? "edited" : "ready"}>
            {p.edited ? p.words.edited : p.words.draftBadge}
          </span>
          {p.editable && p.edited && (
            <Button variant="ghost" size="sm" icon="undo" onClick={() => values.set({ [p.stateKey]: null })}>
              {p.words.reset}
            </Button>
          )}
          {p.editable && (
            <Button variant="ghost" size="sm" icon={editing ? "check" : "edit"} onClick={() => setEditing((v) => !v)}>
              {editing ? p.words.doneEditing : p.words.edit}
            </Button>
          )}
        </div>
      </div>

      {hasMeta && (
        <div className="sb-draft-meta-rows">
          {p.from && (
            <div className="sb-draft-meta-row">
              <span className="sb-draft-meta-key">{p.words.fromLabel}</span>
              <span className="sb-pill">{p.from}</span>
            </div>
          )}
          {p.to && (
            <div className="sb-draft-meta-row">
              <span className="sb-draft-meta-key">{p.words.toLabel}</span>
              <span className="sb-pill">{p.to}</span>
            </div>
          )}
          {p.attachment && (
            <div className="sb-draft-meta-row">
              <span className="sb-draft-meta-key">{p.words.attachmentPrefix}</span>
              <span className="sb-pill">
                <Icon name="attach" size={14} />
                {p.attachment}
              </span>
            </div>
          )}
          {p.subject && !editing && (
            <div className="sb-draft-subject">
              <span>{p.words.subjectLabel}:</span> <b>{p.subject}</b>
            </div>
          )}
        </div>
      )}

      {p.tones.length > 0 && (
        <div className="spec-block__filters">
          {p.tones.map((tone, idx) => (
            <button
              key={tone.label}
              type="button"
              className="spec-block__filter"
              aria-pressed={p.activeTone === idx}
              onClick={() =>
                values.set({
                  [p.stateKey]: {
                    tone: idx,
                    text: tone.text,
                    ...(tone.subject ? { subject: tone.subject } : {}),
                  },
                })
              }
            >
              {p.words.tonePrefix}: {tone.label}
            </button>
          ))}
        </div>
      )}

      {editing && p.editable ? (
        <div className="sb-draft-fields">
          {(p.channel === "email" || p.baseSubject) && (
            <Field label={p.words.subjectLabel}>
              <Input value={p.subject} maxLength={180} onChange={(e) => patch({ subject: e.target.value })} />
            </Field>
          )}
          <Textarea value={p.text} maxLength={2000} onChange={(e) => patch({ text: e.target.value })} />
        </div>
      ) : (
        <p className="sb-draft-body">{p.text}</p>
      )}

      <div className="sb-studio-foot">
        <Button
          variant={sent ? "default" : "primary"}
          size="sm"
          icon={sent ? "check" : undefined}
          disabled={sent || speak.busy || !p.text.trim()}
          onClick={() => speak.say(sendKey, p.approveSay)}
        >
          {sent ? <SaidText /> : p.approveLabel}
        </Button>
      </div>
    </div>
  );
}

/** Post-meeting summary decisions + action list with inline owner & due-date cyclers. */
export function MeetingActionsPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "meeting_actions" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const overrides =
    typeof stateObj.overrides === "object" && stateObj.overrides !== null && !Array.isArray(stateObj.overrides)
      ? { ...(stateObj.overrides as Record<string, { owner?: string; due?: string }>) }
      : {};
  const commitKey = `${p.key}.commit`;
  const committed = speak.said.has(commitKey);

  const toggle = (id: string) => {
    const selectedIds = p.items.filter((x) => x.selected).map((x) => x.id);
    const next = selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];
    values.set({ [p.stateKey]: { ...stateObj, selected: next } });
  };

  const cycleOwner = (id: string, cur: string) => {
    if (p.owners.length === 0) return;
    const next = p.owners[(p.owners.indexOf(cur) + 1) % p.owners.length] ?? cur;
    values.set({
      [p.stateKey]: { ...stateObj, overrides: { ...overrides, [id]: { ...overrides[id], owner: next } } },
    });
  };

  const cycleDue = (id: string, cur: string) => {
    if (p.dates.length === 0) return;
    const next = p.dates[(p.dates.indexOf(cur) + 1) % p.dates.length] ?? cur;
    values.set({
      [p.stateKey]: { ...stateObj, overrides: { ...overrides, [id]: { ...overrides[id], due: next } } },
    });
  };

  return (
    <div className="sb-studio-card">
      {(p.label || p.duration) && (
        <div className="sb-studio-head">
          {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
          {p.duration && <span className="sb-pill">{p.duration}</span>}
        </div>
      )}

      {p.decisions.length > 0 && (
        <div className="sb-decisions">
          <div className="spec-block__eyebrow">{p.words.decisionsLabel}</div>
          <div className="sb-decision-pills">
            {p.decisions.map((d) => (
              <span key={d} className="sb-pill">
                {d}
              </span>
            ))}
          </div>
        </div>
      )}

      <ul className="sb-meeting-list">
        {p.items.map((item) => (
          <li key={item.id} className="sb-meeting-row" data-on={item.selected || undefined}>
            <button
              type="button"
              className="sb-meeting-chk"
              aria-pressed={item.selected}
              onClick={() => toggle(item.id)}
            >
              <span className="spec-block__idea-check" aria-hidden="true">
                {item.selected && <Icon name="check" size={14} />}
              </span>
              <span className="sb-meeting-text">{item.text}</span>
            </button>
            <div className="sb-meeting-tags">
              {p.owners.length > 0 && (
                <button type="button" className="spec-block__filter" onClick={() => cycleOwner(item.id, item.owner)}>
                  @{item.owner || p.owners[0]}
                </button>
              )}
              {p.dates.length > 0 && (
                <button type="button" className="spec-block__filter" onClick={() => cycleDue(item.id, item.due)}>
                  {item.due || p.dates[0]}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <div className="sb-studio-foot">
        <Button
          variant={committed ? "default" : "primary"}
          size="sm"
          icon={committed ? "check" : undefined}
          disabled={committed || speak.busy || p.selectedCount === 0}
          onClick={() => speak.say(commitKey, p.commitSay)}
        >
          {committed ? <SaidText /> : p.commitLabel}
        </Button>
      </div>
    </div>
  );
}

/** Modular scope / deliverable toggles feeding compute formulas automatically. */
export function ScopeBuilderPart({
  part: p,
  values,
}: {
  part: Extract<BlockViewPart, { kind: "scope_builder" }>;
  values: StudioValues;
}) {
  const toggle = (id: string) => {
    const next = p.selectedIds.includes(id) ? p.selectedIds.filter((x) => x !== id) : [...p.selectedIds, id];
    values.set({ [p.stateKey]: next });
  };

  return (
    <div className="sb-studio-card">
      <div className="sb-studio-head">
        {p.label ? <div className="spec-block__eyebrow">{p.label}</div> : <span />}
        <span className="sb-pill">{p.words.includedModules}</span>
      </div>

      <ul className="sb-scope-list">
        {p.items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="sb-scope-row"
              aria-pressed={item.selected}
              data-on={item.selected || undefined}
              onClick={() => toggle(item.id)}
            >
              <span className="spec-block__idea-check" aria-hidden="true">
                {item.selected && <Icon name="check" size={14} />}
              </span>
              <span className="sb-scope-main">
                <b>{item.title}</b>
                {item.desc && <small>{item.desc}</small>}
              </span>
              <span className="sb-scope-price">{item.shownPrice}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="sb-scope-total">
        <span>{p.words.subtotalLabel}</span>
        <b>{p.shownSubtotal}</b>
      </div>
    </div>
  );
}

/** Side-by-side A/B or before/after comparison card with optional direct pick & confirm action. */
export function ComparePart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "compare" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const chooseKey = `${p.key}.choose`;
  const chose = speak.said.has(chooseKey);
  const sides = [p.left, p.right];

  return (
    <div className="sb-studio-card">
      {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
      <div className="sb-compare-grid">
        {sides.map((side) => {
          const picked = p.selected === side.id;
          const body = (
            <>
              <div className="sb-compare-top">
                <span className="sb-pill">{side.badge}</span>
                {p.selectable && (
                  <span className="spec-block__idea-check" aria-hidden="true">
                    {picked && <Icon name="check" size={14} />}
                  </span>
                )}
              </div>
              <b className="sb-compare-title">{side.title}</b>
              {side.body && <p className="sb-compare-body">{side.body}</p>}
              {side.metrics.length > 0 && (
                <div className="sb-compare-metrics">
                  {side.metrics.map((m) => (
                    <div key={m.label}>
                      <small>{m.label}</small>
                      <b>{m.text}</b>
                    </div>
                  ))}
                </div>
              )}
            </>
          );
          if (!p.selectable || !p.name) {
            return (
              <div key={side.id} className="sb-compare-side" data-tone={side.tone}>
                {body}
              </div>
            );
          }
          const fieldName = p.name;
          return (
            <button
              key={side.id}
              type="button"
              className="sb-compare-side"
              aria-pressed={picked}
              data-tone={side.tone}
              data-on={picked || undefined}
              onClick={() => values.set({ [fieldName]: side.id })}
            >
              {body}
            </button>
          );
        })}
      </div>
      {p.selectable && p.chooseSay && (
        <div className="sb-studio-foot">
          <Button
            variant={chose ? "default" : "primary"}
            size="sm"
            icon={chose ? "check" : undefined}
            disabled={chose || speak.busy}
            onClick={() => speak.say(chooseKey, p.chooseSay)}
          >
            {chose ? <SaidText /> : p.chooseLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Go-live readiness tracker cycling pending/done/blocked states with 1-tap nudge or launch CTA. */
export function ChecklistPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "checklist" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const raw = values.state[p.stateKey];
  const current =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? { ...(raw as Record<string, string>) } : {};
  const actKey = `${p.key}.${p.allReady ? "ready" : "nudge"}`;
  const acted = speak.said.has(actKey);

  const cycleStatus = (id: string, status: ChecklistStatus) => {
    const order: ChecklistStatus[] = ["pending", "done", "blocked"];
    const next = order[(order.indexOf(status) + 1) % order.length] ?? "done";
    values.set({ [p.stateKey]: { ...current, [id]: next } });
  };

  const labelMap: Record<ChecklistStatus, string> = {
    done: p.words.statusDone,
    pending: p.words.statusPending,
    blocked: p.words.statusBlocked,
  };

  return (
    <div className="sb-studio-card">
      <div className="sb-studio-head">
        {p.label ? <div className="spec-block__eyebrow">{p.label}</div> : <span />}
        <span className="sb-pill" data-ready={p.allReady || undefined}>
          {p.words.readyBadge}
        </span>
      </div>

      <div className="spec-block__progress">
        <span className="spec-block__track">
          <span style={{ width: `${p.pct}%` }} />
        </span>
      </div>

      <ul className="sb-chk-list">
        {p.items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="sb-chk-row"
              data-status={item.status}
              onClick={() => cycleStatus(item.id, item.status)}
            >
              <span className="sb-chk-dot" aria-hidden="true">
                {item.status === "done" && <Icon name="check" size={14} />}
                {item.status === "blocked" && <Icon name="alert" size={14} />}
              </span>
              <span className="sb-chk-body">
                <b>{item.text}</b>
                {(item.owner || item.note) && (
                  <small>{[item.owner ? `@${item.owner}` : "", item.note].filter(Boolean).join(" · ")}</small>
                )}
              </span>
              <span className="sb-chk-state" data-status={item.status}>
                {labelMap[item.status]}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="sb-studio-foot">
        <Button
          variant={acted ? "default" : p.allReady ? "primary" : "default"}
          size="sm"
          icon={acted ? "check" : undefined}
          disabled={acted || speak.busy}
          onClick={() => speak.say(actKey, p.allReady ? p.readySay : p.nudgeSay)}
        >
          {acted ? <SaidText /> : p.allReady ? p.readyLabel : p.nudgeLabel}
        </Button>
      </div>
    </div>
  );
}

/** Saveable trend & swipe-file reference radar with safe `https://` links. */
export function ReferencesPart({
  part: p,
  values,
  speak,
}: {
  part: Extract<BlockViewPart, { kind: "references" }>;
  values: StudioValues;
  speak: StudioSayContext;
}) {
  const useKey = `${p.key}.use`;
  const used = speak.said.has(useKey);

  const toggleSave = (id: string) => {
    const cur = p.items.filter((x) => x.saved).map((x) => x.id);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    values.set({ [p.stateKey]: next });
  };

  return (
    <div className="sb-studio-card">
      <div className="sb-studio-head">
        {p.label ? <div className="spec-block__eyebrow">{p.label}</div> : <span />}
        <span className="sb-pill">{p.words.savedCount}</span>
      </div>

      <ul className="sb-ref-list">
        {p.items.map((item) => (
          <li key={item.id} className="sb-ref-card" data-saved={item.saved || undefined}>
            <div className="sb-ref-top">
              <div className="sb-ref-meta">
                <span className="spec-block__idea-fmt">{item.source}</span>
                {item.format && <span className="spec-block__idea-funnel">{item.format}</span>}
              </div>
              <div className="sb-ref-acts">
                {item.url && (
                  <a className="ac-link sb-ref-link" href={item.url} target="_blank" rel="noopener noreferrer">
                    {p.words.openLinkLabel}
                  </a>
                )}
                <Button
                  variant={item.saved ? "primary" : "ghost"}
                  size="sm"
                  icon={item.saved ? "check" : "plus"}
                  onClick={() => toggleSave(item.id)}
                >
                  {item.saved ? p.words.savedRef : p.words.saveRef}
                </Button>
              </div>
            </div>
            <b className="sb-ref-title">{item.title}</b>
            {item.insight && <p className="sb-ref-insight">{item.insight}</p>}
          </li>
        ))}
      </ul>

      {p.savedCount > 0 && (
        <div className="sb-studio-foot">
          <Button
            variant={used ? "default" : "primary"}
            size="sm"
            icon={used ? "check" : undefined}
            disabled={used || speak.busy}
            onClick={() => speak.say(useKey, p.useSay)}
          >
            {used ? <SaidText /> : p.useLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
