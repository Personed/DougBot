import {
  type Agent,
  instanceQuery,
  MARKETPLACE_CATEGORIES,
  type MarketplaceCategory,
  type MarketplaceListingSummary,
  type Skill,
  useAgents,
  useMarketplaceBotPublishPreview,
  usePublishMarketplaceBot,
  usePublishMarketplaceSkill,
  useSendMarketplaceToFeed,
  useSkills,
} from "@talos/client";
import { seesDetails } from "@talos/client/lib/audience";
import { isRightHand } from "@talos/client/lib/right-hand";
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  GroupHeading,
  Icon,
  Input,
  SearchSelect,
  Segmented,
  Select,
  TabPanel,
  Tabs,
  Textarea,
} from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "@/api/context";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { Markdown } from "@/lib/markdown";
import { useToast } from "@/lib/toast";
import "@/pages/marketplace.css";
import { useMarketplaceError, useMarketplaceWords } from "./words";

type Kind = "bot" | "skill";

interface Draft {
  source: string;
  name: string;
  summary: string;
  description: string;
  category: MarketplaceCategory;
  tags: string;
  /** `everywhere`: public here and sent to TALOS's shared Marketplace, on every server (doug-0151). */
  visibility: "org" | "public" | "everywhere";
  /** The signature people read under it; blank: the server signs with the publisher's name. */
  authorName: string;
}

const BLANK: Draft = {
  source: "",
  name: "",
  summary: "",
  description: "",
  category: "productivity",
  tags: "",
  visibility: "org",
  authorName: "",
};

/** "vendas, e-mails" as the server takes it: at most ten, each once and up to 32 characters. */
export const tagsOf = (text: string) =>
  [...new Set(text.split(",").map((tag) => tag.trim().slice(0, 32).trim()))].filter(Boolean).slice(0, 10);

/**
 * Publishes one of the workspace's visible bots, team skills, or the viewer's own personal skills
 * (docs/adr/doug-0114-marketplace-bots-skills.md). What the server would refuse isn't offered: the Doug, the Doug team's
 * own material, other people's personal skills, and bots whose details the viewer cannot see.
 */
