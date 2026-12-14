import type { AnswerCard } from "@talos/ui/answer/cards";
import { siteOf } from "@talos/ui/answer/cards";
import { nextAnswerIds } from "./answer-cards";
import { cutText } from "./format";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";
import { ANSWER_HINT, WEB_USAGE_PROVIDER } from "./web-tools";
import type { WebWallet } from "./web-wallet";

/**
 * Places for a reply (docs/adr/doug-0054-rich-answers.md): `place_search` finds shops, restaurants, parkings, hotels…
 * near somewhere, each a numbered card (`p1`) with its address, rating, price, position and photo, for `::card[p1]`
 * and `::map[p1,p2]`. Google Places (`GOOGLE_PLACES_API_KEY`) when the server has its key: ratings, reviews, photos,
 * open now. Otherwise OpenStreetMap's Nominatim, which needs no key and gives names, addresses, positions and sites
 * (a place's picture is then its site's own, read by `answer-images`). With no key of its own, Google Places paid by
 * the workspace's Doug Wallet through TALOS's relay comes before Nominatim (docs/adr/doug-0135-doug-wallet.md §8.7).
 */
export const PLACE_SEARCH_TOOL = "place_search";

export interface PlaceToolDeps {
  googlePlacesKey?: string | null;
  /** Doug Wallet through TALOS's relay (docs/adr/doug-0135-doug-wallet.md §8.7), with no Google key of one's own. */
  wallet?: WebWallet | null;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  usage?: {
    recordExternalUsage(input: {
      orgId: string;
      agentId: string;
      runId?: string;
      kind: "agent";
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      costNanoUsd: number;
      billedTo?: "platform" | "wallet";
    }): Promise<unknown>;
  } | null;
}

/** A place before it is numbered. */
export type FoundPlace = Omit<AnswerCard, "id" | "kind">;

const TIMEOUT_MS = 10_000;
const USER_AGENT = "TALOS/1.0 (+https://talos.app)";
/** Google's Text Search (Pro fields) per call, in billionths of a dollar: what the usage row says it cost. */
export const GOOGLE_TEXT_SEARCH_NANO_USD = 35_000_000;

/** The fields asked of Google's Text Search, here and at Doug Wallet's relay. */
export const GOOGLE_FIELDS = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.rating",
  "places.userRatingCount",
  "places.priceLevel",
  "places.googleMapsUri",
  "places.websiteUri",
  "places.photos",
  "places.editorialSummary",
  "places.currentOpeningHours.openNow",
  "places.nationalPhoneNumber",
].join(",");

