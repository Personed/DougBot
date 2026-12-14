# doug-0150: YouTube links as cards, and "Atualizar modelos"

Status: accepted, 2026-12-07. This instance's own.

## Context

A YouTube link in a conversation shows as its address: nobody knows what it is until they open it in another tab.
Chat apps people use every day draw it as a card with the video's picture and title, and play it in place. A picture
loaded straight from Google would tell YouTube who is reading which conversation, and a player loaded with the page
would do the same before anyone pressed play.

Separately, the model lists the pickers show come from three places: the catalog in code, the coding plans' public
lists (read every hour, `refreshPlanModels`) and OpenRouter's (read when an hour old, ADR 0087). A model a maker
published a minute ago shows only at the next read, and nobody can ask for it sooner.

## Decision

**1. Which links.** A message's words are read in the apps, never stored again: `youtubeLinksIn`
(`packages/client/src/lib/youtube.ts`) takes `youtube.com/watch?v=`, `/shorts/`, `/live/`, `/embed/`, `youtu.be/`,
on `www`, `m` and `music`, with `t=`/`start=` as where it starts. A video is an 11-character id (`YOUTUBE_ID`, the same
check on the server). Code (backticks, fenced blocks) is left as text. At most three cards per message
(`YOUTUBE_CARDS_MAX`), each video once.

**2. Through our server.** `GET /api/app/organizations/{orgId}/youtube/{videoId}` answers the title and channel
from YouTube's oEmbed, and `…/{videoId}/picture` the 480×360 picture from `i.ytimg.com`, both in
`packages/engine/src/youtube.ts` (`youtubeVideo`, `youtubePicture`): through the public-address guard, kept in
memory six hours (a miss ten minutes), YouTube's words made plain and cut (200 and 100 characters). Members only
(`read`), from the same allowance per person as the answers' card pictures (doug-0054). A video oEmbed doesn't show
(private, removed, not embeddable) answers 404 and the app shows no card: the link in the words stays as it was.

**3. Play after a click.** On the web the card's play button puts YouTube's privacy-enhanced player
(`youtube-nocookie.com/embed/…`, `youtubeEmbedUrl`) in the picture's place (`apps/web/src/chat/YouTubeCards.tsx`).
Nothing of YouTube's loads before that click. The app's `frame-src` names `https://www.youtube-nocookie.com` (beside
our blobs and the bot check, `apps/server/src/app.ts`): the frame holds nothing of ours, so ADR 0019's reason for the
narrow `frame-src` (a frame of ours carrying what it holds to another site) doesn't apply. The desktop app lets a frame
inside the page, never the window's own page, load that player's `/embed/` addresses (`framePlays` in
`apps/desktop/electron/main/main-window.ts`). The phone opens the video in YouTube's app or site at the same second
(`youtubeWatchUrl`, `apps/mobile/src/features/chat/YouTubeCards.tsx`): a WebView player in a scrolling list costs more
than it gives there.

**4. Where.** Under a message's words, after its sources, in the web's timeline (`ChannelPage.tsx`) and the phone's
(`MessageRow.tsx`). Only for a saved message, never for a reply still being written.

**5. "Atualizar modelos".** `POST /api/app/models/refresh` reads the coding plans' lists and, while a workspace on
this server uses it, OpenRouter's now (`refreshModelLists` in `packages/engine/src/credentials.ts`,
`refreshOpenRouterModels` in `@talos/providers`), then answers as `GET /models`. A list that doesn't answer keeps
what it said. Four a minute per person (`MODELS_REFRESH_PER_PERSON`): a button, never a loop against the makers. A
workspace endpoint's models (ADR 0146) are the ones its admin chose, and a computer's sign-ins list their own, so
neither is read here. The web's model picker has the button in its foot, the phone's AI sheet a line under "Mais
opções" (`useRefreshModels`, which also reads the agents' AI again).

**6. Antigravity reads pages.** An Antigravity turn already has our `web_fetch` and `web_search` through the MCP
bridge; its note now names them (`AGY_SANDBOX_NOTE`), so a page isn't tried with `curl` in a sandbox with no network.

## Consequences

- A link card costs one oEmbed read and one picture per video every six hours per server process, not per person.
- YouTube learns of a person only when they press play on the web, or open the video on the phone.
- A server older than this answers 404 to both routes: the apps show no card and the button does nothing more than
  reading the lists again (`refreshModels` is optional in the client).