export function PublishMarketplaceDialog({
  onClose,
  initialKind,
  initialAgent,
  initialSkill,
  locked = false,
  onPublished,
}: {
  onClose: () => void;
  initialKind?: Kind;
  initialAgent?: Pick<Agent, "id" | "name" | "role">;
  initialSkill?: Pick<Skill, "id" | "name" | "description">;
  locked?: boolean;
  onPublished?: (listing: MarketplaceListingSummary) => void;
}) {
  const { org, me } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const navigate = useNavigate();
  const fixedSource = locked && Boolean(initialAgent || initialSkill);
  const agents = useAgents(org.id);
  const library = useSkills(org.id);
  const publishBot = usePublishMarketplaceBot(org.id);
  const publishSkill = usePublishMarketplaceSkill(org.id);
  const sendToFeed = useSendMarketplaceToFeed(org.id);
  const everywhere = useQuery(instanceQuery(useApi())).data?.marketplaceFeed === true;
  const signedAs = me.user.name.trim().slice(0, 80);
  const startKind: Kind = initialKind ?? (initialSkill ? "skill" : "bot");
  const blank: Draft = { ...BLANK, authorName: signedAs };
  const initialBotDraft: Draft = initialAgent
    ? {
        ...blank,
        source: initialAgent.id,
        name: initialAgent.name.slice(0, 120),
        summary: initialAgent.role.slice(0, 300),
      }
    : blank;
  const initialSkillDraft: Draft = initialSkill
    ? {
        ...BLANK,
        source: initialSkill.id,
        name: initialSkill.name.slice(0, 120),
        summary: initialSkill.description.slice(0, 300),
      }
    : blank;
  const [kind, setKind] = useState<Kind>(startKind);
  const [drafts, setDrafts] = useState<Record<Kind, Draft>>({ bot: initialBotDraft, skill: initialSkillDraft });
  const draft = drafts[kind];
  const bots = (agents.data ?? []).filter((a) => seesDetails(a) && !isRightHand(a) && !a.houseInstructions);
  const skills = (library.data ?? []).filter((s) => (!s.ownerUserId || s.ownerUserId === me.user.id) && !s.house);
  const preview = useMarketplaceBotPublishPreview(org.id, draft.source, kind === "bot" && Boolean(draft.source));
  const previewBlocked = kind === "bot" && (preview.isLoading || preview.isError || !preview.data);
  const publish = kind === "bot" ? publishBot : publishSkill;
  const pending = publishBot.isPending || publishSkill.isPending || sendToFeed.isPending;
  const ready = kind === "bot" ? agents.isSuccess : library.isSuccess;
  const none = !fixedSource && ready && (kind === "bot" ? bots.length === 0 : skills.length === 0);
  const baseline = kind === "bot" ? initialBotDraft : initialSkillDraft;
  const unsaved = fixedSource
    ? Boolean(
        draft.description.trim() ||
          draft.tags.trim() ||
          draft.visibility !== "org" ||
          draft.authorName !== baseline.authorName ||
          draft.category !== "productivity" ||
          draft.name !== baseline.name ||
          draft.summary !== baseline.summary,
      )
    : Boolean(drafts.bot.source || drafts.skill.source);
  const change = (patch: Partial<Draft>) => {
    publish.reset();
    setDrafts((now) => ({ ...now, [kind]: { ...now[kind], ...patch } }));
  };
  const pick = (source: string) => {
    const bot = kind === "bot" ? bots.find((a) => a.id === source) : undefined;
    const skill = kind === "skill" ? skills.find((s) => s.id === source) : undefined;
    change({
      source,
      name: (bot?.name ?? skill?.name ?? "").slice(0, 120),
      summary: (bot?.role ?? skill?.description ?? "").slice(0, 300),
    });
  };
  const close = () => {
    if (!pending) onClose();
  };
  const submit = () => {
    const words = {
      name: draft.name.trim(),
      summary: draft.summary.trim(),
      description: draft.description.trim(),
      category: draft.category,
      tags: tagsOf(draft.tags),
      visibility: draft.visibility === "everywhere" ? ("public" as const) : draft.visibility,
      ...(draft.authorName.trim() ? { authorName: draft.authorName.trim() } : {}),
    };
    const opened = () =>
      void navigate({
        to: "/org/$orgId/marketplace",
        params: { orgId: org.id },
        search: { tab: kind === "bot" ? "bots" : "skills" },
      });
    const done = {
      onSuccess: (listing: MarketplaceListingSummary) => {
        onPublished?.(listing);
        const open = { label: w.publishing.openMarketplace, run: opened };
        if (draft.visibility !== "everywhere") {
          toast.show(w.publishing.done(listing.name), "success", open);
          onClose();
          return;
        }
        // Published here first, so a feed that doesn't answer never loses the listing: its details send it again.
        sendToFeed.mutate(listing.id, {
          onSuccess: (sent) =>
            toast.show(
              sent.state === "approved" ? w.feed.live(listing.name) : w.feed.sent(listing.name),
              "success",
              open,
            ),
          onError: (e) => toast.show(w.feed.notSent(listing.name, say(e)), "error", open),
          onSettled: onClose,
        });
      },
    };
    if (kind === "bot") publishBot.mutate({ agentId: draft.source, ...words }, done);
    else publishSkill.mutate({ skillId: draft.source, ...words }, done);
  };
  const fields = none ? (
    <p className="mp-card__meta">{kind === "bot" ? w.publishing.noBots : w.publishing.noSkills}</p>
  ) : (
    <>
      {!fixedSource && (
        <Field label={kind === "bot" ? w.publishing.pickBot : w.publishing.pickSkill}>
          <SearchSelect
            value={draft.source || undefined}
            onValueChange={pick}
            options={
              kind === "bot"
                ? bots.map((a) => ({
                    value: a.id,
                    label: a.name,
                    leading: <AgentAvatar agentId={a.id} size="xs" name={a.name} />,
                  }))
                : skills.map((s) => ({ value: s.id, label: s.name }))
            }
            placeholder={kind === "bot" ? w.publishing.pickBotPlaceholder : w.publishing.pickSkillPlaceholder}
            labels={{
              search: kind === "bot" ? w.publishing.searchBots : w.publishing.searchSkills,
              searchPlaceholder: kind === "bot" ? w.publishing.searchBots : w.publishing.searchSkills,
              noResults: w.publishing.noResults,
              list: kind === "bot" ? w.publishing.pickBot : w.publishing.pickSkill,
            }}
          />
        </Field>
      )}
      <Field label={w.publishing.name}>
        <Input value={draft.name} maxLength={120} onChange={(e) => change({ name: e.target.value })} />
      </Field>
      <Field label={w.publishing.summary}>
        <Input value={draft.summary} maxLength={300} onChange={(e) => change({ summary: e.target.value })} />
      </Field>
      <Field label={w.publishing.description}>
        <Textarea
          rows={3}
          value={draft.description}
          maxLength={4000}
          onChange={(e) => change({ description: e.target.value })}
        />
      </Field>
      <Field label={w.publishing.category}>
        <Select<MarketplaceCategory>
          value={draft.category}
          onValueChange={(category) => change({ category })}
          options={MARKETPLACE_CATEGORIES.map((value) => ({ value, label: w.category[value] }))}
        />
      </Field>
      <Field label={w.publishing.tags} example={w.publishing.tagsExample}>
        <Input value={draft.tags} onChange={(e) => change({ tags: e.target.value })} />
      </Field>
      <Field label={w.publishing.visibility} group>
        <Segmented
          value={draft.visibility}
          onValueChange={(visibility) => change({ visibility })}
          label={w.publishing.visibility}
          options={[
            { value: "org", label: w.publishing.org },
            { value: "public", label: w.publishing.public },
            ...(everywhere ? [{ value: "everywhere" as const, label: w.publishing.everywhere }] : []),
          ]}
        />
      </Field>
      <Field label={w.publishing.author} example={w.publishing.authorExample}>
        <Input
          value={draft.authorName}
          maxLength={80}
          placeholder={signedAs}
          onChange={(e) => change({ authorName: e.target.value })}
        />
      </Field>
      {draft.visibility === "everywhere" && (
        <Alert tone="neutral" icon="globe">
          {w.publishing.everywhereNote(draft.authorName.trim() || signedAs)}
        </Alert>
      )}
      {/* Stays in sight: a bot's exact filtered knowledge and skills go out with it, to everyone when public. */}
      {kind === "bot" && draft.source && (
        <section className="mp-publish-preview" aria-label={w.publishing.previewTitle}>
          <GroupHeading title={w.publishing.previewTitle} level={3} />
          {preview.isLoading && <p className="mp-card__meta">{w.publishing.previewLoading}</p>}
          {preview.isError && <Alert>{say(preview.error)}</Alert>}
          {preview.data && (
            <>
              <div className="mp-publish-preview__part">
                <b className="mp-card__meta">{w.publishing.previewInstructions}</b>
                {preview.data.instructions.trim() ? (
                  <Markdown source={preview.data.instructions} />
                ) : (
                  <p className="mp-card__meta">{w.publishing.previewNoInstructions}</p>
                )}
              </div>
              <div className="mp-publish-preview__part">
                <b className="mp-card__meta">{w.publishing.previewKnowledge(preview.data.knowledge.length)}</b>
                {preview.data.knowledge.length === 0 ? (
                  <p className="mp-card__meta">{w.publishing.previewNoKnowledge}</p>
                ) : (
                  <ul className="mp-publish-preview__list">
                    {preview.data.knowledge.map((item, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: preview items are static while displayed
                      <li key={i} className="mp-publish-preview__item">
                        <Chip>{w.bot.kind[item.kind]}</Chip>
                        <span>{item.title ? `${item.title}: ${item.content}` : item.content}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="mp-publish-preview__part">
                <b className="mp-card__meta">{w.publishing.previewSkills(preview.data.skills.length)}</b>
                {preview.data.skills.length === 0 ? (
                  <p className="mp-card__meta">{w.publishing.previewNoSkills}</p>
                ) : (
                  <div className="mp-publish-preview__skills">
                    {preview.data.skills.map((skill) => (
                      <details key={skill.slug} className="mp-publish-preview__skill">
                        <summary className="mp-publish-preview__skill-head">
                          <Icon name="chevronRight" size={14} className="mp-publish-preview__chev" />
                          <Chip>{skill.name}</Chip>
                          {skill.description && <span className="mp-card__meta">{skill.description}</span>}
                        </summary>
                        <div className="mp-publish-preview__skill-body">
                          <Markdown source={skill.body} />
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
              {preview.data.skippedPrivateMemories + preview.data.skippedSecretItems + preview.data.skippedSkills >
                0 && (
                <p className="mp-card__meta">
                  {w.publishing.previewSkipped(
                    preview.data.skippedPrivateMemories,
                    preview.data.skippedSecretItems,
                    preview.data.skippedSkills,
                  )}
                </p>
              )}
            </>
          )}
        </section>
      )}
      <Alert tone="neutral" icon="info">
        {kind === "bot" ? w.publishing.botNote : w.publishing.skillNote}
      </Alert>
    </>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={w.publishing.title}
      closeLabel={w.close}
      width={520}
      unsaved={unsaved}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.source && draft.name.trim() && !pending && !previewBlocked) submit();
        }}
      >
        <DialogBody className="mp-publish">
          {fixedSource ? (
            fields
          ) : (
            <Tabs<Kind>
              value={kind}
              onValueChange={setKind}
              label={w.publishing.what}
              items={[
                { value: "bot", label: w.publishing.bot },
                { value: "skill", label: w.publishing.skill },
              ]}
            >
              <TabPanel value="bot">{kind === "bot" && fields}</TabPanel>
              <TabPanel value="skill">{kind === "skill" && fields}</TabPanel>
            </Tabs>
          )}
          {publish.isError && <Alert>{say(publish.error)}</Alert>}
        </DialogBody>
        <DialogFooter bar>
          <Button disabled={pending} onClick={close}>
            {w.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            disabled={!draft.source || !draft.name.trim() || previewBlocked}
          >
            {w.publish}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