const PRICE_LEVELS: Record<string, string> = {
  PRICE_LEVEL_FREE: "free",
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const https = (v: unknown) => (/^https:\/\//i.test(str(v)) ? str(v) : null);

/** Google Places (New) Text Search's places. The photo stays a name (`gplaces:…`): its address needs the key. */
export function parseGooglePlaces(data: Record<string, unknown>): FoundPlace[] {
  const list = Array.isArray(data.places) ? (data.places as unknown[]) : [];
  return list.map((raw) => {
    const p = obj(raw);
    const where = obj(p.location);
    const photo = obj(Array.isArray(p.photos) ? p.photos[0] : undefined);
    const photoName = str(photo.name);
    const website = https(p.websiteUri);
    const open = obj(p.currentOpeningHours).openNow;
    return {
      title: str(obj(p.displayName).text) || "—",
      url: https(p.googleMapsUri) ?? website,
      site: siteOf(website),
      text: str(obj(p.editorialSummary).text) || null,
      image: /^places\/[\w-]+\/photos\/[\w-]+$/.test(photoName) ? `gplaces:${photoName}` : null,
      address: str(p.formattedAddress) || null,
      rating: num(p.rating),
      reviews: num(p.userRatingCount),
      price: PRICE_LEVELS[str(p.priceLevel)] ?? null,
      lat: num(where.latitude),
      lng: num(where.longitude),
      phone: str(p.nationalPhoneNumber) || null,
      website,
      open: typeof open === "boolean" ? open : null,
    };
  });
}

/** Nominatim's results (`format=jsonv2`, `extratags`, `namedetails`): no rating nor photo. */
export function parseNominatim(data: unknown): FoundPlace[] {
  const list = Array.isArray(data) ? data : [];
  return list.map((raw) => {
    const p = obj(raw);
    const tags = obj(p.extratags);
    const name = str(obj(p.namedetails).name) || str(p.name) || str(p.display_name).split(",")[0] || "—";
    const lat = Number(p.lat);
    const lng = Number(p.lon);
    const website = https(tags.website) ?? https(tags["contact:website"]);
    const osm = str(p.osm_type) && str(String(p.osm_id ?? ""));
    return {
      title: name,
      url: osm ? `https://www.openstreetmap.org/${str(p.osm_type)}/${String(p.osm_id)}` : website,
      site: siteOf(website),
      text: null,
      image: null,
      address: str(p.display_name) || null,
      rating: null,
      reviews: null,
      price: null,
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      phone: str(tags.phone) || str(tags["contact:phone"]) || null,
      website,
      open: null,
    };
  });
}

/** One place as the model reads it. */
function placeLine(id: string, p: FoundPlace): string {
  const facts = [
    p.rating != null ? `rating ${p.rating}${p.reviews != null ? ` (${p.reviews} reviews)` : ""}` : null,
    p.price ? `price ${p.price}` : null,
    p.open === true ? "open now" : p.open === false ? "closed now" : null,
    p.image ? "has a photo" : null,
  ].filter(Boolean);
  return [
    `[${id}] ${p.title}`,
    p.address ? `   ${p.address}` : null,
    facts.length ? `   ${facts.join(" · ")}` : null,
    p.text ? `   ${cutText(p.text, 200)}` : null,
    p.website ? `   site: ${p.website}` : null,
    p.phone ? `   phone: ${p.phone}` : null,
    p.url && p.url !== p.website ? `   map: ${p.url}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function createPlaceToolSource(deps: PlaceToolDeps = {}): ToolSource {
  const http = deps.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const wait = (signal?: AbortSignal) =>
    signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);

  const google = async (query: string, limit: number, language: string, ctx: ToolContext) => {
    const res = await http("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": deps.googlePlacesKey as string,
        "x-goog-fieldmask": GOOGLE_FIELDS,
      },
      body: JSON.stringify({ textQuery: query, pageSize: limit, languageCode: language }),
      signal: wait(ctx.signal),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    return parseGooglePlaces((await res.json()) as Record<string, unknown>);
  };

  const nominatim = async (query: string, limit: number, language: string, ctx: ToolContext) => {
    const params = new URLSearchParams({
      q: query,
      format: "jsonv2",
      limit: String(limit),
      extratags: "1",
      namedetails: "1",
      "accept-language": language,
    });
    const res = await http(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      signal: wait(ctx.signal),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    return parseNominatim(await res.json());
  };

  /**
   * Google Places through Doug Wallet's relay, which answers Google's own JSON (docs/adr/doug-0135-doug-wallet.md §8.7).
   * A refusal or an outage fails like Google's own key would, and Nominatim goes next.
   */
  const viaWallet = async (query: string, limit: number, language: string, ctx: ToolContext) => {
    const wallet = deps.wallet;
    if (!wallet || !(await wallet.usable(ctx.orgId, "places"))) throw new Error("Doug Wallet doesn't pay for it here");
    const res = await wallet.call(ctx.orgId, "places", "places/search", {
      body: { query, limit, language },
      timeoutMs: TIMEOUT_MS + 5000,
    });
    if (!res) throw new Error("Doug Wallet couldn't pay for it now");
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`answered ${res.status}`);
    }
    return parseGooglePlaces((await res.json()) as Record<string, unknown>);
  };

  const record = (ctx: ToolContext, model: string, costNanoUsd: number, billedTo?: "wallet") =>
    deps.usage
      ?.recordExternalUsage({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        kind: "agent",
        provider: WEB_USAGE_PROVIDER,
        model,
        inputTokens: 0,
        outputTokens: 0,
        costNanoUsd,
        ...(billedTo ? { billedTo } : {}),
      })
      .catch(() => {});

  const tool: ToolDefinition = {
    name: PLACE_SEARCH_TOOL,
    scope: "",
    external: true,
    description:
      'Find places (shops, restaurants, bakeries, parkings, hotels, offices…) in a city or near an address: name, address, rating, price, position, photo, site. Put the area in the query ("padaria Vila Mariana São Paulo"). Show them in your reply with ::card[p1] lines and ::map[p1,p2].',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 300, description: "What and where, in the person's words." },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "How many places (default 6)." },
        language: { type: "string", description: "The reply's language, as a code (default pt-BR)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const query = String(input.query ?? "").trim();
      const limit = typeof input.limit === "number" ? Math.min(10, Math.max(1, Math.round(input.limit))) : 6;
      const language = /^[a-z]{2}(-[A-Z]{2})?$/.test(String(input.language ?? "")) ? String(input.language) : "pt-BR";
      const failed: string[] = [];
      const sources: { id: string; cost: number; find: typeof google; wallet?: true }[] = [
        ...(deps.googlePlacesKey
          ? [{ id: "google-places", cost: GOOGLE_TEXT_SEARCH_NANO_USD, find: google }]
          : deps.wallet
            ? [{ id: "google-places", cost: GOOGLE_TEXT_SEARCH_NANO_USD, find: viaWallet, wallet: true as const }]
            : []),
        { id: "nominatim", cost: 0, find: nominatim },
      ];
      for (const source of sources) {
        let found: FoundPlace[];
        try {
          found = (await source.find(query, limit, language, ctx)).slice(0, limit);
        } catch (error) {
          failed.push(`${source.id}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        await record(ctx, source.id, source.cost, source.wallet ? "wallet" : undefined);
        if (found.length === 0) {
          failed.push(`${source.id}: no places`);
          continue;
        }
        const ids = await nextAnswerIds(ctx.db, ctx, "p", found.length);
        const cards: AnswerCard[] = found.map((p, i) => ({ ...p, id: ids[i] as string, kind: "place" }));
        return {
          content: `${cards.map((c) => placeLine(c.id, c)).join("\n")}\n${ANSWER_HINT}`,
          data: { provider: source.id, ...(source.wallet ? { paidBy: "wallet" } : {}), results: cards.length, cards },
        };
      }
      return {
        content: `No places found for "${query}" (${failed.join("; ")}). Name the city or the neighborhood, use fewer words, or search the web.`,
        data: { provider: null, failed },
      };
    },
  };

  return { name: "places", tools: async () => [tool] };
}
