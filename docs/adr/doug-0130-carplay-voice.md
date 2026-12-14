# doug-0130: The app in the car (CarPlay)

Status: accepted, off until Apple grants the entitlement. This instance's own. 2026-12-03. Builds on doug-0006 (live
voice), doug-0036 (house voice) and doug-0126 (talk from the phone's buttons).

## Context

iOS 26.4 opened CarPlay to voice assistants: the category "voice-based conversational"
(`com.apple.developer.carplay-voice-based-conversation`). Talking to an agent while driving is what the phone's voice
call already does; the car needs its own screen, under Apple's rules. Read for this: CarPlay Developer Guide, October
2026 (developer.apple.com/download/files/CarPlay-Developer-Guide.pdf), and the documentation of
`CPVoiceControlTemplate`, `CPVoiceControlState` and `CPBarButtonProviding`.

## Apple's rules, and where each one is kept

| Rule | Where in the guide | How |
| --- | --- | --- |
| Voice is what it opens on | voice-based conversational, 1 | coming to the car's screen starts the conversation (`CarController.begin`) |
| The audio session is held only while voice is in use | voice-based conversational, 2; Audio handling | nothing on connecting; ended on leaving the screen, on silence (60 s, 3 min while the agent works), on End |
| No text or images in response to queries | voice-based conversational, 3 | the screen has the agent's name, one of five states and notices; captions never leave the call |
| Recording only together with the voice control template | Audio handling, Recording | `showVoice` is up before the microphone; the list of agents ends the conversation before it opens |
| Never tell people to pick up or manipulate the iPhone, a condition may be told | all apps, 2 | notices state the condition ("TALOS is signed out"); a test reads them |
| All flows work without the iPhone | all apps, 3 | no permission is asked for in the car: without the microphone it says so |
| Message content is never on the screen | all apps, 6 | same as above |
| Depth of three templates | Templates | voice (root) and the list: two |
| Five states, two action buttons, rate limit on changes | `CPVoiceControlTemplate`, Templates | five states; mute and end; at most one change each 900 ms, the last one wins |
| Action and navigation bar buttons | Templates, iOS 26.4 | behind `#available(iOS 26.4, *)` |
| iPhone locked: keychain classes | Audio handling, Accessing data while iPhone is locked | section 3 |
| Launched only on the car's screen | Startup | section 2 |

Nothing in the guide is about a wake word; the app has none, and Siri stays the car's. The app controls neither the car
nor the phone, and the voice is told to say so. "Multiple CarPlay entitlements may not be combined": this is the only one.

## Decision

### 1. The switch

`TALOS_CARPLAY=1` when the config is read adds `plugins/with-carplay.js`; without it nothing of CarPlay is in the
build: no entitlement, no scene, no Swift, no strings. The Swift goes in the app's own target, copied by the plugin: an
Expo module in `modules/` or a pod would be in every build. JavaScript finds the native side by `NativeModules.DougCar`
(`features/carplay/boot.ts`), absent in any other build. It stays off in every workflow: with it on, a build for a
phone can't be signed until the entitlement exists, and once published the icon shows in everyone's car.

### 2. A scene beside the phone's

`DougCarSceneDelegate` (`CPTemplateApplicationSceneDelegate`) is declared in the scene manifest beside the phone's
scene, which is untouched: links, shares, notifications and quick actions stay its own. The car may open the app with no
window at all, so the delegate starts React Native's host with no surface (`initializeReactHost`), and the phone's scene
adds its surface to the same host when it opens. The entry is `index.ts`: the car's controller, then expo-router. The
controller has no React: nothing of ours is drawn when only the car is there. A second copy of the app's tree would be
two sockets and two calls.

### 3. The keychain, opened after the first unlock

Everything the app keeps (the session included) is in the keychain as "when unlocked", and a phone in a car is locked.
Read then, the app would take the person for signed out and write wrong values over good ones. In a build with the
switch, `DougCarKeychain` marks the app's items "after first unlock" while the phone is open and as the app leaves.
JavaScript starts from the car only when they are readable: the phone is open, or that was done and the phone was
unlocked since it restarted. Until then the screen says it is not available yet.

The cost: in those builds the session of a locked phone that was unlocked once since it restarted is protected as mail
and messaging apps' are, no longer sealed at each lock. Talking in the car with the phone locked needs it. doug-0126 §4
still holds for the phone's own buttons: the car is a place the owner paired while the phone was unlocked, and whoever
is in a car with the phone connected can speak as them. Approvals are what limits that (section 5).

### 4. The conversation

`PhoneAgentCall`, with route `car`: no speaker forced, no proximity sensor, the phone's screen left alone, so the sound
follows the system's route. The agent is Atalhos' choice when it is in the account open on the phone, else the right
hand; another one is picked from the list and kept until the car is unplugged. A phone call or Siri silences the
microphone; given back within 30 s, it goes on as it was; else it ends. A lost connection, a call on the phone, no
credits, no voice, nobody signed in and no microphone each have their notice. A call started in the phone app ends the
car's. The turn rules are doug-0006's, not changed here.

### 4b. What the screen shows

The Doug, the identity's own drawing, as each state's picture: eyes open and breathing while listening (a blink now and
then), looking aside while it works, smiling and pulsing while it speaks, eyes closed with the microphone off. Frames
drawn by `scripts/carplay-faces.ts` from `features/carplay/faces.ts` into `plugins/carplay/doug` (150 points at twice,
the cycle inside Apple's 0.3 to 5 seconds), copied into the app only with the switch. The title is the state alone; the
agent's name shows once, as it calls ("Chamando o Doug").

### 5. Work and approvals

What is asked is the person's message in the agent's conversation, worked on as any. While the agent works, its pending
approvals are looked for; a new one is told once by voice ("it waits in the app"). The car has no way to decide one:
no button, no API call, and the voice is told never to take a spoken yes. Decisions are on the card, in the app.

## Alternatives

- Category communication (VoIP): asks for CallKit and SiriKit call intents, and an agent is not a contact.
- CallKit for the car alone: it would put agents in Recents and answer car buttons, but Apple's screen then shows over
  ours and the template rule (voice control screen while voice is active) is not met.
- `react-native-carplay`: mounts a hidden app tree and covers categories we don't have.

## Limits

- Voice on the phone is GPT-Live: a workspace on the house voice with no GPT-Live key is told voice is not available.
- An agent of another account of the phone is not offered in the car.
- The answer to work that takes longer than the conversation stays in the chat.
- A TALOS that is first of all a chat for teams may be asked by Apple how the car's app is "primarily" a voice
  assistant (guide, all apps, 1). The request (docs/stores/carplay-request.en.md) answers that.
- CarPlay draws an X of its own at the voice screen's corner once it has bar buttons. What a press on it does was not
  seen in the simulator; check it on a real car before a release.
- Starting React's host goes through Objective-C (`DougCarLaunch.startReact`): in a release build
  `RCTDevMenuConfiguration.defaultConfiguration` is nil where its header says it never is, and Swift traps on it.
