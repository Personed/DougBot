# doug-0011: images and videos generated from a credit wallet, through the Zim Mídia service

Status: accepted. This instance's own. 2026-11-15.

## Context

The team already generates images and videos for clients through the Zim Studio and its MCP server, with provider
accounts the Zim pays for (CRUN.AI, APIMODELS, BytePlus ModelArk, Meta Muse). People asked to do the same inside the
TALOS, and agents need it without anyone opening another app or adding an MCP server: a routine that writes a post
should be able to make its picture. Generation costs real money per call, so it needs a wallet that people top up, a
price shown before anything runs, and brakes on what an agent spends alone.

## Decision

1. **A separate service holds the keys, the prices and the wallet.** "Zim Mídia" (repository `zimcontent/zim-midia`)
   runs on the second-brain VPS with its own PostgreSQL, only on its internal network. It keeps the provider keys, the
   catalog with the Zim Studio's credit prices (1,000 credits = US$ 1, at least 10 per generation), one wallet per
   workspace and the Mercado Pago top-ups. This server never holds a provider key: it signs each call with
   `ZIM_MEDIA_SECRET` (HMAC over time, method, path and the body's hash) and never hands the service's address to a
   browser. Without `ZIM_MEDIA_URL` and `ZIM_MEDIA_SECRET` nothing of this exists: no page, no tools.
2. **Credits are reserved, then kept or given back.** The service takes the price from the wallet when it accepts a
   generation and returns it when the provider refuses, fails or never finishes. The same `idempotencyKey` returns
   the same generation without charging again: a tool call's key is `run:<run>:<tool call>`, a person's is the page's
   id for that click.
3. **The file lands in the Drive.** When a generation ends, `media.poll` (an outbox job, ADR 0005) brings the file
   through this server into the Drive with `createFileArtifact`, as the person or the agent who asked, once (the
   `media_generations` row's claim). An agent's image waits inside its tool call and comes attached to its reply; a
   video returns at once and is posted in the conversation the agent asked from when it's ready, or a message says
   why it failed and that the credits went back.
4. **Agents have an allowance and a threshold.** `generate_image` and `generate_video` are built-in tools with the
   catalog and prices in their description. Each agent has `media_monthly_credits` (default 5,000; 0 takes the tools
   away) and `media_ask_above` (default 500; null never asks). A call priced above the threshold is sensitive and
   becomes an approval request in the chat (ADR 0015), with the price on its card; an agent whose Approvals are
   "Nunca perguntar" asks nothing (ADR 0173). The run policy counts them as internal work (area `media`), so a
   routine may generate within the same brakes (ADR 0053).
5. **People generate on the Mídia page.** Members see the balance, the models and their prices, generate with
   reference pictures from their computer (sent to the service, kept there for a day) and see their own and the
   workspace's generations. Who has `manage_billing` tops the wallet up: the server asks the service for a Mercado
   Pago checkout and opens it; credit only arrives after the service reads the payment back from Mercado Pago's API,
   once per payment.
6. **Tables are this instance's own**, outside the numbered migrations (`EXTRA_COLUMNS`): `media_generations` and the
   two agent columns.

## Consequences

- The wallet and the provider keys live in one place another app (the Zim Studio, a future client) can also use.
- A server that runs this code without the service shows nothing new.
- The credit prices follow the Zim Studio's table, copied into the service. Changing a price is a change there.

## Addendum (2026-11-15): the Studio's whole catalog and its inputs

1. **The catalog says what each model takes.** Besides `maxRefs` and `firstFrame`, a model may carry `inputs` (how
   many reference images, videos and audios, whether it takes a first and a last frame, a quality with another image
   count, `framesOrRefs` for one that takes frames or references but never both, `firstFrameOnly` for one whose only
   picture is the opening frame), `modesByQuality` (the Studio's modes per quality) and `aspectsByQuality`. The server
   (`modelInputs`) and the page (`mediaInputs`) read them the same way: the modes narrow the inputs when the catalog
   lists them for a quality, the older fields still read for a model that has no `inputs`.
2. **References are pictures, videos or audios.** `POST …/media/refs` takes a picture up to 12 MB, a video (MP4, MOV,
   WebM) up to 50 MB or an audio (MP3, WAV, M4A, AAC, OGG) up to 15 MB, its kind read from its bytes, never its name;
   an MP4 is an audio only when its brand or the browser says so. The service answers with the kind and, for a video
   or an audio, its seconds. A generation carries `lastFrame`, `videoRefs` and `audioRefs` besides `refs` and
   `firstFrame`.
3. **A reference video is priced by the service.** The Studio's rule for one (Seedance 2.5 also charges the clip's
   seconds) lives in the service, so the page asks `POST …/media/quote` before it shows the price, and an agent's
   call with a reference video has no price until the service quotes it: with a threshold set it always asks a person
   first, and its monthly allowance is checked against the quote before the generation starts.
4. **Agents pick the model by what they hold.** `generate_video` takes `closing_image_id`, `reference_ids`,
   `video_reference_ids` and `audio_reference_ids` (Drive files or attachments), and its description lists per model,
   per quality where it changes, which of them it takes. A call with files the model refuses is answered before
   anything is sent or paid.
5. **The page shows only what fits.** The form offers the first and last frames (the last once a first is in),
   reference images, videos and audios as the chosen model and quality take them, a choice between frames and
   references for a `framesOrRefs` model, and drops what a new model or quality doesn't take.

## Addendum (2026-11-15): the input block follows the Zim Studio

1. **One mode decides the input.** The page offers the Studio's modes for the chosen model and quality: "Vídeo por
   prompt", "Primeiro quadro" (where the model takes a first frame), "Primeiro e último quadro" (where it takes a
   last one too, both required), "Multi referências", "Referência de vídeo" (MiniMax H3), "Editar vídeo" and
   "Estender vídeo", read from `modesByQuality` and `inputs` (`mediaModes`, `mediaModeSpec` in
   `packages/client/src/media/inputs.ts`). The mode replaces the old frames-or-references switch. Changing the model,
   the quality or the mode keeps the nearest mode and moves the files by kind (frames to references and back, a
   reference video to the clip of an edit), dropping only what finds no room.
2. **Each mode has the Studio's layout.** Two frames side by side in the video's shape with ⇄ on the seam, the
   picture whole over itself blurred and a quiet note when their shapes differ; references as a large field, then a
   grid of thumbnails with a "+" (Imagem, Vídeo, Áudio as the model takes them, "x de N", reordered by dragging);
   one large clip for the video modes, with optional references beside an edit where the model takes more than the
   clip. Every slot takes a dropped file for itself, the whole form takes a drop or a pasted file and puts it where
   its kind goes (a picture dropped on the prompt alone opens "Primeiro quadro"), a tap opens the file picker.
   Generate stays off with the Studio's short reason while something required is missing.
3. **The mode goes to the service.** A request may name `mode` (`text_to_video`, `multi_reference`,
   `first_n_last_frames`, `video_reference`, `edit`, `extend`); without it the service works it out from the files.
   The page sends the chosen one for a model that lists modes (both frame modes are `first_n_last_frames`).
   `generate_video` takes an optional `mode` for an edit or an extension of the one clip in `video_reference_ids`,
   refused where the quality doesn't list it.
4. **The library.** "Biblioteca" in every slot and in the "+" lists the workspace's finished generations of the kinds
   the slot takes. Picking one asks `POST …/media/refs/drive` with its Drive file id: the server reads the file as
   the person (the Drive's own access check), reads its kind from its bytes and sends it to the service as an upload
   would, so nothing goes down to the browser and up again.

## Addendum (2026-12-08): the generated file's frame

1. **A generated file shows in its frame.** In a reply, a picture or a video an agent generated sits in one card,
   `GenCard` (`apps/web/src/components/artifacts/GenCard.tsx`, `apps/mobile/src/features/files/GenCard.tsx`): the
   file, and under it the model's mark and name, the facts (kind or count, shape, seconds for a video, quality where
   it fits), the credits and "Usar na Mídia", which opens Mídia with the file as a reference.
2. **One card per message.** The generations a message started (`meta.generations`) share one card as a gallery:
   arrows, "1 / N" and dots on the web, paging on the phone. The credits are the request's total, the sum of every
   generation in it.
3. **The wait is the Doug in pixels.** While a file is made the card shows a small pixel Doug filling with lime and
   "GERANDO SUA IMAGEM…" or "GERANDO SEU VÍDEO…" in a 5×7 pixel font, with a thin bar that slows as it nears the
   expected time. This is the one place the identity draws the Doug in pixels (`PIXEL_ART` stays false everywhere
   else). A language the font can't write (Japanese, Russian and the like) gets the kit's own text instead. The
   drawing is pure and shared, `packages/ui/src/gen-reveal.ts`.
4. **The file arrives in dithered passes.** When the wait ends, the picture comes in as four ordered-dither passes
   (one bit, greys, few tones, many) swept from the top, then the photo itself; a picture already made when the page
   opens shows at once. With reduced motion it fades in.
5. **The phone keeps light motion** (docs/adr/doug-0147): the same frame, Doug and passes, drawn as still Skia
   pictures moved by transforms on the UI thread (`useLoop`), with no frame clock or shader.

## Addendum (2026-12-10): the wait shows as the run starts

The picture's wait used to show only once the agent called its image tool. On production's runs that was 5 to 14
seconds after the person's message (a CLI session starting, the model thinking, reading a reference, writing a
prompt of some 900 characters before the call goes out), and minutes when the picture came after other work.

