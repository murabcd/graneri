# Transcription and Meeting Capture

Transcription modules own note capture, global dictation, realtime transports, native audio separation, auto-stop state, and desktop meeting detection.

- [[notes]] consumes captured transcript state.
- [[desktop-runtime]] owns Electron lifecycle around native helpers.
- [[apps/web/src/lib/note-transcript-capture-session.ts]]
- [[apps/web/src/lib/transcription-auto-stop.ts]]
- [desktop transcription runtime](../apps/desktop/src/desktop-transcription-runtime.mjs)
- [desktop transcription session](../apps/desktop/src/desktop-transcription-session.mjs)
- [desktop transcription lifecycle](../apps/desktop/src/desktop-transcription-lifecycle.mjs)
- [desktop system-audio attachment](../apps/desktop/src/desktop-transcription-system-audio.mjs)
- [native audio capture](../apps/desktop/src/native-audio-capture.mjs)
- [Chrome meeting speaker attribution](../apps/desktop/src/chrome-meeting-speaker-attribution.mjs)
- [meeting detection](../apps/desktop/src/meeting-detection.mjs)

## Note transcript session

One renderer module serializes note capture identity, hydration, utterance persistence, scope replacement, and system-audio claims.

Note transcript capture lifecycle is owned by
`apps/web/src/lib/note-transcript-capture-session.ts`. It serializes session
identity, concurrent starts, draft/server hydration precedence, queued and
deduplicated utterance persistence, capture-scope replacement, and system-audio
mode persistence claims. React effects in `use-note-transcript-session.ts`
adapt this lifecycle to route scope, Convex repositories, and desktop capture;
they must not recreate temporal ownership with parallel refs.

Capture start and stop are derived from controller state, never from patch
events: a capture is active while the scoped session phase is `listening` or
`reconnecting` (`getTranscriptionCaptureActivity` in
[[apps/web/src/lib/transcription-session-types.ts]], which also owns the
`note:` scope-key format). The browser controller
and the desktop proxy, which only replaces state, therefore share one
lifecycle. A `stopping` phase is settling: the Convex session and capture
scope stay owned until `idle` or `failed`, so utterances committed while
stopping persist before the session completes. Transport reconnects and rollovers must stay in `reconnecting` and
never publish a transient `idle`; session teardown publishes its settled
phase (`idle`, `reconnecting`, or `failed`) in the same patch, so one recording maps to one Convex
transcript session and one auto-stop capture window. Losing system audio never
changes the capture phase. System-audio attachment is single-flight per
lifecycle operation and reports `connected` only after its transport is owned.
Note generation releases capture identity only when no newer capture is live.

## Stored transcript loading

Stored transcript metadata, canonical text, and utterance history have separate loading boundaries.

[[convex/transcriptSessions.ts]] returns the latest session's status, language,
timestamps, transcript availability, and utterance count without reading or
returning the transcript body. Canonical completed text lives in
[[convex/transcriptDocument.ts]] and is read only by explicit generation or
template-rewrite actions. Terminal sessions with captured utterances require
that document and fail closed when it is unavailable; only active capture
assembles its current utterances on demand. The transcript panel reads
`transcriptSessions.listUtterances` in chronological cursor pages of 50 and
offers another page only when one exists. Active capture recovery drains every
page before publishing a recovered snapshot so a partial history can never
replace the local draft. Completed history remains demand-loaded, while live
capture continues to render its local latest tail. Copy stays disabled until
all visible history pages are loaded; note generation requests the complete
canonical text server-side and never treats a renderer page as the full source.

## Transcript session lifecycle

Server-side guards keep a transcript session moving only forward, with one active capture per note and a sweep for abandoned captures.

[[convex/transcriptSessionLifecycle.ts]] owns the session lifecycle model
(transition guards, the finalizer, and the stale-session batch) behind the
public functions in [[convex/transcriptSessions.ts]]. Utterances append
only while a session is `capturing` or `stopping`; a terminal session rejects
them with `TRANSCRIPT_SESSION_NOT_ACTIVE`, and late system-audio mode claims are
ignored. Completion, generation from a stopping session, a newer start for the
same note, and the stale-session sweep all end a session through one finalizer
that freezes the canonical transcript document from its utterances. Starting a
session finishes any earlier active session of that note. Refinement applies
only to finished sessions, moves `idle → running → completed | failed` (and
back to `running` for a retry), and records an error only when failed. The
half-hourly `finalizeStaleSessions` cron completes captures with no update for
six hours and stops that have not finished within an hour, keeping their
utterances.

