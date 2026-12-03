# Renderer

The renderer presents Graneri in browsers and Electron while delegating durable, native, and provider-specific behavior to deeper modules.

- [[notes]] and [[calendar]] own their domain contracts.
- [[assistant-runs]] owns shared chat execution and recovery.
- [[platform]] exposes desktop capabilities without direct global access.
- [[apps/web/src/app/application-navigation-session.ts]]
- [[apps/web/src/hooks/use-renderer-chat-session.ts]]
- [[apps/web/src/hooks/use-renderer-chat-presentation.ts]]
- [[apps/web/src/components/chat/use-chat-turn-presentation.ts]]
- [[apps/web/src/lib/chat-composer-turn-intent.ts]]

## Runtime role

The Vite renderer is shared by desktop and browser, while desktop release correctness includes the renderer's compiled constants.

This is the React renderer for both desktop and browser. Desktop releases still depend on
the Vite bundle, so renderer constants are part of desktop release correctness.
`useRendererChatSession` is the renderer boundary for AI SDK transport, desktop
local-tool handoff, active-run resume, persisted-message reseeding and merging,
durable follow-up drain and controls, and chat interaction commands. Full chat
and note chat remain view adapters: they provide request-body builders and
presentation callbacks, but must not assemble parallel submit, approval,
regeneration, branch-replacement, stream, recovery, or queue lifecycles.
`use-renderer-chat-presentation.ts` is the active-turn presentation module. It
projects the attachable run, durable plan, persisted and controller messages,
local optimistic messages, interrupted streams, and pending human decision
into one stable renderer snapshot. The interaction session consumes that
snapshot instead of independently reconciling those sources. While a reply
streams, queued input is ordered against the current assistant snapshot's
creation time, not the lifetime of the logical run. Input accepted before that
reply stays ahead of it; later input stays below it. This also holds when one
run produces successive replies after consuming steering. The active run's
assistant identity, rather than the last transcript row, controls live rendering
while a pending steer is shown below it. Only persisted interruption metadata
marks a reply interrupted; requesting a steer never predicts an interruption.
`local-capability-run-recovery.ts` owns reattachment to pending desktop-local
tool calls. It claims each run/tool-call pair once per renderer session, builds
the continuation from the run-bound capability rather than current composer
state, executes through Electron, and releases a failed continuation claim so a
later reactive reattachment can retry delivery.

## Panel layout activity

Shared panel activity coordinates layout transitions without relying on globals after a renderer document is torn down.

[[packages/ui/src/lib/panel-layout-activity.ts]] marks transitions for sidebar
and docked panels. Its expiry timer retains the originating document element,
so delayed cleanup cannot read a missing or replacement global document.

## Application navigation session

One renderer session owns URL state, settings history, desktop synchronization, resource routes, and transient navigation intent.

The application navigation session is the authoritative renderer boundary for
URL-derived route state, settings history restoration, desktop and popstate
synchronization, pinned-inbox behavior, transient note-capture intent, and
workspace-scoped resource-route resolution. The authenticated shell invokes
typed navigation methods and renders the resolved snapshot; it must not mutate
parallel route state cells or write browser history directly.

## Server-seeded forms

Editable forms seed from live server data once per entity and never overwrite unsaved edits with unrelated server updates.