1. **The message says it.** `asksForImage` (`packages/engine/src/quick-ack.ts`) reads, in code and in no time, whether
   a message asks for a picture to be made or changed: a make or change verb with a picture among the next two words
   that say something ("gera uma imagem", "cria um logo", "troca o fundo dessa foto"), or a verb that is a picture
   itself ("desenha"). A question, a request to read, fetch or send one never counts. No model is asked.
2. **The run's first event carries it.** `agent.thinking` gets `image: true` (posted by `postPersonMessage` and
   `publishRouted`), and the apps hold it as `LiveRun.imageAsked`: the card shows the moment the run starts.
3. **It holds until the agent writes.** `makingImage` (`packages/client/src/lib/work.ts`) shows the wait while the
   request stands and the agent has written no words of its own (a question back, its reply), and always while an
   image tool runs, its words beside it or not. Every image tool counts: ours, Codex's, a connected app's (Zim
   Studio's `gerar_imagem`/`editar_imagem`, another's `…_generate_image`), and the wait stays while it checks on a
   picture it asked for.
4. **The card is loaded ahead** on the web, at the first quiet moment after the page opens, so it never waits on its
   own code.
5. **Its size.** The card keeps its own width in a message (never stretched over the row as a live block is), is never
   taller than half the window, and its Doug and words shrink with it (`genSceneScale`, 70% at the least).
