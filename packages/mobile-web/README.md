# Mobile Web – Capacitor Build

This package contains the Capacitor scaffolding to build the AI Assistant web client (`packages/web-client/public`) as a native mobile application for Android and iOS.

## Table of Contents

- [Layout](#layout)
- [Source files](#source-files)
- [Prerequisites](#prerequisites)
- [Initial Setup](#initial-setup)
- [Syncing Web Assets](#syncing-web-assets)
- [Build and Run](#build-and-run)
- [Android Patches](#android-patches)
- [Build Flavors](#build-flavors)
- [Notes](#notes)
- [Security Considerations](#security-considerations)

## Layout

- `mobile-web/` – Capacitor project root
- `mobile-web/android/` – Committed Android project source
- `mobile-web/ios/` – Generated iOS native project (not committed)
- `mobile-web/resources/` – Mobile icon sources for Capacitor asset generation

## Source files

- `packages/mobile-web/capacitor.config.json`
- `packages/mobile-web/scripts/patch-android-security.mjs`
- `packages/mobile-web/scripts/patch-android-fontscale.mjs`
- `packages/mobile-web/scripts/patch-android-share.mjs`
- `packages/mobile-web/scripts/patch-android-firebase.mjs`

## Prerequisites

### Android

- Node.js 18+ and npm
- Android Studio + Android SDK (SDK Platform + Build-Tools)
- Java JDK 17
- `ANDROID_HOME` configured and `platform-tools` on PATH (for `adb`)

### iOS

- macOS with Xcode installed
- CocoaPods (`sudo gem install cocoapods`)

## Initial Setup

First, build the web client:

```bash
cd packages/web-client
npm run build
```

Then set up the mobile project:

```bash
cd packages/mobile-web
npm install
```

### Android

The repository keeps `android/` as source. Restore it from git if it is missing or incomplete;
do not regenerate it during normal build or deploy flows.

### iOS

```bash
npm run ios:add       # generates ios/ (one-time)
```

## Syncing Web Assets

After changes to `packages/web-client/public`, sync them to the native project:

```bash
npm run android:sync
# or
npm run ios:sync
```

The web-client build generates its selectable WOFF2 fonts under
`packages/web-client/public/fonts`. Capacitor sync copies that complete directory into the native
application, so Android font choices do not depend on fonts installed on the device.

Capacitor and Capgo package versions are pinned exactly. `android:sync` and `ios:sync` verify the
installed native package versions before touching platform assets; run `npm ci` at the repository
root if verification reports dependency drift.

## Build and Run

### Android

```bash
# Debug APK
npm run android:build

# Install on connected device/emulator
npm run android:run

# Run Android unit tests from the source tree
npm run android:test

# Open in Android Studio
npm run android:open

# Release build
npm run android:build:release

# Environment diagnostics
npm run android:doctor
```

`android:test` is the preferred source-tree unit-test entrypoint because it runs
`android:sync` first, which regenerates Capacitor-managed files such as
`android/capacitor.settings.gradle` before invoking Gradle.

### iOS

```bash
# Open in Xcode
npm run ios:open

# Sync assets
npm run ios:sync
```

## Android Patches

The following patches are applied automatically on `android:sync`:

### Network Security Config (`patch-android-security.mjs`)

- Trusts system and user-installed CAs for self-signed certificate support
- Adds `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS` permissions for microphone input
- Writes `res/xml/network_security_config.xml`
- Updates `AndroidManifest.xml` with `android:networkSecurityConfig`

### Font Scale (`patch-android-fontscale.mjs`)

- Sets WebView text zoom level for font sizing
- Patches `MainActivity.java` with onCreate override

### Share Intent (`patch-android-share.mjs`)

- Adds intent-filter to receive shared text content from other apps
- Shared content still opens the in-app destination modal:
  - **Chat Input** - Populates the chat input field
  - **New Note** - Creates a new note with the shared content
  - **Add to List** - Adds a new item to a selected list
  - **Fetch to List** - (Only shown when shared content contains a URL) Sends the URL to the agent with a prompt to fetch the page content and add it to a selected list
- On Android, the agent-invoking share actions (`Chat Input` and `Fetch to List`) always open the
  session picker so the target session is chosen explicitly before routing the share

### Firebase Config (`patch-android-firebase.mjs`)

- Copies `google-services.json` to `android/app/` for Firebase Cloud Messaging (FCM)
- Required for push notifications

### Native Voice Runtime

- **Breaking change:** Android Thread voice uses
  [kcosr/openai-speech-server](https://github.com/kcosr/openai-speech-server) instead of the retired
  `agent-voice-adapter`. Old adapter URL preferences are discarded; configure the speech API URL,
  a speech-server bearer token, models, and voice after upgrading. See the server repository for
  installation, model configuration, and token generation.
- The Android app includes a committed local Capacitor plugin, `AssistantNativeVoice`, and a foreground
  service, `AssistantVoiceRuntimeService`.
- The native runtime receives voice-mode config from the web layer, subscribes to the selected
  Assistant session over the main Assistant websocket for live `transcript_event` updates,
  consumes durable notifications from the notifications plugin over HTTP + `panel_event`
  updates, plays queued `voice_speak` / `voice_ask` / response work through the OpenAI-compatible speech server,
  and submits successful spoken replies back through the existing sessions message route.
- In **Settings → Voice settings**, set the speech API root (default `https://assistant/speech/v1`, lowercase
  `v1`), Recognition model (`parakeet-local`), Speech model (`kokoro-local`), and Speech voice
  (`af_heart`). Use **Manage speech token** to save, test, or remove the speech server's bearer
  token in a native masked dialog, then **Refresh models** to discover authorized models
  and voices. The token is encrypted with Android Keystore, stored outside backups, bound to
  the Assistant backend and speech endpoint, and never returned to the web layer. Changing
  endpoints requires a token for the new endpoint.
- Thread speech uses streamed HTTP `/audio/speech` and a transcription WebSocket at
  `/realtime?intent=transcription`, both relative to that API root. Android captures 24 kHz mono
  PCM16 and controls no-speech, completion, and trailing-silence deadlines locally. Each listen
  fetches fresh capabilities, waits for the configured session acknowledgment before its ready
  cue/capture, and commits one bounded utterance (at most 60 seconds total PCM). It reserves
  enough session lifetime for arming, capture, and the queue/inference result deadline, capped
  at 240 seconds after commit. No-speech closes without inference; a broken transport fails
  without replaying recorded audio.
  Recognition requires per-model `realtime` capability limits; speech-server main at `1b62a3c`
  lacks them, while deployed `efaeee2` on `feat/recording-capabilities` supplies them. The proxy
  must preserve bearer headers and WebSocket upgrades and disable HTTP speech buffering.
  Assistant trusts Android's system/user certificate stores; install the endpoint's CA on the
  device when needed. Stop/Skip close the local speech request and fence late results; playback
  remains active until AudioTrack drains. Bounded temporary PCM spooling separates HTTP reads
  from playback rate; speech text is limited to 65,536 characters, and each HTTP speech chunk
  is limited to ten minutes of PCM.
- Automatic completed-turn speech uses **Thread audio mode → Response**. The native Assistant
  event socket acknowledges server closes and reconnects, with heartbeat detection for stalled
  connections. Live automatic notifications wait in the local queue while speech discovery or
  the event socket reconnects; reconnecting does not replay historical notifications.
- This replaces only the retired adapter integration in Android Thread voice. Browser speech
  recognition/output and the separate conversational OpenAI Realtime mode keep their own paths.
- Select **Realtime** in Android voice settings to use duplex voice. The Assistant server chooses
  OpenAI Realtime or GPT-Live through its voice provider setting. [Server-side voice setup](../../docs/CONFIG.md#realtime-voice-android)
- With GPT-Live, set **Voice notification session** to a chat thread before starting the call.
  Delegated speech appears as a user message in that thread, and GPT-Live reads the thread agent's
  reply aloud.
- Android-native voice settings now include a client-side `TTS gain` slider for native playback,
  clamped to `25%`-`500%`, and applied as PCM software gain inside the Android player.
- Android-native recognition also plays positive/negative PCM cue tones on the same native media
  path for ready, success, timeout/no-speech, error, and manual-stop events, with an on/off toggle
  plus a `Recognition cue gain` slider clamped to `25%`-`500%`. Native voice settings also expose
  a `Startup pre-roll (ms)` slider clamped to `0`-`4096`, defaulting to `512`, which controls the
  silence prepended before recognition cue playback warms the media path.
- On Android, open the settings dropdown → `Voice settings` and enable `Headset button control`
  to use supported Bluetooth/headset play/pause buttons to start listening or skip current TTS.
  It defaults off and is saved on each device across app restarts. With voice mode enabled, the
  foreground service activates an Android `MediaSession`; turning the toggle off releases headset
  button capture. Enabling it may compete with other media apps for headset button ownership.
- The same persistent Android notification exposes state-specific controls. In idle Thread mode,
  its promoted dropdown shows `Start`, the currently selected `Manual` or `Response` mode, and
  `Rearm On` / `Rearm Off` for Auto Listen. The latter two actions appear only while idle. Active
  recognition shows `Stop`, while playback with a pending Auto Listen follow-up shows `Skip` and
  `Stop`. Promoted Thread notification titles combine state and thread title, such as
  `Listening · Project Thread`, while the compact status chip remains `Voice`. Realtime mode keeps
  its separate call controls. Notification mode and Rearm changes are synchronized into an open
  WebView so its settings cannot overwrite the native selection later.
- The native voice runtime also keeps a rolling app-private event log at `files/voice-runtime.log`
  so random TTS/STT state issues can be inspected later over `adb`, even after the live logcat
  window has moved on. Retrieve it with:

```bash
# default flavor
adb -s <device> exec-out run-as com.assistant.app cat files/voice-runtime.log

# work flavor
adb -s <device> exec-out run-as com.assistant.work cat files/voice-runtime.log
```

For immediate live tracing, `adb logcat -d | rg 'AssistantVoice(RuntimeService|Plugin|EventLog|MicStreamer)'`
is still the fastest first pass.

- The recognition start cue is an arming cue that plays with a short native media preroll, fully
  drains, then waits a brief settle delay before native mic startup begins. The completion cue is
  deferred until recording has actually stopped, capture focus has been released, and a longer
  media-route settle delay has elapsed before the tone plays.
- A final native STT transcript of exactly `stop` is treated as a local stop command instead of
  being forwarded to the LLM. That path plays the same negative completion cue used for canceled
  or aborted recognition and leaves the runtime idle without surfacing an error.
- Session-linked voice notifications now drive a one-at-a-time Android-local queue. If the runtime
  is already alive, automatic `voice_speak`, `voice_ask`, and response-mode final replies queue
  behind the active local interaction instead of being dropped solely because the runtime was busy.
- Completed turns also publish an ephemeral `turn_settled` websocket message after the active run
  is released and only when no queued continuation remains. In Response and Manual modes, Android
  uses a successful local-origin or scheduled wake settlement with no final speakable text to start Auto Listen
  without manufacturing an empty assistant response. A same-request `voice_ask` or
  `interaction_end`, a server-origin turn other than a scheduled wake, an interrupted/error result, or a subsequent
  `turn_start` suppresses that automatic listen.
- Final assistant replies are persisted as one durable `session_attention` item per session, while
  `voice_speak` and `voice_ask` remain append-only notifications with explicit `voiceMode`
  metadata. Auto-listen-capable items carry a server-generated session activity sequence so stale
  queued asks can be invalidated before recognition begins.
- The Android-only `Ignore voice responses started on other devices` setting is enabled by default.
  Typed and spoken turns submitted from first-party Android and browser clients carry an ephemeral
  origin identifier. Automatic final-response TTS and Auto Listen run for matching Android-origin
  replies, while replies with another client origin are ignored. Server-initiated replies without
  an origin may play on every eligible Android device. One-shot scheduled wake responses respect
  Auto Listen: Response mode speaks then listens, while Manual mode listens without automatic
  speech. With Auto Listen off, scheduled wakes do not start recognition. Other originless replies,
  including recurring cron sessions, never start recognition afterward. Scheduled wakes have no
  device ownership, so every connected eligible Android device applies its own settings, including
  the notification-session filter. This behavior requires the updated backend and Android app;
  no separate wake setting or voice tool is needed. Restarting the app intentionally invalidates in-flight
  ownership. This filter does not affect external notifications, `voice_speak`, `voice_ask`, or
  manual `Play` / microphone actions, and it can be disabled to restore response behavior for turns
  started elsewhere.
- Voice settings also include a `Read notification title before speech text` toggle. When enabled,
  notification playback prepends the notification title before the configured `ttsText` or body
  content using a spoken `Title: ...` join, which is especially useful for standalone CLI/HTTP/tool
  notifications.
- In `Manual` mode, the microphone can still be started explicitly from the app or notification
  actions, and enabling `Play standalone notifications aloud` still allows standard durable
  notifications to autoplay through native playback. Session-attention replies are not read aloud
  in `Manual`, but when `Auto Listen` is enabled the native runtime can start recognition
  automatically after a final assistant reply arrives.
- When a text agent calls `interaction_end`, the native runtime correlates that tool call with the
  final response from the same request. The response can still play normally, but Auto Listen is
  suppressed afterward. The signal is request-scoped and does not disable later manual microphone
  starts or Auto Listen on subsequent turns.
- During TTS that has a pending Auto Listen follow-up, the promoted foreground notification shows
  `Skip` and `Stop`: `Skip` ends playback and advances into recognition, while `Stop` ends playback
  and suppresses that item's recognition transition without disabling Auto Listen globally.
- The in-app floating speaker button and headset media button retain Skip behavior during TTS:
  interrupting playback advances into the pending recognition follow-up instead of suppressing it.
- Durable session-linked notifications expose `Play` and `Speak` actions both from the Android
  system notification shade and from the in-app Notifications panel cards. Manual actions
  reconstruct fresh local queue items from the stored notification, jump ahead of automatic work,
  and discard interrupted automatic playback instead of requeueing it.
- Android system notifications omit an unnamed session-attention title when the server supplied
  only the session id, rather than displaying the UUID. Their displayed body strips paired
  `**bold**` markers because Android system templates do not reliably preserve that styling;
  persisted notification and TTS text remain unchanged.
- When Android native voice mode is enabled, Pi request divider menus expose `Play` for the
  assistant text in that request, and text/markdown attachment actions expose `Play` for rendered
  text content, loading the full attachment text when the preview is truncated. These
  app-initiated replay actions use the same native local queue, jump to the front of queued work,
  and do not interrupt the currently active playback or recognition pass.
- Automatic voice admission remains local-only. If the Android runtime was not alive when a
  notification arrived, the notification stays durable for manual recovery later, but missed
  automatic playback is not replayed by default when the app comes back.
- Session changes, speech endpoint/model/voice or token changes, Assistant URL changes, and
  explicit `Stop` terminate the current playback or listening pass immediately. `Stop` also
  clears the current Android-local backlog.

**Configuration:**

Set the `WEBVIEW_TEXT_ZOOM` environment variable to customize the zoom level (default: 100):

```bash
# 120% zoom (larger text)
WEBVIEW_TEXT_ZOOM=120 npm run android:sync
```

Valid values are 50-300, where 100 is normal size.

## Icons

`resources/icon.svg` is the canonical app artwork shared by Capacitor, Electron,
and Tauri. Run `npm run icons:generate` after updating the source. Icon generation
runs automatically as part of `android:add`, `android:sync`, `ios:add`, and `ios:sync`.

## Build Flavors

Flavors let you build multiple app instances with different identities and API
endpoints so they can be installed side-by-side on the same device.

Flavor definitions live in `flavors.json`:

```json
{
  "default": {
    "appId": "com.assistant.app",
    "appName": "Assistant",
    "apiHost": "https://assistant"
  },
  "work": {
    "appId": "com.assistant.work",
    "appName": "Assistant Work",
    "apiHost": "https://assistant/assistant-work"
  }
}
```

Each flavor specifies:

- **appId** – Android package name / iOS bundle ID (must differ for side-by-side installs)
- **appName** – Display name shown on the home screen
- **apiHost** – Build-time fallback written to `ASSISTANT_API_HOST` in the packaged web assets

### Applying a flavor

```bash
# See available flavors
npm run flavor

# Apply the default flavor
npm run flavor default
```

The committed Android sources stay on a shared namespace (`com.assistant.mobile`).
Flavor deploys stage a temporary Android build copy under the repo-level `.build/` directory,
apply the flavor there, and keep the tracked source tree untouched. Flavor builds vary the
installed application ID, display name, and API host at build time:

```bash
npm run flavor default
ASSISTANT_API_HOST='https://assistant' ASSISTANT_APP_ID='com.assistant.app' ASSISTANT_APP_NAME='Assistant' npm run android:build
```

For subsequent builds after the project already exists:

```bash
ASSISTANT_API_HOST='https://assistant/assistant-work' ASSISTANT_APP_ID='com.assistant.work' ASSISTANT_APP_NAME='Assistant Work' npm run android:build
```

### One-command deploy to all connected devices

```bash
# Build web client once, then build/install the default flavor
npm run android:deploy:flavors
```

This command:

- builds `@assistant/web-client`
- applies the default flavor
- builds debug APK
- installs on all connected `adb` devices
- launches the app after install
- skips unresponsive devices after an adb probe/install timeout and reports them at the end
- restores `capacitor.config.json` to its original contents when finished

Optional:

```bash
# Deploy one flavor
npm run android:deploy:default

# Deploy the work flavor
npm run android:deploy:work

# Deploy both default and work flavors
npm run android:deploy:flavors -- default work

# Skip web rebuild if unchanged
npm run android:deploy:flavors -- --skip-web-build
```

### Adding a new flavor

Add an entry to `flavors.json` with a unique `appId`. For Firebase push
notifications, each flavor needs its own `google-services.json` from a
matching Firebase app registration.

## Notes

- Web assets are pulled from `../web-client/public` as configured in `capacitor.config.json`
- `ios/` and `node_modules/` are gitignored
- `android/` is a committed source tree. Build/deploy commands stage flavor-specific copies under the repo-level `.build/` directory so tracked sources stay untouched.
- If `android/` is missing or required native files are absent, restore the committed tree from git instead of regenerating it during deploy.
- If `ios/` is missing, run `npm run ios:add`
- Android back button closes overlays/modals first (command palette, panel launcher, session picker, header popovers, settings/layout dropdowns, context menus, modal panels, mobile sidebar, navigation modes). When nothing is open, it falls back to history back or exits the app.

## Security Considerations

### CORS

The agent-server reflects the request `Origin` header in CORS responses to allow cross-origin requests from the Capacitor app (`https://localhost`). This is suitable for internal/development use. For public deployments, consider implementing an origin allowlist.

### Network Security (Android)

The Android patch trusts user-installed CAs, which allows self-signed certificates to work when the CA is installed on the device. For stricter security, you can modify `patch-android-security.mjs` to trust only specific domains or system CAs.

### API Host

Mobile build commands patch the generated Capacitor asset copies (for example,
`android/app/src/main/assets/public/config.js` and `ios/App/App/public/config.js`) after sync.
They do not modify `packages/web-client/public/config.js`.
Set `ASSISTANT_API_HOST` to override the default `assistant` value.

On Android, the native app now shows a backend chooser on every cold start before the web client
connects. The chooser seeds one saved backend on first run:

- `Assistant` → `https://assistant`

The chooser selection wins for that launch and is persisted as the last used backend. The packaged
`ASSISTANT_API_HOST` value remains the fallback for non-Android builds and as a safety net if the
native launch bridge is unavailable.

Examples:

```bash
# Android emulator
ASSISTANT_API_HOST=10.0.2.2:3000 npm run android:sync

# Production host
ASSISTANT_API_HOST=https://assistant.example npm run ios:sync
```

If you need http/ws, set a full `http://` URL or `ASSISTANT_INSECURE=true` in the environment.
Re-run `android:sync` or `ios:sync` after changing the env vars.

### Firebase / Push Notifications

The `google-services.json` file is required for push notifications but is **not committed** to the repository (it's in `.gitignore`).

To set up push notifications:

1. Create a project at [Firebase Console](https://console.firebase.google.com)
2. Add an Android app for each installed flavor package you intend to use, such as `com.assistant.app` and `com.assistant.work`
3. Download `google-services.json` and place it in this directory (`packages/mobile-web/`)
4. Generate a service account key for the push CLI (see `packages/push-cli/README.md`)