## Desktop-only live transcription

Packaged macOS transcription requires the desktop controller and never falls back to browser capture.

On macOS, live transcription must use the desktop transcription controller. It
must not silently fall back to the browser transcription controller when the
packaged desktop bridge is missing or stale.

## Global dictation

Electron owns hotkeys, microphone capture, bounded temporary audio, authenticated transcription, cancellation, and paste into the focused app.

Global dictation is a desktop-native capability, not a renderer textarea
feature. The desktop runtime owns the global hotkey monitor, microphone capture,
buffered OpenAI transcription, and system paste into the focused app. Renderer
code must not duplicate dictation capture or expose route-level fallbacks for
this path. The renderer may select the persisted global dictation hotkey mode
through the desktop bridge; Electron applies hold, toggle, or disabled mode by
restarting the native hotkey monitor without restarting the app.
Global dictation sends at most 19 MB of temporary WAV audio through the
authenticated desktop local-server route to one Convex HTTP action. That action
rate-limits the authenticated identity, stores the audio, schedules an
idempotent expiry before invoking the internal OpenAI transcription action, and
attempts immediate deletion when the request finishes. The scheduled cleanup is
the durable guarantee when a request or action is interrupted. There is no
client-visible generated-upload or registration lifecycle. The OpenAI request
uses the same SHA-256 safety identifier policy as realtime transcription.
Voice transcription does not use the Vercel AI SDK or the official OpenAI SDK:
dictation calls `gpt-transcribe` through direct OpenAI REST, realtime session
creation uses direct OpenAI REST, and live audio uses OpenAI WebRTC or
WebSocket. The Vercel AI SDK remains the shared orchestration layer for
non-transcription AI workflows.

## Realtime authentication and model

Every realtime session uses a fresh short-lived secret, a hashed safety identity, explicit transport settings, and bounded reconnects.

Desktop realtime transcription obtains its short-lived OpenAI client secret
from the authenticated hosted Vercel route through the desktop local server.
The hosted route rate-limits the authenticated identity and sends OpenAI a
SHA-256 hash of the stable Convex token identifier as
`OpenAI-Safety-Identifier`; the raw identity never leaves Graneri's server
boundary. The client retries a session-creation HTTP 503 twice with short
bounded delays so a transient admission outage does not make the first Record
press stop capture; authentication and rate-limit failures are not retried.
Realtime sessions use `gpt-live-transcribe` with 24 kHz PCM input,
`high` transcription delay, and plural language hints. Browser WebRTC sessions
use OpenAI server VAD; native WebSocket sessions disable turn detection because
Electron commits audio buffers explicitly. Because the model does not expose
transcription logprobs, turn acceptance must depend on transcript state and
placeholder guards rather than a client-side confidence layer. Realtime
recovery is bounded to three reconnect attempts with 750 ms, 1.5 s, and 3 s
backoff. Each attempt must request a fresh short-lived secret. Electron must
never call OpenAI with a long-lived API
key or embed that key in a build.
Dictation is one explicit lifecycle: `idle`, `recording`, `transcribing`, and
`failed`. A new recording starts only from `idle` or `failed`, so an earlier
transcription never pastes or repaints the overlay over a live recording. The
error overlay's Retry replays exactly the action that failed, and closing the
error discards it.
While a dictation capture is active, Electron owns a temporary global Escape
shortcut that cancels capture and discards buffered audio without transcribing
or pasting it. The idle dictation bar is suppressed when dictation hotkeys are
disabled, even if its persisted visibility preference remains enabled.

## Session rollover and audio commit

Long-lived capture schedules rollover and commits native audio at speech pauses, with a bounded maximum turn length.

