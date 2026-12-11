# CarPlay entitlement request (ready to paste)

For the owner of the Apple Developer account. Nothing here has been sent to Apple.

- **Where:** [developer.apple.com/carplay](https://developer.apple.com/carplay) › "Request CarPlay app entitlement",
  which opens `https://developer.apple.com/contact/carplay/`. It asks to sign in, so its exact fields were not visible
  when this was written (2026-12-03): the answers below cover what the CarPlay Developer Guide (October 2026,
  "Entitlements") says it asks for, and the rest is there in case a field asks.
- **Who:** the Account Holder of the team that owns `app.talos`. The form includes agreeing to the CarPlay Entitlement
  Addendum: read it before accepting.
- **After approval:** Certificates, IDs & Profiles › Identifiers › `app.talos` › enable the CarPlay voice-based
  conversational capability › save › make a new provisioning profile. Then build with `TALOS_CARPLAY=1`. Publishing
  that build shows the icon in everyone's car: Apple has no way to show it to some people only.

## Fields

| Field | Answer |
| --- | --- |
| App name | TALOS |
| Bundle ID | app.talos |
| Apple ID of the app (App Store Connect) | 6834280635 |
| Team / company | `{{legal name of the account}}`, Team ID `{{team id}}` |
| Contact | `{{name, email, phone}}` |
| Website | https://talos.app |
| CarPlay app category | **Voice-based conversational** |
| Entitlement | `com.apple.developer.carplay-voice-based-conversation` |
| Minimum iOS | 26.4 for CarPlay (the app itself supports earlier versions) |
| Availability | `{{App Store countries}}`; 14 languages |
| App Store link | `{{link once published, or "TestFlight, not yet published"}}` |

## App description

> TALOS is a conversational AI assistant that does real work. People talk to their assistant by voice, it understands
> the request, carries it out with the tools and accounts the person has connected (messages, calendar, tasks, documents,
> the web) and answers by voice. On iPhone the same assistant is available by voice and by text.

## How the app will be used in CarPlay

> In CarPlay, TALOS is a voice assistant and nothing else. Opening it from the CarPlay Home Screen starts a spoken
> conversation with the person's assistant. They can ask a question ("what's my first meeting tomorrow?") or ask for
> something to be done ("tell the team I'm running ten minutes late", "add this to my tasks") and hear the answer.
>
> The CarPlay interface is one voice control template with five states (calling, listening, working, speaking,
> microphone off), two action buttons (mute and end), and a list of at most 12 assistants to choose who to talk to. The
> hierarchy is two templates deep. No message, transcript, text answer or image is ever shown. Chat, files, boards and
> settings are not available in CarPlay.

## How it follows the guidelines

> - Voice is the primary modality on launch: the voice control template is the root and the conversation starts as the
>   app comes to the front of the CarPlay screen.
> - It responds to questions and performs actions, through the assistant's own connected services. It does not control
>   the vehicle or the iPhone and has no wake word.
> - The audio session is active only during a conversation. It is released when the person ends it, leaves the app,
>   disconnects, after 60 seconds of silence (3 minutes while the assistant is working), and on long interruptions.
>   Nothing is activated when CarPlay connects. Recording happens only while the voice control template is shown.
> - No text or imagery is shown in response to a request. The screen has the assistant's name and its state.
> - All CarPlay flows work without the iPhone, also when it is locked. Conditions such as being signed out or having no
>   microphone access are stated without asking the driver to use the iPhone. No permission prompt is shown while in
>   CarPlay.
> - Actions that need the person's confirmation (for example a payment or sending something sensitive) are never
>   confirmed in the car. The assistant says they are waiting in the app and they can be decided later.
> - Phone calls and Siri take the audio: the assistant goes silent and resumes, or ends.

## Why CarPlay

> People drive between meetings, clients and home, and today they pick up the phone to ask an assistant something or to
> send a short instruction. A voice conversation on the car's speakers and microphone lets them do it with their eyes on
> the road and their hands on the wheel, with short spoken answers and no screen to read.

## Privacy

> Audio is streamed to the voice provider only during the conversation. What was asked becomes a message in the person's
> own private conversation with the assistant in TALOS. No advertising, no tracking. Privacy policy:
> https://talos.app/privacy

## Test account for review

`{{email and password of a review account, with a workspace on live voice and credits}}`

## Screenshots to attach

Taken from the CarPlay window, 800 × 480 or larger, in English, light and dark:

1. The CarPlay Home Screen with the TALOS icon.
2. The conversation: "listening".
3. "Working on it".
4. "Speaking".
5. "Microphone off" (muted).
6. The list of assistants.
7. A notice: signed out.
8. After the conversation: "Ready to talk".

A 30 to 60 second video of one request, spoken and answered, helps the review: opening from the Home Screen, asking,
hearing the answer, ending, and the radio coming back.
