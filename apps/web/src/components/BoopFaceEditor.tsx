import {
  AGENT_COLORS,
  type AgentColor,
  type AgentFullLook,
  BOOP_ACTIONS,
  BOOP_HEAD_SHAPES,
  BOOP_VOICE_LOOKS,
  type BoopAction,
  type BoopEyeStyle,
  BoopFaceAvatar,
  type BoopFaceConfig,
  type BoopHeadShape,
  type BoopMotion,
  type BoopSkinCatalog,
  type BoopSkinCode,
  type BoopSkinInfo,
  type BoopView,
  type BoopVoiceLook,
  type BoopWakeOn,
  Button,
  Input,
  loadBoopSkinCatalog,
  resolveBoopColor,
  Segmented,
  Select,
  Switch,
} from "@talos/ui";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

const ANTENNA_SHAPES = new Set<BoopHeadShape>(["original", "bot", "retro-bot"]);

/**
 * Full BoopFace customization panel for agent face editing: exposes every option supported by
 * CX-ArtLab/BoopFace (2D/3D view, 13 head shapes + petals/sides/roundness, flat color + all 268
 * numbered skins grouped by series with search, eye style & color including transparent, 8 voice
 * looks, all 42 previewable expressions, antenna/interaction toggles, motion & sleep policies).
 */