Desktop realtime transcription is a long-lived native capture session. Starting
the microphone transport must schedule the realtime session rollover, and
the native transport must explicitly commit non-empty OpenAI input audio
buffers during live capture. It streams 100 ms audio batches continuously,
commits after a sustained pause in microphone or system audio, and caps a
continuous turn at 30 seconds. This avoids the former 2.5-second fixed commit
cutting through speech while still bounding buffered audio and ensuring a final
commit on stop. Empty-buffer commits are not a valid path; they create
recoverable-looking OpenAI errors that can collapse into start/stop loops.

## Per-speaker runtime

One runtime owns speaker transport state, transcript projection, ordered turns, interrupted-tail salvage, and initial session shape.

`desktop-transcription-runtime.mjs` owns per-speaker transport state, live
transcript projection, ordered turn emission, interrupted-tail salvage, and the
initial renderer session shape. `desktop-transcription-session.mjs` owns the
recording session's start, stop, rollover, and bounded reconnect ordering,
delegating operation ids, start/teardown serialization, and the reconnect timer
to `desktop-transcription-lifecycle.mjs`, and single-flight `them` attachment
with its bounded automatic retry to `desktop-transcription-system-audio.mjs`.
Electron `main.mjs` supplies native capture, permissions, transport,
diagnostics, and IPC state publishing to that session; it must not maintain a
second lifecycle state machine or interpret realtime transport events itself.

## Desktop recording lifecycle operations

Every desktop start, stop, and interruption recovery claims one lifecycle operation, and only the current operation may act.

The lifecycle module claims a new operation id synchronously for each start,
stop, and microphone-interruption recovery. Reconnect timers are armed in one
place, which clears any earlier timer and restarts only while the arming
operation is still current, so a stop can never be overtaken by a stale
reconnect. Each connected speaker records the operation that connected it, and
a transport interruption is ignored unless that speaker belongs to the current
operation. Starts are serialized: a manual start during an in-flight reconnect
joins it, and a superseded start finishes unwinding before the next start
touches capture. Teardown never publishes a phase; a microphone interruption or
rollover publishes `reconnecting` before teardown and stays there until the
restart reaches `listening`, so the renderer never sees `idle` mid-recording. A
system-audio interruption only detaches that lane and never changes the phase.
Only a real stop or terminal failure leaves the recording; a terminal failure
also clears the correlation id and releases the power-save blocker, and a
default stop of a failed session keeps `failed` until the error is reset.

The realtime transport session moves `open` to `flushing` to `closing`, or
`open` to `failed` when the start never completed. A stop leaves `open`
synchronously and detaches capture before flushing final audio, so capture
`stopped` events and socket closes during the flush are part of the stop rather
than interruptions.

## Native capture ownership

Each live native capture has one owner; only that owner stops it, and other consumers share the running stream.

`native-audio-capture.mjs` records which consumer (`transcription`,
`dictation`, `renderer`, or `permissionProbe`) started each live standalone
microphone or system-audio helper; one helper factory serves both sources. The
paired combined helper is only ever started by transcription, so it is always
transcription-owned. A non-owner start shares the live stream and
receives its sample rate; a non-owner stop is a no-op, and only app shutdown may
stop a capture without naming an owner. Transcription always takes the capture
over because it needs the paired combined helper, so a dictation recording that
owned the microphone ends with what it captured when it observes `stopped`.
Dictation during a meeting recording therefore taps the meeting's microphone
lane instead of killing it. Releasing system audio from the combined helper only
detaches that stream; the helper keeps feeding the microphone lane, and a later
system-audio start re-attaches it without restarting the helper. A capture start
that a newer request supersedes settles with `NativeAudioCaptureSupersededError`
instead of hanging, and callers treat it as a cancellation.
Chunks captured before a realtime transport subscribes are buffered only while
no transport is subscribed to that source, cleared when the source stops, aged
out after 5 seconds, and replayed only to transport subscribers, never to
dictation or other taps.

## Chrome meeting named speakers

Chrome Meet and browser Telemost attribution use active-tile evidence or one structurally unique named remote that remains present for the complete timed audio turn; contradictory roster or meeting-scope evidence always forces abstention.