[[apps/web/src/hooks/use-seeded-form-state.ts]] owns this contract for
settings profile and workspace forms, template and recipe drafts, and project
descriptions: a new identity (entity id or dialog session) reseeds, and a
changed server baseline flows in only while the form is pristine. Pending
settings image uploads follow the same identity and are discarded when it
changes. Views that must not flash empty while a reactive query reloads (trash,
server search) keep the last result of the same scope through
[[apps/web/src/hooks/use-retained-value.ts#useRetainedValue]]. Dialogs that
wrap a live query (automations, calendar deletion) seed once per open session
and derive selections instead of resetting them from query identity. Async
user actions that must not run twice use
[[apps/web/src/hooks/use-single-flight-action.ts]], whose ref guard rejects
same-frame re-entry and whose pending flag covers the whole promise.

## Inbox read state

Inbox read and archive state has one optimistic store: the Convex local query cache.

[[apps/web/src/components/inbox/inbox-mutations.ts]] applies optimistic
updates to every cached `inboxItems.list` query, so the inbox sheet and the
sidebar unread badge stay consistent, roll back on failure, and reconcile with
server results without component-local id sets.

## Title editing

Header menus and breadcrumbs share one title-editing session per resource.

The authenticated shell owns the chat and note title editors and passes each
controller to its breadcrumb. Header Rename actions use
[[apps/web/src/hooks/use-dropdown-popover-handoff.ts]] to open the editor only
after the menu closes, suppressing the menu's focus restoration. The shared
[[apps/web/src/components/navigation/rename-popover.tsx]] handles Escape as
cancellation at the dismissable-layer boundary; Enter and outside dismissal
commit through the resource's title mutation. Note list menus retain their
anchored editor or dialog through
[[apps/web/src/components/note/note-actions-menu.tsx]].

## Desktop permission session

The renderer owns permission presentation and transitions, while Electron owns native probing and failure classification.

The desktop permissions session is the renderer authority for loading and
refreshing native permission status, request and system-settings transitions,
readiness, and onboarding completion. It consumes the narrow platform bridge
and treats a missing bridge as a runtime error; it must not synthesize legacy
permission rows. Native probing, prerequisite ordering, and permission error
classification remain in Electron main behind IPC.
On macOS, Accessibility is separate from the initial microphone/system-audio
onboarding but required for named-speaker attribution. After onboarding,
[[apps/web/src/components/desktop/accessibility-permission-prompt.tsx]] offers
it on the home view when no recording or imminent meeting is active. A reminder
dismissal is local, time-bounded, and never counts as permission. The shared
[[packages/ui/src/components/dialog.tsx]] marks both the viewport overlay and
dialog surface as non-draggable so the native header cannot intercept modal
controls, including reminders positioned outside the centered surface.
The native request opens System Settings, where
[[apps/web/src/components/desktop/accessibility-guide-screen.tsx]] provides
the draggable app bundle. The Voice settings entry in
[[apps/web/src/components/settings/voice-settings.tsx]] remains available after
the home reminder stops appearing. It waits for native preferences and
Accessibility status before rendering its switches. The renderer does not
inspect System Settings or infer trust from the guide's visibility; downstream
speaker attribution must use the current native trust state.

## Chat interaction sessions

Workspace and note chat share one interaction lifecycle for optimistic state, stop ordering, durable follow-ups, and discussion identity.

Renderer chat interaction ownership is shared across workspace and note chat
surfaces. `use-chat-interaction-session.ts` owns request-preparation leases and
atomic optimistic message commit, rollback, and active-branch replacement. It
exposes only the selected chat's optimistic messages, and cancellation releases
only the canceled request's preparation lease;
[[apps/web/src/hooks/use-chat-human-decision-submission.ts]] owns decision
submission leases and returns the pending transcript on rollback. The renderer
chat session owns applying that snapshot to the AI SDK messages after request
or asynchronous stream failure; accepted or superseded leases cannot restore
an older transcript.
`use-renderer-chat-session.ts` composes that state with AI SDK streaming,
durable queued follow-ups, branch persistence, stop arbitration, and intent-level
submit, queued-edit, approval, delete, regenerate, retry, and Stop commands.
Those commands report their own failures in one place (log and toast, named
with the surface's context label), so surfaces call them without wrapping. Prepared
operations release their lease on both success and failure, optimistic submit
rollback stays inside the session, and pending branch replacement is reconciled
before persisted messages enter the controller. Persisted/external/local stop
ordering enters through [[apps/web/src/hooks/use-chat-stop.ts]]. Stop cancels
unsent preparation and pending admissions immediately. Dispatched requests keep
their acceptance response so the transport can stop their exact run; a captured
local stop cannot abort a later request. No next-run timer is used. Chat surfaces provide
request-body and presentation adapters, but must not maintain parallel pending,
optimistic-message, queued-edit, or branch-replacement state.
[[apps/web/src/hooks/use-renderer-chat-history.ts]] owns persisted history beside
its live controller. It passes the live reply ID directly to
[[apps/web/src/hooks/use-paginated-chat-messages.ts]], skipping a saved body only
while matching streamed text is present; pages no longer feed live identity
back through an effect. Stream completion resubscribes before persisted history
can replace the controller. [[apps/web/src/hooks/use-chat-draft-id.ts]] retains
the unsaved chat's ID across reloads within a tab. Draft content stays scoped to
workspace and chat; [[apps/web/src/hooks/use-composer-draft.ts]] flushes pending
keystrokes on page exit and before switching composer scope, so navigation
cannot discard a draft still waiting for its save debounce. Explicit New chat
still creates a fresh draft.
[[apps/web/src/lib/queued-chat-session.ts]] owns the shared chat-scope
send reservation, accepted-input identity, manual replay handoff, and steer
presentation. Pending user messages retain the durable queue message ID across
late steering and replay, render once below the current reply, and remain until
saved history confirms that ID. Queue controls omit rows already represented
in the transcript. Acceptance stays attached to its request when reactive rows
disappear. [[apps/web/src/lib/chat-send.ts]] converts the SDK's recorded error
into a rejected send for both admission and replay; a resolved SDK promise alone
must never mark an unsaved first turn as accepted. Queued-send failures are
reported by the queue controls and clear only their matching SDK error, so a
later successful replay cannot retain a false reply error. Pending queue
messages also do not count as missing completed replies. [[apps/web/src/hooks/use-queued-follow-ups.ts]] composes presentation,
row controls, and preferences. [[apps/web/src/lib/queued-chat-sessions.ts]]
retains that owner while a view or app dispatcher uses it; leaving a view does
not release another consumer's send reservation. Manual and automatic sends
share the same reservation, and last-consumer cleanup releases the scope.
[[apps/web/src/app/queued-chat-runtime.tsx]] owns automatic FIFO dispatch for
all authenticated workspaces independently of the selected view. It discovers
chats through bounded cursor pages and observes each chat's atomically eligible
head. [[apps/web/src/hooks/use-automatic-queued-replay.ts]] starts one client per
head, rechecks eligibility after token preparation and backs off transient
failures. Convex claims fence competing windows and manual sends.
[[apps/web/src/hooks/use-workspace-chat-client.ts]] constructs the shared AI SDK
client and desktop-local tool callbacks for visible and background requests.
Each in-flight request retains those callbacks across view unmounts. The
client records the body of every send it makes; an automatic local tool
continuation carries no body, so it continues from that latest request. A local
continuation resolves the current run and generation, retains its capability,
and removes consumed queue routing before sending tool output. No view-local
automatic dispatcher remains.
`chat-composer-turn-intent.ts` owns the recoverable commit boundary above those
commands. It prepares one semantic turn, chooses queued-edit or new-turn
submission, runs request-prepared effects, fences stale queued edits, and
restores the captured draft and attachments on current-intent failure.
[[apps/web/src/lib/send-shortcut.ts]] resolves keyboard sends for both composers.
For a new active follow-up, Command/Ctrl+Enter in Enter mode or
Command/Ctrl+Shift+Enter in Command Enter mode inverts the saved Queue/Steer
preference for that submission. The explicit override travels through the
composer intent and server admission callback; it never changes preferences or
becomes replay context. Idle chat, queue editing, IME, Alt and newline handling
retain normal send behavior. Button submission follows the saved preference;
Queue remains the default.
Failed optimistic queue deletions restore through the shared
[queued-message-position policy](../packages/ai/src/queued-message-position.mjs):
next neighbor first, then previous neighbor, then the bounded original slot.
The snapshot captures neighbor IDs before hiding the row, so rollback respects
later reorder and removal operations without restoring an old whole-queue order.
Queue admission captures ready uploaded files through [[apps/web/src/lib/chat-queue.ts]];
editing restores those same files into the existing attachment chips in both
chat and note composers. Local previews and upload-in-progress state never enter
the durable queue.
Sent-message editing uses [[apps/web/src/lib/chat-message-edit.ts]] to restore
the complete message draft, including ready uploaded file parts. Deleting history
or regenerating a response preserves the independent composer text and attachments;
edit validity is derived from the current transcript or queued edit, so a removed
target detaches without clearing its draft and a failed branch restores editability.
Recipe identity stays separate from each composer's mention presentation.
Workspace and note composers retain their distinct recipe, mention, note
context, panel, and focus adapters; they must not reconstruct this commit and
rollback ordering.

### Transcript scrolling

Chat and note transcripts give a sent message response room, and the view follows output only after the reader returns to the bottom.

[[apps/web/src/lib/chat-thread-scroll.ts]] owns the whole policy, measured as
distance from the bottom edge (within 24 px counts as the bottom), with native
scroll anchoring off. When the session sends a message
(`latestSentMessageId`), a spacer of `min(⅔·V, V − 240px)` is added below the
transcript, where `V` is the viewport minus the overlaid composer's clearance,
and the view settles one pixel above the bottom. The reply grows into that
spacer, and content that shrinks beneath the reader (a status row or reconnect
marker leaving) returns its height to the spacer, so the screen stays still;
once the spacer is used up the reply continues below the fold. Wheel, keyboard, touch, and scrollbar input are the only sources of
scroll intent: scrolling down to the bottom turns following on, any other user
scroll turns it off, and scrolling up returns unused spacer. Reaching the exact
bottom clears unused spacer. Hidden spacer is measured against the visible edge
above the composer; pointer and touch presses stop placement motion. Following
includes the final committed reply layout, then ends with the response, so opening
a `Worked` group or tool disclosure in a completed reply expands it downward
without moving its trigger. Content that changes size above the reading
position, including loaded history, keeps the visible row in place. The jump
button appears beyond the spacer plus the bottom threshold, clears the spacer,
eases to the bottom in 260 ms, and resumes following. Each chat restores its
reading distance when reopened in the session and otherwise opens at the bottom,
holding that distance while the transcript fills in until the reader scrolls or
presses inside it.
History loads within 64 px of the start.
[[apps/web/src/components/chat/chat-thread-scroller.tsx]] supplies the React
parts, the search and navigation-rail hooks, and the composer clearance; the
composer frame is measured through the engine's own resize seam.
A
[[apps/web/src/components/chat/chat-reconnect-marker.tsx|reconnect marker]]
below the active reply shows retry progress with a shimmering label (static
under reduced motion), following the
[[assistant-runs#Stream resume#Reply delivery]] contract. Escape in the composer stops a
reply at once, or after ten seconds of work asks "Stop this response?"
([[apps/web/src/components/chat/use-keyboard-stop.tsx]]). The editor invokes this
handler after its edit and picker handling, before ProseMirror consumes Escape;
the parent handler also covers focused composer controls. Reasoning stays open
while it streams, collapses when done, and reads "Thought for" its watched
duration.
The shared `use-chat-turn-presentation.ts` module projects normalized messages
into turn-level render snapshots and materializes one expanded, continuously
timed `Working for N` activity group as soon as an active assistant turn exists.
The group is owned by the logical turn rather than by a synthetic or persisted
assistant message. Its render identity remains stable while the real assistant
message arrives, across the request-to-persisted-run handoff, and when
`Working` becomes `Worked`; those transitions update the existing row without
removing, reparenting, or remounting it. A temporary idle transport status does
not end the visual run before meaningful assistant output arrives, including
when an empty persisted assistant shell or reasoning placeholder lands during
the handoff.
Empty assistant messages create no scroll row, the work group reserves no
answer spacing, and its automatic `Working` to `Worked` transition closes
details without a height animation. The ordinary turn gap appears only when a
final answer actually renders.
A fresh chat also retains its draft composer identifier through first
persistence so the keyed chat page is not remounted during the route replace;
only an explicit New chat action allocates the next draft identifier.
[[apps/web/src/lib/assistant-turn-sequence.ts]]
uses the OpenAI Responses text-part `providerMetadata.openai.phase` contract to
keep commentary, reasoning, and tool calls in their original source order while
separating `final_answer` text from agent activity. Commentary, reasoning, and
tool calls append inside that single open group. Each incoming message snapshot
replaces that message’s activity once it covers at least the previously observed
parts, so inserted parts cannot leave duplicate rows at their old positions.
Shorter hydration snapshots and temporarily absent continuation messages retain
the previously visible activity. When the first final-answer part arrives,
the same group becomes
`Worked`, freezes its timer, and collapses ahead of the still-streaming final
answer. Consecutive
reasoning and tool parts may share an activity subgroup, but an intervening
commentary part always splits them. The separator stays attached directly below
the `Working` or `Worked` row even while its activity is expanded; nested tool
rows do not render their own elapsed durations.
[[apps/web/src/components/chat/message-list.tsx]]
renders that projection; reasoning remains a nested `Thinking` or `Thought`
disclosure and Words renders each text part independently without owning
event ordering, activity grouping, or transport buffering.
Chat message rows do not render a per-message source-count disclosure; source
metadata remains available through the chat summary. Words code fences use
the shared Graneri code renderer: their vertical height is content-driven, their
outer width remains fixed to the message column, and a local control switches
between wrapped lines and horizontal scrolling while locking the rendered frame
to its pre-toggle dimensions. The
outer code frame uses the chat composer radius while its header and body have no
internal separator; the 48-pixel header owns the action row with a 6-pixel
vertical inset, and the body starts after the header without overlapping it.
Header actions use 32-pixel hit areas with 16-pixel
Lucide glyphs and retain a balanced inset from the right edge. Fenced code is
incrementally tokenized by Words' Highlights plugin with the native
`Graneri Light` and `Graneri Dark` Zed themes. Both color schemes are emitted in
one pass and follow the app's selected theme without retokenizing the code.
[[apps/web/src/components/chat/markdown-code-controls.ts]] owns the trusted HTML
hooks and delegated code controls in Words' DOM: copy removes only the parser's
trailing newline, reports success, and cleans up its timers; wrap state stays
local to each fence. [[apps/web/src/components/chat/markdown-stream.tsx]] owns a
native disabled fieldset during streaming so both existing and newly parsed
controls inherit the same state without a DOM synchronization effect. The
static HTML hooks preserve Words' disabled controls for open fences.
The DOM renderer patches streamed lines without a parallel React token tree.
Words is the sole incremental Markdown parser. It omits untrusted raw HTML and
rejects unsafe URL schemes. It does not own chat typography: its base stylesheet
is loaded in the CSS base layer, and the shared Markdown root and note editor use the semantic prose contract in
[apps/web/src/styles/prose.css](../apps/web/src/styles/prose.css), while
[apps/web/src/styles/chat-markdown.css](../apps/web/src/styles/chat-markdown.css)
owns only the Words boundary and chat-specific code presentation. The shared
Markdown renderer also handles expanded `Thinking` and `Thought` summaries in
[[apps/web/src/components/ai-elements/reasoning.tsx]], preserving their muted
color and bounded scroll area while parsing streamed and completed Markdown.
The shared
contract applies the Graneri 14-pixel type scale,
1.625 line height, compact heading ratios, paragraph rhythm, list indentation,
blockquote rail, and inline-code treatment. Its final top-level Markdown block
always has zero bottom margin so element-specific prose rhythm cannot leak into
the message-to-actions gap.
Active streamed text has one display cadence: [[apps/web/src/lib/frame-budgeted-chat-transport.ts]]
releases transport chunks on animation frames, React consumes those updates
without an additional time throttle. [[apps/web/src/lib/chat-text-presentation.ts]]
coalesces live text snapshots to the latest value per frame, with no character
reveal backlog, and flushes completion immediately. [[apps/web/src/components/chat/markdown-stream.tsx]]
enables Words' 180-millisecond text entrance animation while streaming is active.
The animation stylesheet is loaded once by
[apps/web/src/index.css](../apps/web/src/index.css) and the shared reduced-motion
preference collapses its duration. Completed and static Markdown use the same
renderer without animated text wrappers.
Ask AI and note discussions also share
[[apps/web/src/components/chat/message-actions.tsx]]. Assistant content and user
bubbles both use the same compact 4-pixel external actions offset. The user
bubble's internal padding intentionally remains part of its larger text-to-actions
distance, while unboxed assistant prose stays closer to its controls. Every
action uses the same 2-pixel control gap, icon button, and tooltip contract.
Surface-owned actions such as `Create note` and `Add to note` plug into that
shared row rather than recreating its layout.
Note-scoped discussion ownership is layered on top of the shared renderer
interaction session by `use-note-discussion-session.ts`. It owns draft/stored
chat identity, note chat list/session/run snapshots, cursor-paginated messages, selector
grouping, title/loading derivation, and the same required five-field chat
settings snapshot used by workspace chat. The note surface exposes model,
reasoning, and speed controls while retaining the note chat's mode and web-search
values in every request. The note composer owns only editor, attachment,
transcript, focus, and panel-presentation adapters; it must not reproduce
discussion identity, settings ownership, or query orchestration.
[[apps/web/src/components/note/note-composer-footer-ui.tsx]] owns the shared
footer layout tokens and the inline composer's focused attachment, editor, and
action rows, keeping those render branches out of the note session adapter.
[[apps/web/src/components/note/use-note-panel-height.ts]] owns height restoration
and persistence for inline and floating panels, scoped by note and viewport.
Workspace chat navigation commits the destination route immediately and lets the
destination's cursor-paginated subscription load its first bounded page. The workspace composer derives its
placeholder from the stored chat identity before hydrated messages arrive, so a
known chat shows follow-up copy from its first destination render while a true
draft chat keeps the general prompt.

## Workspace chat project selection

One renderer hook keeps cloud project identity stable across draft creation, stored-chat navigation, and explicit reassignment.

[[apps/web/src/hooks/use-chat-project.ts]] separates the nullable project
relationship from remembered chat settings. A draft workspace chat starts
without a project, the selected project travels with the accepted request, and
a stored chat's persisted `projectId` wins when that chat is opened again.
[[apps/web/src/components/ai-elements/composer-project-picker.tsx]] supplies the
shared searchable selector used by chat and automation composers. The active
chip renders the project's configured icon and color, while the generic picker
entry uses a neutral closed-folder icon. Desktop-local folder selection remains
a separate database-labelled option because it grants a process-local
capability rather than cloud resource ownership.

## Project appearance

One persisted project icon value represents either a preset symbol or a Unicode emoji, and the project color is stored separately.

[[convex/projectIcon.ts]] owns the preset names, the `emoji:` value contract, and
single-grapheme validation. [[convex/projectAppearance.ts]] exposes the stored
string validator, while [[convex/projects.ts]] validates every identity update
before saving. [[apps/web/src/components/projects/project-icon-options.ts]]
owns the preset icon and color choices, while
[[apps/web/src/components/projects/project-icon.tsx]] renders icons and emoji
in every project surface. The
[[apps/web/src/components/projects/project-appearance-picker.tsx]] offers the
symbol choice and searchable preset icons in the shared rename editor. The
picker's frequently used icon and color pairs are counted in browser storage by
[[apps/web/src/components/projects/project-appearance-usage.ts]]. The searchable
emoji catalog in
[[apps/web/src/components/emoji-picker/emoji-picker.tsx]] is shared with comment
composers and loads only after an emoji picker is opened through
[[apps/web/src/components/emoji-picker/emoji-picker-entry.tsx]]. The
emoji picker keeps each frequently used skin-tone variant fixed while the
active tone changes; [emoji-picker-react patch](../patches/emoji-picker-react@4.22.2.patch)
enforces that rendering behavior. Appearance
changes preview in the sidebar until the identity editor commits or cancels.