export function BoopFaceEditor({ look, onChange }: { look: AgentFullLook; onChange: (look: AgentFullLook) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const boop: BoopFaceConfig = look.boop ?? {};
  const [catalog, setCatalog] = useState<BoopSkinCatalog | null>(null);
  const [seriesId, setSeriesId] = useState<string>("all");
  const [skinQuery, setSkinQuery] = useState("");
  const [previewAction, setPreviewAction] = useState<BoopAction>("idle");
  const [actionKey, setActionKey] = useState(0);

  useEffect(() => {
    let active = true;
    loadBoopSkinCatalog().then((cat) => {
      if (active && cat) setCatalog(cat);
    });
    return () => {
      active = false;
    };
  }, []);

  const patchBoop = (patch: Partial<BoopFaceConfig>) => {
    onChange({
      ...look,
      boop: { ...boop, ...patch },
    });
  };

  const view: BoopView = boop.view ?? "3d";
  const headShape: BoopHeadShape = boop.headShape ?? "original";
  const petals = boop.petals ?? 5;
  const sides = boop.sides ?? 6;
  const headRoundness = boop.headRoundness ?? 50;
  const skin = boop.skin ?? null;
  const eyeStyle: BoopEyeStyle = boop.eyeStyle ?? "round";
  const eyeColor = boop.eyeColor ?? null;
  const voiceLook = boop.voiceLook ?? null;
  const antenna = boop.antenna ?? true;
  const antennaDrag = boop.antennaDrag ?? true;
  const pointerFollow = boop.pointerFollow ?? true;
  const idleGaze = boop.idleGaze ?? true;
  const petting = boop.petting ?? true;
  const pressSqueeze = boop.pressSqueeze ?? true;
  const motion: BoopMotion = boop.motion ?? "auto";
  const autoSleep = boop.autoSleep ?? 0;
  const wakeOn: BoopWakeOn = boop.wakeOn ?? "activity";
  const hasAntenna = ANTENNA_SHAPES.has(headShape);

  const autoSleepOptions = [
    { value: "0", label: t("boopface.sleepOff") },
    { value: "15000", label: t("boopface.sleep15s") },
    { value: "30000", label: t("boopface.sleep30s") },
    { value: "60000", label: t("boopface.sleep1m") },
    { value: "120000", label: t("boopface.sleep2m") },
    { value: "300000", label: t("boopface.sleep5m") },
  ];

  const visibleSkins = useMemo(() => {
    if (!catalog) return [];
    const q = skinQuery.trim().toLowerCase();
    const list: { code: BoopSkinCode; info: BoopSkinInfo }[] = [];
    for (const s of catalog.series) {
      if (seriesId !== "all" && s.id !== seriesId) continue;
      for (const code of s.skins) {
        const info = catalog.skins[code];
        if (!info) continue;
        if (q) {
          const hay = `${code} ${info.titleEn} ${info.series} ${s.titleEn}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({ code, info });
      }
    }
    return list;
  }, [catalog, seriesId, skinQuery]);

  const currentColorHex = resolveBoopColor(look.color);
  const eyeMode: "default" | "transparent" | "custom" =
    eyeColor === "transparent" ? "transparent" : eyeColor ? "custom" : "default";

  const triggerAction = (action: BoopAction) => {
    setPreviewAction(action);
    setActionKey((k) => k + 1);
  };

  return (
    <div className="boop-ed">
      <div className="boop-ed__stage">
        <div className="boop-ed__preview">
          <BoopFaceAvatar
            appearance={look}
            size={112}
            interactive
            action={actionKey > 0 ? previewAction : null}
            actionKey={actionKey}
          />
        </div>
        <div className="boop-ed__stage-controls">
          <div className="agp-look__row">
            <span className="newag__label">{t("boopface.view")}</span>
            <Segmented<BoopView>
              size="sm"
              label={t("boopface.view")}
              value={view}
              onValueChange={(v) => patchBoop({ view: v })}
              options={[
                { value: "2d", label: "2D" },
                { value: "3d", label: "3D" },
              ]}
            />
          </div>
          <div className="agp-look__row">
            <span className="newag__label">{t("boopface.testExpression")}</span>
            <div className="boop-ed__inline">
              <Select<BoopAction>
                aria-label={t("boopface.testExpression")}
                value={previewAction}
                onValueChange={triggerAction}
                options={BOOP_ACTIONS.map((a) => ({ value: a, label: a }))}
              />
              <Button size="sm" onClick={() => triggerAction(previewAction)}>
                {t("boopface.play")}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Head shape + shape-specific controls */}
      <div className="agp-look__row">
        <span className="newag__label">{t("boopface.headShape")}</span>
        <fieldset className="boop-ed__chips" aria-label={t("look.shape")}>
          {BOOP_HEAD_SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              aria-pressed={headShape === shape}
              className={headShape === shape ? "boop-ed__chip is-active" : "boop-ed__chip"}
              onClick={() => patchBoop({ headShape: shape })}
            >
              {t(`boopface.shapes.${shape}`)}
            </button>
          ))}
        </fieldset>
      </div>

      {headShape === "original" && (
        <div className="agp-look__row">
          <label className="newag__label" htmlFor={`${id}-roundness`}>
            {t("boopface.roundness", { value: headRoundness })}
          </label>
          <input
            id={`${id}-roundness`}
            className="boop-ed__range"
            type="range"
            min={0}
            max={100}
            value={headRoundness}
            onChange={(e) => patchBoop({ headRoundness: Number(e.target.value) })}
          />
        </div>
      )}

      {headShape === "flower" && (
        <div className="agp-look__row">
          <span className="newag__label">{t("boopface.petals")}</span>
          <Segmented<string>
            size="sm"
            label={t("boopface.petals")}
            value={String(petals)}
            onValueChange={(v) => patchBoop({ petals: Number(v) })}
            options={["4", "5", "6", "7", "8"].map((n) => ({ value: n, label: n }))}
          />
        </div>
      )}

      {headShape === "polygon" && (
        <div className="agp-look__row">
          <span className="newag__label">{t("boopface.sides")}</span>
          <Segmented<string>
            size="sm"
            label={t("boopface.sides")}
            value={String(sides)}
            onValueChange={(v) => patchBoop({ sides: Number(v) })}
            options={["3", "4", "5", "6"].map((n) => ({ value: n, label: n }))}
          />
        </div>
      )}

      {/* Flat color */}
      <div className="agp-look__row">
        <span className="newag__label">{t("boopface.baseColor")}</span>
        <fieldset className="boop-ed__colors" aria-label={t("look.color")}>
          {AGENT_COLORS.map((c) => {
            const hex = resolveBoopColor(c);
            const active = !skin && look.color === c;
            return (
              <button
                key={c}
                type="button"
                className={active ? "boop-ed__swatch is-active" : "boop-ed__swatch"}
                style={{ backgroundColor: hex }}
                aria-label={t(`look.colors.${c}`)}
                aria-pressed={active}
                onClick={() => onChange({ ...look, color: c, boop: { ...boop, skin: null } })}
              />
            );
          })}
          <label className="boop-ed__color-custom" title={t("boopface.customColor")}>
            <input
              type="color"
              aria-label={t("boopface.customColor")}
              value={currentColorHex}
              onChange={(e) =>
                onChange({
                  ...look,
                  color: e.target.value.toLowerCase() as AgentColor,
                  boop: { ...boop, skin: null },
                })
              }
            />
            <span>{currentColorHex}</span>
          </label>
        </fieldset>
      </div>

      {/* Skins gallery (all 268 skins in 22 series) */}
      <div className="agp-look__row">
        <div className="boop-ed__row-head">
          <span className="newag__label">
            {t("boopface.skinLabel")} {skin ? `(#${skin})` : t("boopface.skinSolid")}
          </span>
          {skin && (
            <Button size="sm" variant="ghost" onClick={() => patchBoop({ skin: null })}>
              {t("boopface.useSolidColor")}
            </Button>
          )}
        </div>
        <div className="boop-ed__skin-bar">
          <Input
            aria-label={t("boopface.searchSkin")}
            placeholder={t("boopface.searchSkinPlaceholder")}
            value={skinQuery}
            onChange={(e) => setSkinQuery(e.target.value)}
          />
          {catalog && (
            <Select<string>
              aria-label={t("boopface.skinSeries")}
              value={seriesId}
              onValueChange={setSeriesId}
              options={[
                { value: "all", label: t("boopface.allSeries", { count: Object.keys(catalog.skins).length }) },
                ...catalog.series.map((s) => ({
                  value: s.id,
                  label: `${s.titleEn} (${s.skins.length})`,
                })),
              ]}
            />
          )}
        </div>
        <div className="boop-ed__skins" role="listbox" aria-label={t("boopface.skinsGallery")}>
          <button
            type="button"
            role="option"
            aria-selected={!skin}
            className={!skin ? "boop-ed__skin is-active" : "boop-ed__skin"}
            onClick={() => patchBoop({ skin: null })}
          >
            <span className="boop-ed__skin-dot" style={{ background: currentColorHex }} />
            <span className="boop-ed__skin-name">{t("boopface.solidColor")}</span>
          </button>
          {visibleSkins.map(({ code, info }) => {
            const bg =
              info.base.length >= 2
                ? `linear-gradient(135deg, ${info.base[0]}, ${info.base[info.base.length - 1]})`
                : (info.base[0] ?? currentColorHex);
            const active = skin === code;
            return (
              <button
                key={code}
                type="button"
                role="option"
                aria-selected={active}
                title={`#${code} · ${info.titleEn}`}
                className={active ? "boop-ed__skin is-active" : "boop-ed__skin"}
                onClick={() => patchBoop({ skin: code })}
              >
                <span className="boop-ed__skin-dot" style={{ background: bg }} />
                <span className="boop-ed__skin-name">
                  #{code} {info.titleEn}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Eyes */}
      <div className="agp-look__row">
        <span className="newag__label">{t("look.eyes")}</span>
        <fieldset className="boop-ed__inline" aria-label={t("look.eyes")}>
          <Segmented<BoopEyeStyle>
            size="sm"
            label={t("boopface.eyeStyle")}
            value={eyeStyle}
            onValueChange={(v) => patchBoop({ eyeStyle: v })}
            options={[
              { value: "round", label: t("boopface.eyeRound") },
              { value: "sharp", label: t("boopface.eyeSharp") },
            ]}
          />
          <Segmented<"default" | "transparent" | "custom">
            size="sm"
            label={t("boopface.eyeColor")}
            value={eyeMode}
            onValueChange={(v) => {
              if (v === "default") patchBoop({ eyeColor: null });
              else if (v === "transparent") patchBoop({ eyeColor: "transparent" });
              else patchBoop({ eyeColor: eyeColor && eyeColor !== "transparent" ? eyeColor : "#ffffff" });
            }}
            options={[
              { value: "default", label: t("boopface.eyeDefault") },
              { value: "transparent", label: t("boopface.eyeTransparent") },
              { value: "custom", label: t("boopface.eyeCustom") },
            ]}
          />
          {eyeMode === "custom" && (
            <input
              type="color"
              aria-label={t("boopface.eyeCustomLabel")}
              className="boop-ed__eye-picker"
              value={eyeColor && eyeColor !== "transparent" ? eyeColor : "#ffffff"}
              onChange={(e) => patchBoop({ eyeColor: e.target.value.toLowerCase() as `#${string}` })}
            />
          )}
        </fieldset>
      </div>

      {/* Voice look */}
      <div className="agp-look__row">
        <span className="newag__label">{t("boopface.voiceLook")}</span>
        <div className="boop-ed__chips">
          <button
            type="button"
            aria-pressed={!voiceLook}
            className={!voiceLook ? "boop-ed__chip is-active" : "boop-ed__chip"}
            onClick={() => patchBoop({ voiceLook: null })}
          >
            {t("boopface.none")}
          </button>
          {BOOP_VOICE_LOOKS.map((vl: BoopVoiceLook) => (
            <button
              key={vl}
              type="button"
              aria-pressed={voiceLook === vl}
              className={voiceLook === vl ? "boop-ed__chip is-active" : "boop-ed__chip"}
              onClick={() => patchBoop({ voiceLook: vl })}
            >
              {t(`boopface.voiceLooks.${vl}`)}
            </button>
          ))}
        </div>
      </div>

      {/* Interactions */}
      <div className="agp-look__row">
        <span className="newag__label">{t("boopface.interactions")}</span>
        <div className="boop-ed__toggles">
          <label className="boop-ed__toggle" htmlFor={`${id}-pointer`}>
            <span>{t("boopface.pointerFollow")}</span>
            <Switch
              id={`${id}-pointer`}
              checked={pointerFollow}
              onCheckedChange={(v) => patchBoop({ pointerFollow: v })}
            />
          </label>
          <label className="boop-ed__toggle" htmlFor={`${id}-gaze`}>
            <span>{t("boopface.idleGaze")}</span>
            <Switch id={`${id}-gaze`} checked={idleGaze} onCheckedChange={(v) => patchBoop({ idleGaze: v })} />
          </label>
          <label className="boop-ed__toggle" htmlFor={`${id}-pet`}>
            <span>{t("boopface.petting")}</span>
            <Switch id={`${id}-pet`} checked={petting} onCheckedChange={(v) => patchBoop({ petting: v })} />
          </label>
          <label className="boop-ed__toggle" htmlFor={`${id}-squeeze`}>
            <span>{t("boopface.pressSqueeze")}</span>
            <Switch
              id={`${id}-squeeze`}
              checked={pressSqueeze}
              onCheckedChange={(v) => patchBoop({ pressSqueeze: v })}
            />
          </label>
          <label className="boop-ed__toggle" htmlFor={`${id}-antenna`}>
            <span>{hasAntenna ? t("boopface.antenna") : t("boopface.antennaUnavailable")}</span>
            <Switch
              id={`${id}-antenna`}
              checked={antenna}
              disabled={!hasAntenna}
              onCheckedChange={(v) => patchBoop({ antenna: v })}
            />
          </label>
          <label className="boop-ed__toggle" htmlFor={`${id}-antenna-drag`}>
            <span>{t("boopface.antennaDrag")}</span>
            <Switch
              id={`${id}-antenna-drag`}
              checked={antennaDrag}
              disabled={!hasAntenna || !antenna}
              onCheckedChange={(v) => patchBoop({ antennaDrag: v })}
            />
          </label>
        </div>
      </div>

      {/* Motion & sleep policies */}
      <div className="boop-ed__policies">
        <div className="agp-look__row">
          <span className="newag__label">{t("boopface.motion")}</span>
          <Segmented<BoopMotion>
            size="sm"
            label={t("boopface.motion")}
            value={motion}
            onValueChange={(v) => patchBoop({ motion: v })}
            options={[
              { value: "auto", label: t("boopface.motionAuto") },
              { value: "reduce", label: t("boopface.motionReduce") },
              { value: "full", label: t("boopface.motionFull") },
            ]}
          />
        </div>
        <div className="agp-look__row">
          <span className="newag__label">{t("boopface.autoSleep")}</span>
          <Select<string>
            aria-label={t("boopface.autoSleep")}
            value={String(autoSleep)}
            onValueChange={(v) => patchBoop({ autoSleep: Number(v) })}
            options={autoSleepOptions}
          />
        </div>
        <div className="agp-look__row">
          <span className="newag__label">{t("boopface.wakeOn")}</span>
          <Segmented<BoopWakeOn>
            size="sm"
            label={t("boopface.wakeOn")}
            value={wakeOn}
            onValueChange={(v) => patchBoop({ wakeOn: v })}
            options={[
              { value: "activity", label: t("boopface.wakeActivity") },
              { value: "interaction", label: t("boopface.wakeInteraction") },
              { value: "manual", label: t("boopface.wakeManual") },
            ]}
          />
        </div>
      </div>
    </div>
  );
}