The [native Chrome meeting speaker helper](../apps/desktop/native/ChromeMeetingSpeakerCLI.swift)
checks the eligible windows of running Chrome instances through macOS
Accessibility every 500 ms. It reads Meet's call web area or Telemost's nested
`private-join` call frame, requiring exactly one eligible meeting window.
Telemost's self tile, participant name, and active-speaker outline are read from
the call frame; the browser's participant list alone is not speaking evidence.
This covers Telemost in Chrome, not the native Telemost app or other browsers. Its
newline-delimited `ready` and `roster-changed` events contain timestamped tile
names, active-speaking state, self identity, meeting scope, and a blind reason
when the page or permission is unavailable. Within the same selected Meet scope,
the helper retains a unique observed self name if the preview disappears, but
abstains when the self name is shared by another tile. The
[desktop attribution timeline](../apps/desktop/src/chrome-meeting-speaker-attribution.mjs)
parses that process boundary once, retains only recent samples, and abstains on
missing names, self speech, overlapping speakers, stale samples, gaps, roster
instability, a speaker change, or a meeting-scope change. The single-remote path
covers layouts that omit the active-speaker marker; it is valid only when the
native helper structurally identifies exactly one non-self tile throughout the
full turn.
The [desktop transcription runtime](../apps/desktop/src/desktop-transcription-runtime.mjs)
queries it only for `them` turns with real start and end timestamps; `you` and
untimed salvage remain unnamed. A recording stop or reconnect clears the
timeline and stops the helper, so a later scope cannot inherit a prior name.

[[apps/web/src/lib/transcript.ts]] carries the optional `speakerName` through
display sections and text export; adjacent `them` turns with different names
must never merge. [[convex/transcriptSessions.ts]] stores the same field on
utterances and uses it in canonical transcript text. An absent name is a
deliberate uncertainty state, not a guess or a separate speaker identity.
The [[apps/web/src/components/note/note-transcript-panel.tsx]] displays speaker
headings only while macOS Accessibility permission is granted. It shows `You`
for microphone speech and a captured name or `Them` for remote speech. With
permission off, the panel omits speaker headings and groups adjacent remote
turns as the original name-free transcript did. Transcript export retains the
recorded names independently of this display choice.

## Native audio separation

The combined native pipeline uses synchronized system audio as the echo reference while preserving microphone and remote sources.

Desktop meeting audio must preserve two distinct sources: microphone audio is
the `you` source, and native system audio is the `them` source. Built-in speaker
routes may need echo/leakage suppression so remote speech does not bleed into
the microphone stream and get labeled as `you`, but that suppression must not
duck or lower the user's meeting audio. Supported desktop-native transcription
starts a combined helper that captures microphone and system audio. For speaker
routes it pairs capture frames by timestamp, uses system audio as AEC3's render
reference, and emits the processed microphone stream as `you`. For headphone
routes it emits the raw microphone stream as `you` without initializing AEC3.
Both routes emit raw system audio as `them`.
The combined helper disables Apple voice processing. The standalone microphone
helper retains route-scoped Apple voice processing for capture paths outside
that combined session.
The microphone helper resolves the output route before installing its capture
tap and configures the combined pipeline from that same route decision. Headphone
routes bypass voice processing and AEC3 because there is no speaker playback to
suppress. An output-route change restarts combined capture so the next helper
uses the new route from its first audio frame. See
[MicrophoneCaptureCLI.swift](../apps/desktop/native/MicrophoneCaptureCLI.swift),
[CombinedAudioCaptureCLI.swift](../apps/desktop/native/CombinedAudioCaptureCLI.swift),
and [CombinedAudioProcessingPipeline.swift](../apps/desktop/native/CombinedAudioProcessingPipeline.swift).
The system-audio reference must use a global output tap excluding the helper
process, not a process list frozen at capture start. Playback from apps launched
mid-recording must reach the `them` channel and, on speaker routes, AEC3's
render reference.
Both capture callbacks must carry their CoreAudio host timestamps into the
combined pipeline. On speaker routes, the pipeline pairs 10 ms microphone and
render frames by capture time before feeding AEC3; callback arrival order is
not a clock.
The combined helper must disable Apple microphone voice processing and own echo
reduction itself, because Apple processing can alter the user's local meeting
volume and obscure which source caused attenuation.

## Native helper protocol

A stable newline-delimited protocol carries paired audio and bounded diagnostics for both headphone passthrough and speaker-route AEC3 processing.

Native audio helpers communicate with Electron over newline-delimited JSON.
`ready`, `chunk`, `processing_diagnostics`, `error`, and `stopped` are the helper event families.
Separate microphone and system-audio helpers infer source from the process that
emitted the event. The combined helper emits `chunk` events with independent
`microphonePcm16` and `systemAudioPcm16` fields, allowing Electron to keep the
speaker contract stable while the native process owns synchronized capture
and echo-cancellation reference timing. The combined helper binary is the
native integration point for echo reduction. Its microphone path must flow
through the combined audio processing pipeline. On speaker routes, that
pipeline must use system audio as the render/reference signal for AEC3. On
headphone routes, it must emit microphone and system audio unchanged without
initializing AEC3 or buffering frames for alignment.
On speaker routes, the pipeline must not infer local speech from a fixed energy
floor or bypass AEC3 for quiet frames: those rules can turn speaker echo into
`you` or erase genuine double-talk. A bounded queue releases unmatched
microphone frames so capture remains live when system audio is absent.
The combined helper's ready event must report the audio processing stage so
diagnostics can distinguish headphone passthrough, waiting for a speaker-route
render reference, and active echo reduction.
`bun --filter=desktop run diagnose:meeting-audio -- --play-system-sound` is the
local smoke test for this boundary. It starts the combined helper, plays a short
system sound, and reports only route metadata, source chunk counts, and bounded
processing diagnostics. It must not print or persist raw PCM.

## Auto-stop state

Renderer auto-stop behavior is explicit state and cannot inherit stale meeting signals across notes.

Meeting-controlled and idle-controlled automatic stops are modeled as one
explicit transcription auto-stop state in the renderer, not scattered hook
refs or route flags. The policy applies to every desktop recording, including
manual starts. A capture must first observe at least one recognized
microphone-owning meeting app. When all observed meeting apps disappear, the
renderer waits two seconds and cancels the candidate if an app returns. It may
then stop only after at least three minutes have elapsed since the first
committed `them` system-audio utterance. A linked calendar end within five
minutes stops directly; otherwise the authenticated hosted classifier receives
only the final 100 transcript words, and only an affirmative result stops the
capture. A negative result or classifier failure keeps recording. Transcript
activity independently resets a 15-minute inactivity deadline. Both automatic
stop paths notify the user and return the same-note speech control to its Mic
state. The toast is informational; the Mic is the single start-or-resume action.

There is no `meeting=1` capture mode or opt-in prop chain. Capture identity,
meeting-app observation, candidate evaluation, and the one-shot stop claim are
scoped to the current transcript draft key so a new note cannot inherit an old
meeting exit or classifier result.

## Meeting detection

Electron owns signal aggregation, prompts, suppression, panel visibility, and actions while the renderer consumes one aggregate state.

Desktop meeting detection owns its signal inputs in Electron. Calendar
candidate selection, native microphone activity clients, source normalization,
debounce, dismissal, suppression, and widget window visibility stay in
`apps/desktop`; the renderer receives an aggregate meeting-detection state and
may render it or send user actions back through `packages/platform`. Renderer
code must not inspect running applications, microphone activity, calendar state,
or desktop windows directly to decide whether a meeting exists.
The native microphone-activity helper polls once per second and publishes when
its active-client set changes, even if Graneri's own capture keeps the hardware
device running. Electron resolves those clients against the provider registry
and publishes `activeMeetingApps` separately from the broader aggregate prompt
signal. Auto-stop consumes that recognized app list; browser-window and
calendar prompt evidence cannot impersonate microphone ownership.
Meeting prompts and scheduled calendar reminders intentionally use a
desktop-owned custom notification-like window rather than OS notification
delivery. On macOS this surface must be a panel-style window hidden from Mission
Control, kept out of the task switcher, and visible across spaces/full-screen
contexts. The custom surface is part of the desktop meeting state machine:
Electron owns prompt debounce, scheduled-reminder de-duplication, dismissal,
suppression, full-screen/workspace visibility, and action handling so the prompt
remains predictable under Focus modes, Notification Center settings, and
transcription state changes.
The widget Start action is an explicit request to begin capture immediately,
including when a scheduled reminder appears before its calendar start time.
