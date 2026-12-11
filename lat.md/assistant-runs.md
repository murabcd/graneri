# Assistant Runs

Assistant modules share model preparation, execution, durable lifecycle, streaming, persistence, human input, and queue behavior across producers.

- [[connected-apps]] assembles provider tools and credentials.
- [[desktop-ai]] owns the desktop-local tool exception.
- [[convex/assistantRunStateMachine.ts]]
- [[convex/assistantRunHumanDecisionResolution.ts]]
- [[convex/assistantRunActivity.ts]]
- [[apps/web/server/chat-accepted-turn-transaction.ts]]
- [producer-neutral execution](../packages/ai/src/hosted-chat-execution.mjs)

## Shared AI package

The shared package exposes explicit interfaces, keeps Convex implementation details behind adapters, and centralizes hosted chat preparation.

This is shared AI runtime code. It must not import Convex server modules or
`convex/*.ts`; server-only behavior must enter through adapters or Convex
client/action boundaries. Imports from `convex/_generated` are allowed only for
typed client function references and generated data-model types, not server
implementation coupling. The package is consumed through the explicit
`@workspace/ai/*` exports declared in `packages/ai/package.json`; applications,
Convex functions, and consumer-owned tests must not reach into
`packages/ai/src`. AI runtime tests live with the package and may exercise its
private modules directly, while integration tests stay with their consuming
application or Convex surface. Hosted chat helpers own shared run-plan assembly,
prompt construction, active-turn input preparation, branch preparation,
tool-loop setup, message persistence payloads, and active-stream persistence
behavior; the hosted web route provides Convex reads and writes, request
transport, and desktop-local tool declarations through small adapter callbacks.

Local runtime verification after shared AI changes requires a full Vite process
restart. [[apps/web/vite.config.ts]] loads the hosted route through
[[apps/web/server/hosted-api-plugin.ts]] as part of its configuration, while
Node caches the external `@workspace/ai` modules. Renderer HMR, a Vite config
reload, and restarting Electron do not refresh those modules. Both web and
development desktop chat requests use this hosted API process.

## Tool discovery

Tool availability is derived from runtime executability, authorization, connected capability scope, and explicit chat settings rather than user-message keyword classification.

Graneri-owned implicit tools declare a non-empty model-facing description,
bounded parameter schema, authority policy, and OpenAI deferred-loading metadata.
Connected capabilities additionally use provider namespaces from the canonical
capability registry. Both hosted-web and durable Convex producers assemble every
eligible tool before generation and add OpenAI Tool Search whenever any deferred
tool is present; the model decides which deferred definition to load and whether
to call it. Graneri does not force artifact, image, chart, automation, or
connected-app calls from prompt text. Explicit Web mode remains an immediate
provider tool, while Plan-mode and run-control tools remain immediate protocol
controls supplied only by their owning runtime state.

## Run preparation

One route-facing interface owns follow-up coupling, branch resolution, context compaction, final message tails, and validation.

The route-facing hosted Assistant Run interface exposes intention-level preparation:
`createHostedChatTurnInput` couples the durable Follow-up adapter to its turn
controller, while `prepareHostedAssistantRunInput` owns branch resolution,
rolling context compaction, final Stored UI Message tail assembly, and AI SDK
message validation. Callers must not independently reconstruct either sequence
from private leaf modules.

## Producer-neutral execution

One execution module owns agent construction, streaming, rich message reconstruction, approvals, delivery, and outcomes.

The producer-neutral assistant execution module owns AI SDK agent construction,
stream creation, rich-message reconstruction, explicit streamed or consumed
delivery, tool-approval outcome detection, and completed/aborted outcome
classification. Convex imports this runtime-neutral module through
`@workspace/ai/hosted-assistant-execution`; it must not import the broader
hosted-turn interface because that graph includes web and desktop-local tool
implementations. Stored UI Message validation belongs to the UI message codec.

Agent construction enables the Responses adapter's `passThroughUnsupportedFiles`
option for the document media types accepted by Graneri's file-input contract.
This preserves DOCX and other non-PDF document inputs when the SDK downloads
storage URLs into inline bytes. [[convex/assistantRuns.ts]] exposes a safe latest-run
failure message to both renderer chat surfaces; retry and history branching retire
that failure instead of leaving the UI silently idle.

## Stored message context

One projection defines consequential stored message content for interactive runs, automations, and compaction.

The Stored UI Message context projection is separately canonical: interactive
and automated Assistant Runs preserve text and stable completed-tool outcomes
through `stored-ui-message-context`, and rolling compaction renders the same
consequential content policy. Ephemeral parts and historical file references do
not cross that model-context boundary.
Web and Convex remain producer adapters: web owns desktop-local tool streaming
and HTTP delivery, while Convex owns liveness checks, durable snapshot cadence,
scheduling, and transactional finalization.

## Assistant generation context

Every new assistant generation receives one projection of prior UI messages that rebuilds local content while preserving provider-owned receipts and their reasoning dependencies.

[assistant-generation-context.mjs](../packages/ai/src/assistant-generation-context.mjs) is the canonical boundary
projection for ordinary turns, queued replay, steer replacement, and resumed
human decisions. It removes OpenAI `itemId` values from regenerated text and
locally executed tool metadata. Provider-executed tool parts retain their distinct
call and result item ids, and reasoning parts retain their item ids: hosted tool
receipts depend on that original reasoning item. Removing either identity can
produce duplicate search items or an invalid missing-reasoning reference at the
Responses API boundary. Visible text, reasoning summaries, encrypted reasoning,
stable tool call ids, tool inputs and outputs, phases, and all other provider
metadata remain intact. The [tool-search continuation regression](../packages/ai/tests/tool-search-continuation.test.ts)
checks persisted receipts through the installed SDK's actual request serializer.
Hosted preparation applies the projection
before validating a new turn, and Convex applies the same contract when a
durable job is created or its assistant message generation changes. Workflow
checkpoints inside one uninterrupted assistant generation deliberately retain
their live provider item references for the next model/tool step.

## Active stream transport

Turn input buffering and active-stream transport are separate modules with bounded replay, subscribers, and backpressure.

Turn input buffering is separate from active-stream transport: the hosted turn
input buffer owns pending and consumed steer input and wait-agent activity
notifications, while active-stream sessions own
broadcast, replay, abort, and persistence. Renderer stream pacing must propagate
downstream `ReadableStream` demand instead of draining frames into an already
full consumer queue. The web producer's broadcast also waits for every live
subscriber's positive `desiredSize` before reading or publishing another model
chunk; reconnect catch-up pauses the producer instead of creating a second
unbounded queue. Live reconnect history coalesces adjacent text, reasoning, and
tool-input deltas for the same stream part and keeps a sliding window of 512
coalesced entries or 4 MiB, with at most four simultaneous subscribers. The
newest entry always stays, so a client at the live edge can resume. A position
older than the window is rejected explicitly with 409; it never falls back to
an incomplete protocol stream. The Node SSE writer waits for
`ServerResponse` drain and cancels its subscription when the socket closes; it
must not attach a fast tee consumer that bypasses response pressure.

Broadcast startup claims its source reader before attaching the initial
subscriber. A disposed broadcast cancels that source and returns a closed
downstream stream. A failed broadcast or a rejected initial subscription also
cancels the unused source before rejecting startup. Failure to acquire a source
reader must not allocate a subscriber.

At a local-tool or human-decision pause, the web producer commits only consumed
steering. [[convex/assistantRunGenerationBoundaryState.ts]] validates that
subset against durable acceptances, moves remaining pending input to the live
assistant segment, and restores that segment's tool-call records atomically.
Stop still requires the complete accepted-input boundary. On continuation,
[[convex/assistantRuns.ts]] exposes pending input only for the owned, running web
generation. [The run starter](../packages/ai/src/hosted-chat-run-starter.mjs)
restores those messages and their acceptances before registering the live
session. The route removes their history copies; the next model step receives
them once, after the resolved tool or decision. The input buffer records step
positions relative to all prior steps in the continued assistant message, so
both normal completion and Stop preserve the same transcript order.

Web human-decision continuations retain the current assistant message ID;
Convex job continuations rotate it. These producer contracts are enforced by
[[convex/assistantRunStateMachine.ts]]. Consumed steering can still split a web
response into completed and live assistant segments. The session is attached
before execution starts, including step zero and run-plan publication.

These web and Convex contracts must be rolled out together: the web adapter
requires `listPendingSteerInputs` and subset boundary commits, while the backend
requires web decision continuations to retain their assistant ID. Mixed old/new
versions are incompatible. Drain active web generations before switching both
sides, and roll back both sides together; a web-only or backend-only deployment
does not satisfy this contract.

## Interrupted output preservation

Interrupted assistant output is promoted to history before its durable run or active snapshot can be removed.

[[convex/assistantRunInterruptedMessage.ts]] owns snapshot promotion for Stop,
producer failure, and expiry. It shares [[convex/chatMessagePersistence.ts]]
with ordinary message writes, preserves structured tool and reasoning output
without requiring prose, and keeps an already committed final message
unchanged. Terminal transitions promote output in the same Convex transaction;
failed promotion rolls back cleanup. The saved message records why it ended in
`interruptReason`: a stop the reader requested or superseded is `stopped` and
renders without a label; a failure, orphan cleanup, or expiry renders the
interrupted label unless its inline error already shows. Stop asks the server
to stop before ending the local stream, so the saved text matches what the
reader saw. Hosted orphan recovery saves the snapshot
before requesting final terminalization, so a transient save failure leaves a
retryable stopping run. Steered Stop and the steered generation transition
share one projection,
`projectHostedSteeredGenerationBoundary` in
[the stream lifecycle](../packages/ai/src/hosted-chat-stream-lifecycle.mjs):
completed assistant segments without meaningful content are not persisted, and
only the live segment a continuing generation keeps streaming into is exempt.
Stop additionally persists only steer input with a durable acceptance and
retains its immutable accepted-input boundary.

## Execution cancellation

External execution belongs to one durable run and assistant generation, and ends when that identity is no longer running.

[[convex/assistantRunCancellation.ts]] checks the lightweight generation identity
before execution and every second while work is pending. Both Convex model
steps and hosted MCP proxy actions use its abort signal. Proxy calls carry the
run and generation identity without credentials; the action checks ownership
and workspace before executing. Cancellation releases local waits and aborts
transport work; it does not promise rollback of effects already accepted by an
external service.

## Streaming demand

Stream reconstruction, persistence, and delivery propagate consumer demand through every Graneri-owned queue.

Hosted execution feeds rich-message observation from delivery reads through a
bounded writer, and lifecycle forwarding waits for downstream demand. Consumed
Convex snapshots also block reconstruction while persistence is pending. The
pinned `ai@7.0.137` Bun patch makes the SDK's public `readUIMessageStream` wait for
snapshot demand before cloning state and propagates cancellation to its source.
This preserves the SDK reducer and message contract; no private reducer is
copied into Graneri. Regression tests exercise both blocked persistence and an
unread delivery stream through a real ToolLoopAgent with a mock provider.
This bounds buffered snapshots; it does not claim constant total CPU cost or
remove the SDK's independent internal stream retention.

Renderer frame pacing shares its time and item budget across successive
consumer pulls inside a frame. A full downstream queue pauses delivery without
wasting the remainder of that frame after the consumer resumes. The regression
uses an actual SDK Chat consumer to verify order, final content, and frame count.

## User message persistence

Every normal, replayed, steered, or continued user message enters one ordered accepted-turn transaction and the shared persistence helper.

The hosted accepted-turn transaction first validates active-run policy and the
same-run invariant, then persists local tool output, human decisions, and user
input in protocol order. Normal saves, queued replay accepts, selected queued steer
accepts, and continued-run message appends all enter the shared user-message
persistence helper through a typed Convex persistence port. A producer is chosen
only after those writes succeed. The route keeps HTTP telemetry and response
formatting outside this transaction.

## Hosted stream runtime

The hosted turn executor owns preparation, while one accepted-turn transaction owns validation, persistence, and producer handoff.

The hosted web chat route authenticates the request, parses the complete
client-supplied chat-settings snapshot, and admits the request before delegating to
[[apps/web/server/chat-turn-execution.ts]]. That executor alone claims queued
input, prepares branches and compacted context, resolves connected tools and
local continuations, and passes the runtime four
explicit records: route environment, accepted input, prepared run, and execution
policy. The runtime delegates active-run policy, same-run validation, accepted
local output, decision and user-message persistence, queued acceptance headers,
and exactly-one producer handoff to
[[apps/web/server/chat-accepted-turn-transaction.ts]]. It maps typed transaction
failures through the single [[apps/web/server/chat-turn-route-errors.ts]] seam,
which atomically owns error telemetry, structured logging, accepted-queue
headers, JSON responses, and the empty event-stream reply for accepted turns
whose output does not stream on that response. Typed Convex failures map to
route responses through one rule, `getHostedChatConvexRouteError` in
[the hosted chat runtime](../packages/ai/src/hosted-chat-runtime.mjs), which
returns the route response directly. Every hosted route, in the Vite dev server
and in each deployed `/api/*` function, enters through
[[apps/web/server/hosted-route-response.ts#runHostedRoute]], which checks the
method and applies the same rule to anything a handler throws, so handlers only
catch a Convex failure when they must record it on their own wide event.
The runtime then owns web-producer streaming and finalization.
Reconnect streaming remains transport-only and never reconstructs turn
preparation, acceptance ordering, or producer policy.

## Rolling context compaction

A durable checkpoint compacts bounded history batches without changing saved transcripts and exposes one fenced activity lifecycle.

Long chat context is prepared through a durable rolling compaction checkpoint.
Ordinary input uses that context directly. Editing and regeneration first move
the replaced active suffix into its durable branch, clear the invalidated
checkpoint, and only then prepare the final Assistant Run input from the new
active history. Convex stores the authoritative summary boundary by
message ID and insertion time; the AI layer summarizes oldest-first
batches bounded by both message count and 4 MiB of serialized content and then sends the trusted summary through top-level AI SDK instructions
followed by the exact uncompacted user/assistant tail. Compaction never creates
or stores synthetic system messages, and it never deletes or rewrites saved chat
messages, so the user-visible transcript and future pagination retain complete
history. The shared chat-context policy owns the exact Assistant Run tail,
compaction batch size, and maximum compaction rounds as one coherent model-input
policy. [[convex/chatMessageContent.ts]] selects a contiguous batch using content
metadata before reading chunks; preparation and boundary validation use the same
byte bound, so large messages trigger smaller verified compaction batches. Renderer snapshots and preserved replacement branches own independent
bounds; changing either operational limit must not silently alter compaction.
Automations deliberately use the same exact-tail policy because they assemble
the same checkpoint-backed model context. The checkpoint is private
context-assembly state; renderer code does
not infer compaction from it. When preparation discovers that compaction is
required, preparation first creates one owner-scoped, server-backed activity
through the web adapter, anchored to the triggering message. Ask AI and note
chat subscribe to that same bounded activity record through their shared
message renderer, show a
shimmering `Conversation compacting` activity while its status is `running`,
and replace that label in place with static `Conversation compacted` only when
the final checkpoint and completed activity commit atomically. Each checkpoint
mutation returns the next bounded preparation state, so multi-round compaction
does not reload that state through a separate query. Failed preparation removes
the matching running activity, lifecycle mutations are fenced by activity ID,
and an abandoned running activity expires automatically; a completed activity
remains until the next compaction replaces it or the chat history boundary
changes. Convex stores the checkpoint and its activity lifecycle as one
discriminated per-chat durable state record. `chatContextCompactions` alone owns
its lease, completion, cancellation, reset, and retirement transitions; branch,
automation, and chat-retirement modules use its intention-level helpers instead
of reading that record directly. Checkpoint updates use optimistic boundary
validation and must fail closed if another request changes the checkpoint while
a summary is being generated.

## Replacement branches and forks

Edits preserve replaced history in durable branches, while explicit forks create new immutable chats without changing their sources.

Editing a user message or regenerating an assistant response replaces the active
suffix without destroying it. Convex atomically moves the replaced active rows
into `chatBranches` and `chatBranchMessages`, retains their attachment storage
references, stops superseded run state, and clears the rolling context
compaction checkpoint and its current display activity before the new Assistant
Run input is prepared. Workspace chat and note chat use the same regeneration
session, which owns stop, request preparation, target-preserving regeneration,
and exactly-once preparation cleanup; callers own only presentation and error
display. The renderer reads active
history through cursor-paginated `chatThreads.readPage` metadata pages.
[[apps/web/src/hooks/use-paginated-chat-messages.ts]] subscribes separately to
each authorized `chatThreads.readMessage` body and explicitly offers older pages instead of silently truncating the transcript. Preserved
replacement branches remain durable recovery data. Separately, an assistant
message can be continued in a new immutable chat: Convex copies the bounded
prefix through that answer, records the source chat and message, leaves the
source unchanged, and visibly marks the fork when still-earlier ancestry could
not be copied. Graneri does not expose a switcher for preserved replacement
branches.

## Message content ownership

Saved messages, replacement branches, active snapshots, tool receipts, and events keep small headers while ordered chunks store their complete content.

[[convex/chatContentStorage.ts]] owns reference counts and copy-on-write updates
through `chatContents`. [[convex/chatMessageContent.ts]] owns typed message
hydration and [[convex/chatToolContent.ts]] owns typed tool payload hydration.
[[convex/chatMessagePersistence.ts]] is the canonical message writer. Bodies
contain exact SDK parts and denormalized text, with a 4 MiB serialized payload
limit enforced before writes. Headers retain identity, timestamps, metadata, and
a bounded preview. Branching transfers ownership; forks retain shared content
and attachment references. Updating a shared message creates independent content.
Deleting the last owner schedules one bounded payload cleanup transaction, so
bulk history removal does not hydrate all bodies at once. An unreferenced body
is deleted only when its reference count is still zero.

Bounded snapshot APIs retain their bounded newest-first window, now limited by
both 200 messages and 4 MiB of content; the paginated renderer reads complete
bodies separately. Explicit edit/regeneration targets are fetched independently
when outside that window, so branch preparation still identifies the selected
message. Automated context uses the same byte bound on its exact tail and tells
the model explicitly when earlier uncompacted messages were omitted.
No inline-body compatibility reader or fallback schema remains.

Workflow payload transformations read chunks once before replacing changed chunks.
Full stream replacements avoid hydrating the previous body. These paths leave
transaction headroom for the stream, tool content, and resumable job to checkpoint
atomically; lifecycle events retain tool content instead of writing another copy.

## Producer start

Web and Convex producers use producer-appropriate atomic start operations while sharing reject and supersede policy.

Web-produced assistant run start and active-stream session start share one
runtime helper so local-folder turns choose the same reject/supersede policy,
reuse matching continued runs, terminalize failed starts, and clean up
partially-created stream sessions. Convex-produced starts instead create the
run, snapshot, sanitized job, and scheduled action atomically through one start
operation in [[convex/assistantRunBackground.ts]]: it validates and projects the
job, gates the model, consumes the hosted chat admission reservation, starts
the run, and schedules execution. Hosted callers — the public start mutation
and Convex-producer queued replay acceptance — pass their reservation;
automations pass none.

## Run state machines

State machines own run transitions, queues, snapshots, retries, receipts, producer identity, and single-flight enforcement.

Hosted chat runs are durable Convex lifecycle records.
`assistantRunStateMachine` owns run creation, allowed transitions, ordered
lifecycle events, and mandatory queue/snapshot cleanup; `assistantRuns` exposes
the public Convex function adapters and lifecycle queries. Chat and queue modules
must cross the state-machine seam instead of patching `assistantRuns` rows.
[[convex/assistantRunLifecycle.ts]] is the single owner of the
one-active-run-per-chat rule: it reads the chat's active run (failing closed on
duplicates) and owns the run-ownership check. Run, queue, automation, and chat modules call it
rather than counting non-terminal runs or listing statuses themselves.
`supersedeActiveRunForChat` in the run state machine is the one operation that
stops a chat's active run for a new start, history branch, or chat deletion.
Every unsuccessful ending — fail, finish-stop, supersede, expire — goes through
one helper that keeps the interrupted reply, records the outcome event, deletes
the run-scoped runtime, and pauses the chat's queue (`failed` for failures,
`interrupted` for stops). A stopping run always carries its stop reason; a
missing one is an invariant violation, not a default.
Successful completion also atomically marks the owning active chat with its
unread assistant-completion timestamp. [[convex/chatUnreadState.ts]] owns that
marker, and [[convex/chats.ts]] clears it when the chat is opened. Ask AI history
and Starred render the same chat-owned marker; the active chat suppresses the
indicator immediately while the read mutation settles. Failed, stopped,
superseded, and expired runs never create a new unread marker; archived chats
are not marked by a stale completion.
`assistantQueuedMessageStateMachine` owns follow-up claim, stale-claim recovery,
and terminal cleanup. `assistantQueuedMessageAcceptances` owns selected-row
acceptance: it validates the one claimed row, commits the chat/run transition,
records the exact receipt, and deletes that row only after the commit succeeds.
Public queue functions and chat persistence mutations are adapters to those
owners and must not reproduce their transition rules.
Every run has an explicit `web` or `convex` producer owner. Reconnect may attach
only to `web` producers and must leave a running `convex` producer intact; stop
and terminal transitions remain shared durable state regardless of producer.
Starting a Convex-produced run is one mutation: it supersedes or rejects the
existing run, creates the active rich-message snapshot and sanitized job, and
starts a durable Convex Workflow atomically. Workflow owns the ordered turn
journal and uses its internal Workpool with at most ten concurrently executing
steps. Each retryable action performs exactly one AI SDK model/tool step with a
nine-minute timeout; Convex then checkpoints the complete message parts,
cumulative token usage, outcome, and next step index before Workflow advances.
A logical run may execute at most twenty model/tool steps across steering and
human-input continuations. There is no separate whole-turn watchdog.
The action derives ownership from the run, refreshes connected-app credentials
server-side, and rechecks generation-bound liveness before and after executable
tool side effects. Custom tool calls use durable logical-step receipts: a
completed retry reuses its stored result, changed input fails closed, and an
ambiguous side effect is never executed a second time. Workflow action retries
are explicit and bounded to three attempts with exponential backoff; mutation
steps retain Workflow's exactly-once semantics. The shared start operation owns
job validation, new-generation projection, supported-model validation, and
consumption of the hosted caller's single-use chat admission reservation.
Workflow arguments must never contain a user Convex token.

## Normal hosted producer

Normal hosted turns start durable Convex work and report reactive snapshots, while optional title generation runs after terminalization.

Normal hosted turns use this Convex producer. The web route authenticates and
prepares the canonical branch/context, persists the user input, starts the
durable job, and closes its SSE response; reactive Convex message and run
queries carry the live rich-message snapshot to workspace and note chat UIs.
Completed first turns terminalize before title generation begins, so optional
title work never keeps the composer in its active Stop state. A bounded title
input then flows through a separate retryable read-only Workflow step, and the
title mutation replaces only an untouched default title so a user rename always
wins.

## Resumable jobs

Sanitized jobs and generation fencing make approvals, continuation, action retries, cleanup, and chat retirement durable and safe.

`assistantRunJobs` retains only the sanitized model input, top-level AI SDK
instructions, explicit feature settings, and connection scope needed to resume the same
Convex producer after durable user input. Approval pauses save the assistant
approval message and checkpoint that message into the job. Accepting the
matching response atomically updates the checkpoint, clears the previous
temporary stream/tool rows, creates the next
assistant stream, and starts the continuation Workflow from the cumulative step
index. A previous Workflow may finish an already-running action after steering,
approval, stop, or cancellation, because component cancellation cannot stop an
in-progress action; generation fencing makes every stale snapshot, checkpoint,
tool receipt, completion, and failure harmless. Workflow completion performs
generation-bound failure handling and removes its component journal. Terminal
run cleanup and chat retirement must delete the job row and tool execution
receipts; access tokens and connected-app credentials must never enter them.
The job row stays small because every step checkpoint rewrites its `execution`:
the sanitized messages and the top-level instructions live in chunked payloads
(`messages` and `instructions` references), and only the generation context
read in [[convex/assistantRunJobState.ts]] assembles them.

## Generated artifacts

Convex-owned turns save immutable generated and edited artifacts directly to Convex File Storage.

Image generation and the validated DOCX, PDF, XLSX, and PPTX authoring path
return the same storage-backed artifact result shape, so those files do not
depend on the lifetime of the hosted HTTP request. [[artifact-authoring]] owns
the durable worker, validation, editing, and multi-output boundary.

## Convex steering

Steering atomically checkpoints interrupted output, appends accepted input, rotates the stream, and schedules continued generation.

Steering a Convex-owned turn atomically checkpoints any interrupted assistant
message into both chat history and the resumable job, appends the accepted user
message batch, rotates the assistant message id and active stream, and schedules
the next generation. Every action checkpoint is scoped to that message id so a
stale action cannot overwrite or fail the continued generation.

## Active snapshots

Temporary stream and tool snapshots update atomically and disappear when their owning run reaches a terminal state.

Together they enforce stop/failure/completion history and the
one-active-run-per-chat invariant. `chatActiveStreams` holds a small header with
a `hasContent` marker while active `chatToolCalls` stores the auditable tool
lifecycle. Text and message parts are coalesced into one atomic snapshot update
so reactive clients never observe a split producer checkpoint. The stream body
layout and its update cost are described in the incremental stream protocol
section below. Both tables are temporary render snapshots scoped to a run;
terminal runs must leave no stream or active tool snapshots behind. These
records do not move desktop-local tool execution out of the
renderer/local-server bridge.

### Incremental stream protocol

Text-only stream flushes cost O(delta): they append to the last payload chunk and never rewrite the reply.

[[convex/assistantRunStreamState.ts]] stores each stream body as three owned
`chatContents` payloads: denormalized text, a parts snapshot, and a parts tail.
Text and tail are append-only; `appendChatPayload` in
[[convex/chatPayloads.ts]] reads and rewrites only the last chunk, so a flush is
bounded by its delta plus one chunk. The snapshot is rewritten only on a
structural change, which also resets the tail. Readers rebuild the latest parts
by appending the tail to the snapshot's last text or reasoning part
(`appendablePartIndex`). Producer flushes go through `appendAssistantRunStream`;
step checkpoints and generation boundaries replace the whole snapshot through
`replaceAssistantRunStream` or `createAssistantRunStream`.

Both producers diff each flush against what they last persisted, using
`createActiveStreamPartsUpdate` from
[active-stream-parts-delta.mjs](../packages/ai/src/active-stream-parts-delta.mjs):
the web persister in
[hosted-chat-active-stream.mjs](../packages/ai/src/hosted-chat-active-stream.mjs)
and the Convex step action in [[convex/assistantRunActions.ts]] through
`persistSnapshot`. A flush sends `partsTextAppend` when only the last text or
reasoning part grew by a suffix, nothing when the parts are unchanged, and full
`partsJson` otherwise. The Convex producer also replaces the snapshot when its
denormalized text no longer extends the saved text, and on its first flush of a
step. A web generation transition clears the web baseline, so the next flush is
a full replacement. An append whose index differs from the saved
`appendablePartIndex` is rejected (see Fail-closed snapshot writes). Streaming
tool input still sends full parts.

Reactive readers of a live snapshot still receive the whole reply on every
flush, so the renderer avoids that subscription when it already has the reply.
`useRendererChatSession` reports the active reply that its own live stream
renders with visible text, and
[[apps/web/src/hooks/use-paginated-chat-messages.ts]] skips that message's
`chatThreads.readMessage` body until the stream ends. A reply without visible
live text, such as one whose replay was refused, keeps the snapshot as its
fallback. While any other body is loading, the hook reports `isSyncingBodies`
and the session does not let that incomplete saved list replace rendered
messages, so resubscribing at stream end cannot drop the reply. Convex-produced
replies have no live stream and still read the full snapshot.

## Run activity projection

One bounded plan projection connects model progress to the active composer without turning transient UI into the source of truth.

Both hosted producers expose the same `update_plan` runtime tool. The shared AI
package validates a plan as two to twelve ordered steps with exactly one active
step unless all work is complete. [[convex/assistantRunActivity.ts]] revalidates
that contract at the persistence boundary, updates the single
`assistantRunActivities` row for the active run, and appends the same plan as a
durable `plan.updated` event in one mutation. Chat and note renderers subscribe
to the active projection and show a compact progress badge above the composer;
hover or keyboard focus reveals completed, active, and pending steps. The plan
does not appear in the transcript. Terminalization deletes the active
projection while preserving the event journal for replay and diagnosis.

## Run event timeline

Append-only typed events preserve lifecycle and tool details without duplicating high-frequency streamed text.

`assistantRunEvents` is the durable ordered timeline for a run. It records typed
events such as run start/stop/fail/complete, tool lifecycle changes, completed
assistant messages, and human-input requests. Events are append-only per run and
queried by `runId` plus `eventIndex`. Tool lifecycle events must be
self-contained for replay/debugging: their retained content references preserve
serialized inputs and outputs after temporary tool snapshots are removed.
`readEventToolContent` authorizes the run and reads one event body independently;
the event timeline query returns metadata only. Tool snapshot updates copy shared
content, so an earlier event cannot change when a tool input or result changes.
[[convex/assistantRunEvents.ts]] owns event payload retention and batched release.
Execution receipts also reference content, preserving exact retry results without
putting large inputs or outputs in status rows. High-frequency streamed text belongs in the active
stream snapshot during the run and in the saved assistant message after
completion; it should not be duplicated as per-token event rows.

## Fail-closed snapshot writes

A missing, mismatched, or terminal active snapshot is producer divergence and must fail the run visibly.

Active stream snapshot writes are fail-closed runtime state. Appending text or
tool lifecycle updates to a missing snapshot, wrong run, or non-running run is a
producer/state divergence and must surface as a stream failure that terminalizes
the run; it must not silently drop output. A parts text append that does not
target the saved last text or reasoning part is the same divergence.

## Finalization

Client stream success requires completed durable finalization, while a Convex start response only acknowledges durable handoff.

A web-produced client stream must not close as successful until completed-run
finalization has saved the assistant message, closed temporary stream/tool
snapshots, and terminalized the `assistantRuns` record. Finalization failures
are request failures, not background cleanup. A failed finalization attempt
must leave the same terminalization pending so a later flush can retry; it must
not poison the finalization queue with a permanently rejected in-flight
promise. A Convex-produced route response is only a durable-start handoff and
may close while the scheduled action continues.

## Reconnect recovery

Reconnect and stop terminalize abandoned web producers without disturbing durable Convex, waiting-for-user, or pending desktop-local runs.

Reconnect recovery follows the same no-leftover rule for `web` producers: when
a reconnect finds a running web run without a live in-process stream producer,
the route must mark the run stopping, attempt to save/delete the active stream
snapshot, and terminalize the run in a `finally` path. A `convex` producer is
already durable and must not be failed merely because no web process owns it. A
`waiting_for_user` run intentionally has no live stream producer and must remain
pending across reloads; both the renderer and reconnect route skip stream
attachment for that state. A web run with a bound local capability and pending
local tool calls is also intentionally detached while Electron executes or
recovers those calls; reconnect must leave that durable run and its snapshots
intact. The renderer and the reconnect route share one predicate for that state,
`awaitsDesktopLocalTools` in [[apps/web/src/lib/local-capability-run-state.ts]],
so a run with pending calls but no bound session is reconciled rather than left
for a recovery that cannot resolve it. The live tool handler, the automatic
continuation, and recovery likewise deliver an output only under
`awaitsLocalToolCall`: the run is `running` or `waiting_for_user` and still
pends that exact call. The automatic continuation body is held per local tool
resolution, separate from the latest send's context, so a steer or new turn sent
while a tool executes cannot retarget its continuation. Snapshot cleanup failures may still surface to the
caller, but they must not leave the run blocking future queue drain or chat
sends. Manual stop and orphan recovery are one operation,
`stopHostedAssistantRun` in
[the run stop module](../packages/ai/src/hosted-chat-run-stop.mjs): record
durable stop intent, seal and project the live session when this process still
holds it, then call `assistantRuns.finishStoppedAssistantRun`, which commits the
sealed generation boundary (when one exists) and finishes the stop in one
transaction. A failed step leaves the run `stopping` so the next stop or
reconnect resumes it. The live session's lifecycle is one explicit state in
[the active stream module](../packages/ai/src/hosted-chat-active-stream.mjs):
`live`, `stopping` (attempt `sealing` or `failed`, plus the prepared boundary),
or `disposed`. Steering never reopens once `live` ends, and a reservation taken
before the stop can attach only until the boundary is prepared. A newer session
for the same chat disposes a retained session whose stop already failed, while a
stop still sealing commits and disposes its own. The active-stream persister is
likewise `open`, `closing`, `failed`, or `discarded`: after a lost write it
buffers nothing more and every flush reports that error. A stop on a failed
persister still commits: the failure is logged as
`stream.stop_persistence_failed`, and `finishStoppedAssistantRun` interrupts the
reply from its last persisted snapshot instead of leaving the run `stopping`
until expiry.
Snapshots remain the live render surface; historical inspection, future missed
event replay, and debugging should use run events plus saved messages rather
than preserved snapshot rows.

## Stream resume

HTTP stream resume applies only to a live web producer; Convex producers resume through durable jobs and reactive snapshots.

AI SDK HTTP stream resume applies only to `web` producers and must attach to a
non-terminal `assistantRuns` record plus its live in-process producer. It must
not infer lifecycle from partial stream text. If Convex has an attachable web
run but the current process has no matching producer, the run fails and
temporary snapshots are cleaned up rather than returning a synthetic stream.
Convex producers resume through their durable job and reactive snapshot instead
of HTTP SSE attachment. Resume request preparation must fail when required
workspace or authentication state is unavailable; it must not fall back to the
normal chat send endpoint.

### Resume cursor

A dropped web stream reconnects from the exact position the renderer delivered, so the AI SDK keeps reading one uninterrupted stream.

[hosted-chat-stream-resume.mjs](../packages/ai/src/hosted-chat-stream-resume.mjs)
owns the protocol both sides share: the delta coalescing rule, the cursor
(coalesced entry count plus the string length seen of the last delta), the
transient `data-hosted-stream` identity chunk, and the resume query parameters.
Every hosted SSE response, the send POST and the reconnect GET, starts with the
identity of the broadcast it serves.

[[apps/web/src/lib/resumable-chat-transport.ts]] strips that chunk, advances the
cursor over every delivered chunk, and on a network error reconnects with the
cursor. Network errors include fetch TypeErrors, any failure while the browser
is offline, and a reconnect that has no response headers within 60 seconds.
Network failures and 408, 425, 429, and 5xx responses retry with capped
exponential backoff (300 ms growing 1.5x to 5 s, 12 attempts), honouring
`Retry-After`. The reconnect route replays only the chunks after the cursor,
splitting a partially seen delta. A cursor for a different broadcast, a failed
broadcast, or a run without a live producer gets 204, which ends the client
stream cleanly so persisted messages take over. A trimmed or impossible position
gets 409. Abort and non-network errors are never retried. Resumes the SDK starts
itself, after a reload, carry no cursor and are full replays
(`resumeStreamIsReplay`).

### Reply delivery

A reply cut off from the client shows retry progress, then waits for its persisted result, never an error while the run continues.

The transport reports chat-scoped retry progress; both chat surfaces show
`Reconnecting N/12`, or `Server is busy, reconnecting N/12` after a 429 or 503,
below the active reply. Progress clears only when the reattached stream
delivers its matching identity, and on completion, 204, Stop, or a terminal
error; a healthy reload replay shows none. When the retry budget is spent, the
transport raises `ChatStreamUnavailableError`.
[[apps/web/src/hooks/use-chat-reply-delivery.ts]] hides that error while the run
is still active and shows `Reconnecting…` without a count; the same line shows
while a Convex-produced reply's sync connection is down. When
the run ends, its persisted reply or run error replaces the stream failure.
After ten minutes of waiting the reply shows "Message delivery timed out.
Please try again." A failure shows in a footer under the latest message: one
readable reason and a Retry icon, or "Failed to send" under a user message
that failed with no readable reason. Retry regenerates a partial or failed
reply in place, or re-sends the last user message when no reply exists. A
request whose acceptance never arrived is retried as itself: the chat client
records every request kind that can fail (submit, regenerate, resend, human
decision, local tool continuation) as one `ChatTurnRequest` union in
[[apps/web/src/hooks/use-workspace-chat-client.ts]], scoped to the chat, and
Retry repeats the latest one. A tool approval or question answer whose
continuation fails restores the transcript with that decision pending, so its
card shows again; [[apps/web/src/hooks/use-chat-human-decision-submission.ts]]
owns that rollback and fences a second submission until the run moves past the
decision.
[[apps/web/src/lib/chat-error-message.ts]] maps raw JSON, transport failures,
and empty messages to "Something went wrong. Please try again.", and the hosted
route never returns internal error text. A reopened chat whose last user
message has no reply and no active run shows the same error with Retry.

## Chat settings and planning mode

One required chat-owned settings snapshot controls every turn while account-scoped last-used settings seed new draft composers.

The shared [chat-settings contract](../packages/ai/src/chat-settings.mjs) groups
mode, web search, model, reasoning effort, and service tier.

The shared [model catalog](../packages/ai/src/models.mjs) offers GPT-6 Astra,
GPT-6 Sol, and GPT-6 Luna in that order, with Sol as the chat default. Storage
and settings writes accept only the current catalog, and automations store a
validated model ID. Chat forks use the same settings projection.
The workspace pins `ai@7.0.137`, `@ai-sdk/react@4.0.140`, and
`@ai-sdk/openai@4.0.91`; the provider supports GPT-6 reasoning and priority processing.
Requests to disable Astra reasoning normalize to low reasoning.

Template-based note generation in [[apps/web/server/apply-template-handler.ts]]
and project description generation in
[[apps/web/server/generate-project-description-handler.ts]] use GPT-6 Luna with
reasoning disabled. Note enhancement in [[apps/web/server/enhance-note-handler.ts]]
uses GPT-6 Sol with reasoning disabled. These background roles have separate
model constants in the shared model catalog. No background role defaults to
Astra; chats, note discussions, and automation execution use their selected model.

New drafts start
from the account-scoped last-used settings in [[convex/chatPreferences.ts]],
which returns `DEFAULT_CHAT_SETTINGS` before the account has selected anything.
Every control change replaces those next-chat defaults.
[[apps/web/src/hooks/use-chat-settings.ts]] still treats a stored chat as the
authority for its own settings. The first accepted user message persists the
complete snapshot atomically with chat creation. Opening a stored chat restores
its required fields, subsequent control changes atomically replace both that
chat's snapshot and the account's next-chat defaults, and a fork copies the
source snapshot to the new chat. Assistant-message persistence never changes
it. There are no optional-field or browser-storage fallbacks for stored chat
settings.

Note discussions share the remembered model, reasoning effort, and service tier
but have a narrower capability boundary: their persisted and request snapshots
always use default mode with web search disabled. Changing a visible note-chat
setting updates those three account defaults without replacing the hidden Plan
or Web choices last selected in Ask AI. This keeps new note discussions
convenient while preventing unavailable controls from silently changing either
surface.

The footer controls remain owned by
[[apps/web/src/components/chat/chat-composer-options.tsx]]. Selecting planning
mode adds a Lightbulb-labelled `Plan` control to the composer footer; hovering
the control replaces the Lightbulb with a close affordance, and activating it
returns only that chat or draft to default mode. All five settings travel with
normal and durable queued requests, so replay and steering cannot silently
change the selected runtime configuration.

The shared hosted runtime converts planning mode into trusted instructions
before either producer starts. Planning mode explores relevant context, asks
focused questions through `request_user_input` only when missing decisions
would materially change the plan, returns an ordered plan, and avoids mutation
until the user asks to proceed. Default mode receives neither the planning
instructions nor the structured questionnaire tool; it proceeds from available
context and reasonable assumptions. Background runs persist the canonical chat
mode alongside the already-resolved instruction set so retries reconstruct the
same capability surface instead of inferring behavior from prompt text.

## Chat project scope

One required nullable project relationship makes a cloud project the durable container for a workspace chat without conflating it with runtime settings or desktop-local access.

Workspace chats persist `projectId` independently from the five-field chat
settings snapshot. A new draft begins with no project, a stored chat remains
authoritative for its own project, the first accepted turn persists the draft
selection atomically with chat creation, later changes enter through the
project-scoped chat mutation, and forks copy the source relationship.
[[apps/web/src/hooks/use-chat-project.ts]] owns the renderer selection lifecycle,
while [[convex/chatProjectState.ts]] validates that both the chat and selected
project belong to the authenticated workspace.

Chats without an attached project can search the owner’s active notes throughout
the current workspace without mentioning or attaching notes first. An attached
project narrows this scope to that project’s notes, without injecting every note
into every prompt. The assistant receives bounded `search_notes`
and `get_note` tools from
[note-tools.mjs](../packages/ai/src/note-tools.mjs); the Convex
executors in [[convex/chatNotes.ts]] derive scope from the persisted chat,
enforce workspace ownership again, and return requested note content with its
containing project's ID, name, and description (or `null` when unassigned).
[[convex/projects.ts]] provides the same database-derived project context for the
selected chat project; mentioned-note context includes each note's identity and
project too. Project metadata is context data, not a request to preload all notes.

[[apps/web/src/lib/chat-note-references.ts]] derives read-note references from
successful persisted `get_note` results, retaining project context for the card's
project-name subtitle (or "No project" when unassigned). Search matches stay in activity details;
read notes appear beside the answer and in the summary's sources, deduplicated by
note ID. [[apps/web/src/components/chat/chat-note-reference.tsx]] gives mentions
and discovered notes the same preview action; the card's redirect control uses
[[apps/web/src/lib/app-navigation.ts]] to open the full note page through the app's
history navigation. The summary sheet opens a note tab
from its ID and title without requiring picker membership, reuses existing tabs,
and loads the current authorized note lazily. Deleted or archived notes show an
unavailable state. Images retain their dialog, and other artifact viewers remain
outside this note-preview contract.
Search uses the title and body keyword indexes; the tool directs the model to
retry shorter queries, synonyms, or language variants when an exact query misses.
The same canonical tools and result contracts serve hosted and desktop runs.
Missing or archived chats grant no note access, and archived notes, other owners,
and other workspaces remain excluded. Search results and reads are bounded; long
reads return an explicit continuation
offset so the model can retrieve the rest without mistaking a clipped excerpt
for the complete note.
Project scope is available to normal, queued, steered, and background turns.
It does not include or persist a desktop filesystem path: the local-folder
capability remains an independent Electron-owned source and cannot enter a
durable queue.

## Human decisions

Questions and tool approvals persist typed pending decisions and resume the same run through atomic validation.

Human-blocking assistant work uses `waiting_for_user` plus a typed
`pendingDecision` on the run. Producers must resume the same run after the
decision instead of creating a second active run. Normal duplicate sends must
reject before persisting a new user message when a chat already has a
non-terminal run; clients must queue follow-ups against the active run.
Plan-mode clarification uses the producer-neutral `request_user_input` tool. It
asks one to three focused single-select questions. Independent multi-choice
decisions are expressed as a sequence of Yes/No questions, matching the native
single-select questionnaire contract. Tool
approvals remain available in either mode because authorization is an execution
requirement rather than planning clarification. The shared Human Decision bar
presents questionnaires and approvals through one interface in chat and note
composers. Question options include a compact label and concise secondary
description. Each question offers two or three mutually exclusive choices; the
producer puts its recommended choice first and suffixes that label with
`(Recommended)`, which the renderer presents as a badge. Every question also
includes a free-form `Other` path.
The write-in field uses the stable `Something else...` placeholder rather than
model-generated copy.
The questionnaire takes focus when it appears so its keyboard contract is
available even when the composer previously held focus. Clicks and their
displayed `1`–`3` shortcuts acknowledge the choice, then advance or submit
directly. Arrow keys highlight choices or move between questions, and `Enter`
confirms the highlighted choice or a focused free-form answer. `Skip` advances
without selecting an option, while `Escape` and the close action dismiss the
unresolved questionnaire. Multi-step answers are serialized as quoted
questions followed by their selected and free-form values. Both producers
persist the exact assistant message id, tool call id, ordered prompts, and
option labels and descriptions as a `user_question` decision. Accepting the
direct durable answer enters `assistantRunHumanDecisionResolution`, the single
transaction for both human decision variants. It verifies the stored request,
converts the pending question tool part in that assistant message to
`output-available` with the structured answer, records `input.resolved`, rotates
the assistant message generation, cleans the previous generation snapshots,
and resumes the same producer. Questionnaire answers never create
synthetic user messages; a normal user message cannot resolve a pending
questionnaire or bypass a pending tool approval. The renderer dismisses a
questionnaire as soon as its local tool output is recorded, then restores the
same pending card if continuation fails before the durable decision resolves.
Tool approval uses the AI SDK v7 `toolApproval` protocol rather than
tool-specific confirmation payloads or synthetic user messages. The first
stream persists the assistant message in `approval-requested` state and moves the run to
`waiting_for_user` with a `tool_approval` decision. The response mutation
delegates to the same resolution transaction, which must atomically verify the
approval id, assistant message id, tool call id, and tool name, persist the
`approval-responded` message, update the durable background job when present,
consume admission, clean the previous generation, and resume that same run
before a replacement stream starts. `assistantRunStateMachine` owns the
producer-neutral decision-resolution state transition; the Human Decision
Resolution module owns its ordered persistence and producer-restart protocol
for both variants. `input.requested` journals the full typed decision
and `input.resolved` journals the exact approval result or questionnaire answer.
The decision row does not duplicate tool input: the stored assistant
message and tool-call journal remain its durable owners.
The [tool-authority module](../packages/ai/src/ai-tool-authority.mjs) is the
single owner of approval classification and AI SDK approval configuration.
Every Graneri-owned tool definition declares whether approval is required;
write-capable automation tools require it, while read-only and generative
artifacts are classified explicitly. Approval presentation remains distinct
from the questionnaire: it shows the access category, permission question,
authority consequence, and stored tool input, with explicit deny and one-time
approval actions. Runtime code must not infer approval from a tool name or
maintain a second approval registry.
Human Decision chat input must never collect passwords, tokens, credentials, or
other secrets. Secret entry requires a separate encrypted credential boundary;
until that boundary exists, the question contract rejects that use explicitly.
`startAssistantRun` only supports reject or explicit supersede policies;
it must never return an existing active run as a fallback. Assistant runs are
created directly as `running`; queued work is represented by
`assistantQueuedMessages`, not by a queued assistant-run status. Queries that
attach to or report the active run must fail closed if more than one
non-terminal run exists for a chat, because choosing a winner would hide a
broken single-flight invariant. Regenerate is the explicit supersede path. Stop requests
name the exact run they mean and are idempotent at the HTTP boundary: when no
attachable run exists, or the attachable run is a different one, there is
nothing of that request left to stop, so the route returns success without
touching any run (see [[assistant-runs#Renderer interaction ownership#Exact-run Stop]]).
A Stop that crosses consumed steer input prepares one immutable assistant/user
generation-boundary snapshot and retains its hosted session until
`assistantRuns.finishStoppedAssistantRun` commits that exact snapshot together
with the stopped transition. A transient failure leaves the run in `stopping`
with the same snapshot available for retry; only a successful finish may dispose
the session.

## Durable follow-up queue

Queued messages contain canonical bounded input and replay context without credentials, duplicate identity, or local filesystem paths.

Follow-up queueing is durable run state, not UI-local buffering.
`assistantQueuedMessages` stores queued user messages and durable request
context scoped to the active run. It may persist the strict opaque local
capability descriptor, but never an Electron path or renderer-owned folder
record. Follow-ups retain that descriptor so queued replay and steer use the
same authorized scope; Electron still revalidates the id before every local
execution. Queue rows have four explicit states: `queued` rows auto-drain after
normal completion, `paused` rows remain visible after stop, supersede, failure,
or expiry and require a row-level Retry, and `claimed` rows are a server-owned
pre-acceptance lease. `editing` rows are durable drafts excluded from dispatch and
visible queue queries. [[convex/assistantQueuedMessageEditing.ts]] atomically
checks a visible row out for editing; save and cancel require its incremented
`claimVersion` and restore its queued or paused state. The draft stores its
original index and adjacent queue IDs. [[convex/assistantQueuedMessageOrder.ts]]
restores it before the surviving next neighbor, otherwise after the previous
neighbor. If both are gone, cancel uses the bounded original index and save
appends, matching the reference. Switching edits restores the previous draft
before capturing the next draft's neighbors, within the same mutation.
Restoration and manual reorder share one bounded rank writer; admission assigns
an order value after the current tail even when several mutations share a clock
tick. Neighbor hints exist only on editing rows and are removed on restoration.
There is one draft per chat; switching edits restores the previous draft in
the same transaction. Stop and failure pause its return state without making
it executable. [[apps/web/src/hooks/use-queued-message-edit.ts]] restores the
composer from that draft after navigation. The renderer never claims or deletes a row as part of
submission. [[convex/assistantQueuedMessageDispatch.ts]] reads the run and FIFO
head in one snapshot. It returns a dispatchable row only when no non-terminal
run remains and the head is queued; the authenticated app sends that row
id with the observed `queued` status, and the hosted route claims that exact row
only if its durable status still matches. Row-level Retry sends the observed
`paused` status instead. Stop therefore invalidates an already-started automatic
drain request before it can reclaim paused work. Each successful claim
increments a durable `claimVersion`; release, scheduled recovery,
replay acceptance, and steer acceptance must present that exact version so a
slow request cannot act on a later re-claim of the same row. The queue is capped
at twenty rows per chat, which also bounds terminal pause and release work.
`userPreferences.followUpBehavior` is the single required Queue-or-Steer
preference shared by chat and note composers. Queue is the default for new
preferences; existing records must store an explicit value. While an
assistant run is active, both modes first admit the follow-up as a durable row;
Steer then immediately sends that exact row through the fenced steer path using
the run ID returned on the admitted row. This remains valid during the brief
request-to-subscription handoff where the renderer has not attached the active
run query yet. A pre-accept steer failure leaves the row recoverable. The queued
row menu's Turn on or Turn off action and the Preferences select update only
this preference: neither action deletes, sends, resumes, or reorders an existing
row.
[[apps/web/src/lib/chat-queued-followups.ts]] owns the server and visible queue
snapshots. Its named changes apply Delete and reorder locally; reconciliation
preserves hidden rows and local order across unrelated server updates. Server
removals and changed server order remain authoritative. A rejected Delete
restores only a surviving row using its current server content. A rejected
reorder restores the prior relative order only when no newer reorder or
external order change supersedes it. The last subscriber clears presentation
changes. Editing belongs entirely to the durable state machine.
Automatic dispatch is mounted at the authenticated app level for every
workspace. Chat discovery paginates the owner/workspace queue index with bounded
row and byte reads. Navigation does not stop execution. Each dispatched request
uses the shared chat client, including desktop-local tool continuation. Sending
moves the selected row into a pending transcript message under its durable ID;
only hosted acceptance consumes the row. A pre-accept failure restores its
controls, while a late steer retains its transcript message through replay.
Each dispatch head owns an abort signal for preparation. If that head unmounts
during token resolution or input preparation, the queue session releases its
reservation without publishing a message or calling the transport. This signal
does not cancel an already-started request when acceptance removes the head.
When the renderer owns a just-submitted turn but its active-run subscription has
not attached, every later input uses `enqueueForCurrentRun`: one Convex
transaction inserts the row against either the unique current run or the oldest
`queued`, `claimed`, or `paused` continuation reservation. It returns the
discriminated `no_active` result only when neither exists. This makes replay
setup and run creation one FIFO admission boundary: if replay acceptance commits
first, the new row attaches to its successor run; if admission commits first,
the row appends behind the existing reservation. Only `no_active` permits the
renderer to start a normal turn, so AI SDK request status and subscription
timing never decide whether a follow-up queues. During any request-to-run
handoff frame where no exact queue run is attached, remaining rows expose no
replay action; row-level Steer appears
only after that run is known. An accepted replay's handoff in
[[apps/web/src/lib/queued-chat-session.ts]] always resolves: when a run other
than its predecessor is observed, or when its user message is persisted, which
proves the successor run was created in the same transaction even if it ended
before any run update arrived. A replay receipt without a matching send is
logged and does not block the queue; server FIFO admission still fences it.
Input uses upstream app-server input
gates: HTTP chat routes and client queue serialization reject empty user text
before it can enter the AI SDK loop or durable queue state. Convex chat and
queued-message mutations enforce the actual 1 MiB document limit with
`getDocumentSize` at the write boundary instead of approximating storage size
from character counts. Queued rows persist canonical text, a required uploaded-file payload, and the
minimum replay context: they omit credentials, local filesystem paths,
duplicate workspace identity, and note contents that can be reloaded by note ID.
The renderer and Convex parse that replay context through the single
`@workspace/ai/queued-chat-request` contract; neither side accepts an arbitrary
object container or maintains a parallel request-shape check. The hosted chat
route is not yet bound to it: it still reads the live request body through the
hand-written `ChatRequestBody` type and validates fields piecewise. Turn intents
carry their `continueRunId`, and continuation input (approvals, question
answers, local-folder continuations) is exempted from text validation by one
predicate, `isHostedChatContinuationInput`.

## Rich message codec

All stored rich messages cross one strict codec, with tolerance limited to explicit historical projection helpers.

Rich message JSON crosses storage and runtime boundaries only through
`@workspace/ai/ui-message-codec`. Strict consumers fail closed on malformed
parts, metadata, message arrays, and any stored role other than `user` or
`assistant`; historical model-input projection may skip malformed rows only
through the codec's explicitly tolerant helpers. The durable chat-message write
seam validates AI SDK message semantics and stores canonical rich parts JSON.

## Replay and steer acceptance

Replay and steer reconstruct server-owned input, accept it atomically, and preserve acceptance through later setup failures.

A steer that reaches a run which has finished, failed, or moved to another
generation is not an error. Preflight mismatch, an inactive-run claim rejection,
and an ended-run acceptance rejection all return the same unaccepted result.
An acquired claim is released; a failed atomic claim owns no lease to release.
The row stays `queued`, and the route answers with an empty
successful stream without acceptance headers. The shared queue session retains
the optimistic user message under its canonical durable message ID while the SDK
releases the unaccepted request. The queue sends that same ID as the next turn
once the run ends; persistence replaces the optimistic message without hiding it.

Replay is server-owned: the client rebuilds request state through the
queued-intent module with a fresh Convex token and sends
`replayQueuedMessageId` with the row's observed `queued` or `paused` status;
`/api/chat` must atomically reject a status mismatch, claim that exact durable row, and
reconstruct the user message from it before branch, tool assembly, or persistence
preparation. It must then atomically save the user
message, delete the claimed queue row, consume admission, and create the next
assistant run through `acceptQueuedUserMessageAndStartRun` in one Convex
transaction. Any pre-accept route failure releases the
claim to its original `queued` or `paused` state; successful replay must not
depend on a client cleanup mutation. Post-accept replay setup
failures must carry `X-Graneri-Replay-Accepted: true` and
`X-Graneri-Replay-Queued-Message-Id` so the transport can resolve the already
accepted input as an empty successful stream instead of rolling it back. The
queued-intent module marks replay origin explicitly as `automatic` for FIFO drain
or `manual` for a row action; the renderer transport consumes and removes that
client-only marker before forwarding the hosted request. Status alone never
implies origin. Automatic replay preparation statically requires a `queued` row,
and stale-response normalization defensively requires both that status and the
explicit `automatic` origin. Manual replay keeps failures visible, while an explicitly
automatic replay that loses a delete or cross-client race and receives
`QUEUED_MESSAGE_NOT_FOUND` resolves as an unaccepted empty stream; it must not
append an assistant error, fire an acceptance callback, or mutate another row.
Replay claim admission returns the explicit `claimed`, `active_run`, or
`unavailable` result instead of throwing for expected lifecycle contention.
The hosted turn controller projects `active_run` and `unavailable` into the same
structured 409 contract used by manual row actions, while only an explicitly
automatic `unavailable` replay is normalized to an empty stream. A stopping run
remains an automatic-drain blocker even though it is no longer attachable for a
row action, preventing Stop handoff from creating an optimistic phantom replay.
Manual `queued` or `paused` replay, steer, and all other queue failures retain
their normal error behavior. Manual
steer must be prepared as a queued steer intent and sent through
`/api/chat/steer` with both `steerQueuedMessageId` and the expected active
`continueRunId`; ordinary `/api/chat` requests must reject steer payloads
instead of falling back to implicit behavior. The hosted route must return a
structured `{ error, errorCode }` JSON body for
queued replay and steer validation failures, and must reject malformed IDs
before Convex state lookup or mutation. Steer input is queue-id driven: the
server reconstructs the user message from the claimed durable queue row and must
not require or trust a client-supplied `message` body. The hosted chat turn
controller claims only the selected queued message through adapter callbacks,
rebinding a visible row from a completed or stopped predecessor to the current
run when necessary. A
`waiting_for_user` run reserves the composer for its pending typed decision, so
queued row actions remain disabled until that decision resolves. The route then atomically
accepts the claimed queue row by saving the user message, recording
`turn.steer.accepted` plus `user.message.appended` on the same `assistantRuns`
timeline, deleting the claimed queue row, and recording an exact-generation
pending steer input without interrupting or terminalizing the current response.
At a safe model-step inside the still-running provider generation, the producer
appends accepted steer input to the next step without projecting context or
rotating the assistant message id. That step is part of one uninterrupted
generation, so its valid generation-bound OpenAI item references remain intact.
If the current response naturally completes before the input can enter another
step, the producer saves the completed assistant response and starts a
replacement generation in the same run. Only that replacement boundary projects
the full ordered transcript through the canonical assistant-generation context,
discards regenerated-content OpenAI item references while preserving hosted
receipts and their reasoning references, and rotates the assistant message id.
Web-produced runs reserve a single-use acceptance lease on their exact active
generation before the durable commit. Terminal cutover seals the generation
before waiting for issued leases, rejects every new reservation, and lets only
an already-issued lease attach before the producer snapshots the boundary. A
replacement generation reopens admission only after its execution starts.
When the response is waiting for a human decision, accepted steer input remains
durable without starting a replacement; the decision resolves first, then the
same input is projected exactly once into the resumed generation. Both replay
and steer accept mutations validate the saved user message id, text, and canonical text/file
parts against the claimed durable queue row; callers must not trust
client-supplied message bodies over durable queue state. The streaming response
carries `X-Graneri-Steer-Accepted: true`, `X-Graneri-Turn-Id`, and
`X-Graneri-Queued-Message-Id` headers after the atomic accept succeeds so clients
can distinguish accepted steering from ordinary sends without changing the AI
SDK stream body. Post-accept setup failures must preserve these headers because the steer
was already accepted by the active turn. The web transport
must treat non-2xx steer responses with these headers as accepted empty streams
instead of rolling back the queued UI item; pre-accept failures without the
headers still surface as normal send failures. Normal completion releases any
unaccepted claim to its exact prior visible state. Stop and supersede pause all
unsent rows as `interrupted`; a failed or non-stopping expired run pauses
the executable FIFO head and any editing draft return state as `failed`. Replay may claim only that head, so later
rows cannot skip a failed item. `resumeInterruptedForChat` atomically restores
only `paused` interruption rows to `queued`; failed rows remain paused for an
explicit Retry, Edit, or Delete.
Renderer chat surfaces expose interruption recovery through the primary
composer action rather than a separate queue banner. When interrupted rows
exist and the composer has no sendable draft or attachment, the primary action
is Resume; entering new sendable input restores Send, which submits that input
without implicitly resuming the interrupted rows. While a reply runs, the
action reads Stop, or Queue or Steer once input exists. The shared decision
lives in [[apps/web/src/components/chat/chat-composer-primary-action.ts]],
while [[apps/web/src/components/chat/chat-queued-follow-up-bar.tsx]] renders
only the durable queue rows; a failed row explains itself in a tooltip.

[[convex/assistantQueuedMessageAcceptances.ts]] owns atomic acceptance and a
durable idempotency receipt keyed by `queuedMessageId` plus `claimVersion`.
The receipt records the accepted chat message, run, and assistant generation in
the same transaction that removes the claimed row. If an HTTP mutation response
is lost, the hosted transaction queries this owner- and chat-scoped receipt:
an exact accepted receipt reconstructs the authoritative replay or steer
headers and identities, `not_accepted` permits claim release, and a failed or
conflicting lookup remains ambiguous and must not release the claim. Exact
mutation retries return the persisted result; changed arguments fail closed.
Receipts are retained for a bounded 24-hour retry window. Each insert schedules
deletion through an acceptance-owned internal mutation fenced by receipt id,
queued message id, and claim version, so a stale cleanup cannot delete a newer
receipt. Chat retirement also deletes remaining receipts.

Queued files use the strict [queued-chat-files contract](../packages/ai/src/queued-chat-files.mjs).
[[apps/web/src/components/chat/chat-composer.tsx]] keeps file selection, drop,
and paste available during active runs. Uploaded files, with or without text,
can be submitted as follow-ups; pending uploads block submission without
disabling Stop. Every queue boundary shares one content rule from the files
contract, `hasQueuedChatMessageContent` (text, files, or both), and one part
shape, `toQueuedChatMessageParts`: a text part only when there is text, then
the files. Admission, replay, and steer acceptance all use it. [[apps/web/src/components/chat/chat-page.tsx]] forwards those
attachments through the same Queue-or-Steer admission as text.
[[convex/assistantQueuedMessageAttachments.ts]] validates each storage URL and
size against the uploaded file and owns indexed queue storage references.
Admission, edits, and reference changes are atomic. Replay and steer construct
text and files from the claimed row; acceptance rejects changed or extra parts.
Accepted history acquires its references before queue references are released.
Discard and chat/run removal release queue references; physical storage remains
while any queue, chat, or note owns it.

## Cleanup and attachments

Run cleanup preserves unsent input, while attachment references retain physical storage until the final owning chat retires.

Terminal run cleanup removes live snapshots without deleting unsent input.
Normal completion releases an unaccepted claim to its recorded origin; stop,
and supersede pause every queued and claimed follow-up as `interrupted`, while
failure and non-stopping expiry pause only the literal FIFO head as `failed`.
Only explicit
row Delete, whole-run discard, or chat removal destroys unsent rows. Client
mutations for visible queued or paused rows must be scoped by workspace and chat
and must fail closed when the row belongs to another chat or is claimed;
wrong-scope cleanup must preserve the row rather than hide a stale client or
cross-session bug.
Chat deletion must fail closed on invalid persisted attachment metadata or
storage ids, including attachment references retained by preserved branches;
cleanup must not silently skip malformed stored attachment references and
continue deleting surrounding chat state. Active and forked chat messages own
explicit attachment-reference rows, so deleting one chat releases only its
references and physical storage is removed only after the final referencing
chat is permanently retired. Branch replacement retains attachment references
until its owning chat is retired.
Claim mutations schedule a claim-version-fenced lease recovery and also recover
stale claims before another claim attempt, because `claimed` represents an
unaccepted in-flight operation and must not become an invisible durable leftover
after a client or transport crash. Durable queued request state may retain only the opaque local
capability descriptor; absolute paths remain Electron-private.

## Queue behavior reference

Graneri matches the upstream active-turn responsibilities through hosted transport adapters and durable Convex coordination.

The upstream app-server is the reference for active-turn user input semantics.
Graneri keeps the same behavioral responsibilities with its stack: hosted HTTP
routes own validation, context preparation, persistence handoff, and acceptance
headers; Convex owns the normal hosted AI SDK loop, durable coordination, atomic
queue claims, lifecycle invariants, and replayable state. Desktop-local tools
remain the explicit exception because their AI SDK stream must return tool calls
to the installed renderer for execution. The target is matching behavior, not
identical storage.

| Reference behavior | Graneri implementation | Status |
| --- | --- | --- |
| One active turn owns in-flight user input. | `assistantRuns` enforces one non-terminal run per chat; duplicate active-run queries and queue claims fail closed with `ASSISTANT_RUN_INVARIANT_VIOLATION`. | Implemented |
| User input can be accepted during an active turn without trusting the client copy. | `/api/chat/steer` claims `assistantQueuedMessages` by id and reconstructs the user message from Convex before acceptance. | Implemented |
| Replay after a completed turn uses server-owned queued input. | `/api/chat` requires `replayQueuedMessageId` plus the observed state; Convex permits only the literal FIFO head, rejects interrupted rows until `resumeInterruptedForChat` restores them to `queued`, and atomically validates the claim version, saves the user message, deletes the claim, consumes admission when needed, and creates the next web or Convex run. | Implemented |
| Accepted input remains accepted even if later stream setup fails. | Replay and steer routes emit accepted headers and the web transport resolves post-accept failures as empty successful streams. | Implemented |
| Stale or wrong targeted input does not silently disappear. | Replay claims return typed `active_run` or `unavailable` outcomes for expected contention, which remain visible for manual row actions; invalid chat scope and lifecycle invariants still fail closed, as do invalid steer claims. | Implemented |
| No queued assistant-run fallback exists. | Runs start directly as `running`; durable follow-ups live only in `assistantQueuedMessages`. | Implemented |
| Stale claimed input is not an invisible leftover. | Claims remember the exact prior visible state, including a paused row's `failed` or `interrupted` reason; every claim increments `claimVersion`, and only that version can accept, release, or recover the lease. | Implemented |
| Waiting-for-user input cannot be mistaken for steer input. | `waiting_for_user` reserves continuation for the typed pending decision. Queue row actions are disabled, and server claims reject the run until the decision resolves. | Implemented |
| Stale assistant generations cannot mutate their replacement. | Active-stream start, update, tool calls, stop, final message save, wait, complete, and fail all compare the expected assistant message id; local session replacement occurs only after the durable generation check succeeds. | Implemented |
| Destructive tools pause for durable user approval. | AI SDK approval parts are persisted on the assistant message; Convex stores a typed `tool_approval` decision, validates the matching response atomically, appends `input.resolved`, and resumes the same run. | Implemented |
| Human-blocking work has one typed interface and durable resolution. | The shared Human Decision bar renders approvals with consequences plus compact single-select and multi-select questionnaires; Convex journals full requests and exact resolutions, then resumes the matching web or Convex producer through one state-machine transition. | Implemented |
| Accepted steer input has one explicit continuation boundary. | Convex producers persist an exact run-and-assistant-generation steer inbox; hosted web sessions issue single-use leases, seal before terminal snapshot, drain issued leases, and reject new reservations until a replacement execution starts. A safe model-step preserves valid provider references; natural completion projects generation-bound metadata once, while a human-decision boundary keeps the steer durable until the decision resolves and then carries it exactly once. | Implemented |
| Multiple active-turn inputs can accumulate without a row action consuming its neighbors. | Graneri persists multiple queued follow-ups; each row Steer intent is serialized by the renderer, `claimForSteer` claims only the selected row and rebinds that row to the current run, and `acceptSteeredUserMessage` atomically saves and deletes only that accepted row. Remaining rows retain FIFO order for later steer or normal completion drain. | Implemented |
| Activity subscribers observe steered input. | The hosted turn input buffer exposes `subscribeActivity`; steered input reports `steer`, and subscribing after input is already pending returns the pending activity. | Implemented |
| A model tool can wait for steer activity. | Graneri exposes a runtime-only AI SDK `wait_agent` tool. It subscribes to hosted turn input activity, wakes immediately on already-pending input, returns `{ message, timed_out }` results for steer and timeout, and aborts with the active turn. | Implemented |
| A multi-step run can expose durable current and completed work without polluting the transcript. | Both producers expose `update_plan`; Convex atomically updates one bounded active projection and appends `plan.updated`, while chat and note composers render the projection as a floating badge with an accessible plan popover. Terminal cleanup removes the projection but retains the journal. | Implemented |
| Pending input survives session replacement. | A replacement hosted active stream session takes the pending steered input and its durable acceptances from the session it replaces. | Implemented |
| Long visible history is explicit and recoverable. | The renderer subscribes to cursor-paginated newest-first Convex pages, prepends the active rich stream on the first page, and automatically loads the next bounded page when the transcript reaches the shared scroller's near-start boundary. The canonical message scroller preserves the visible anchor while older rows prepend. | Implemented |
| An assistant answer can fork into a new chat without changing its source. | The `Fork chat` assistant message action creates an immutable fork through the selected stored answer, records its lineage, shares attachment lifetime safely, opens the new chat, marks it as forked, and separately discloses any ancestry omitted by the bounded copy. | Implemented |
| Editing or regeneration does not destroy the replaced history. | Convex archives the replaced active suffix and retains its attachment references before starting the replacement turn. A full thread-fork and branch-switching UI is not exposed yet. | Partial |
| A model can create and manage live subagents. | Graneri does not expose subagent tools because the product does not have subagents. Runtime tools such as `spawn_agent`, `send_message`, `followup_task`, `list_agents`, and `interrupt_agent` are intentionally out of scope. | Not applicable |

## Workflow context storage

Workflow execution metadata and model conversation content have separate storage lifetimes and read paths.

[[convex/assistantRunJobState.ts]] stores workflow settings and execution state on `assistantRunJobs`, while required `messages` and `instructions` references point at ordered `chatPayloadChunks`. [[convex/chatPayloads.ts]] atomically writes, reads, and deletes these chunks with the owning record; it preserves unchanged chunks and rejects incomplete reads. [[convex/chatPayloadModel.ts]] bounds each payload to 4 MiB and splits Unicode safely into chunks below the document limit. Only runnable execution hydrates the full context; scheduling and lifecycle status reads use the small metadata document. Terminal cleanup deletes the payload with its job. The canonical schema has no inline workflow `messagesJson` or `instructions` field and no legacy read branch.

## Renderer interaction ownership

Renderer chat surfaces share optimistic state, stop arbitration, queue drain, and note discussion sessions.

Frame scheduling switches to timed delivery while the document is hidden, including when visibility changes after a frame was scheduled. Completion and cancellation release both the scheduled callback and the visibility listener.

[[apps/web/src/lib/browser-frame-scheduler.ts]] owns that visibility-aware scheduler for the SSE transport and text presentation. [[apps/web/src/lib/chat-text-presentation.ts]] retains one latest target string and publishes that complete snapshot on the next frame. It never queues character reveal work behind received text. Completion and hidden views flush the whole snapshot immediately. Loaded history and non-append replacements render immediately. [[apps/web/src/hooks/use-chat-text-presentation.ts]] applies updates only after React commits and cancels pending work when the last subscriber unmounts. [[apps/web/src/components/chat/markdown-stream.tsx]] applies this policy to both SSE and Convex text, retaining streaming Markdown parsing while a live snapshot awaits its frame. Reasoning summaries keep their existing immediate presentation.

The [hosted active stream persister](../packages/ai/src/hosted-chat-active-stream.mjs) permits one in-flight persistence write and one pending accumulator: text deltas concatenate while structured parts replace the pending snapshot. Flush callers join the same writer rather than queueing obsolete captured snapshots. `closePersistence()` is the only terminal path: it seals further appends and waits for all accepted data, including data arriving while a previous drain settles. Snapshot rows are removed by the run's terminal transition, not by the persister. A failed write remains a terminal error on subsequent flush attempts; the persister never treats a failed final flush as successful cleanup. The session and its persister expose one required interface, so callers never probe for optional persistence hooks.

The queue, steering, replay, and run-lifecycle slice keeps Stop and Steer as
separate user actions: composer Stop always interrupts the active generation and
pauses queued rows, while a row-level Steer injects only the selected row.
Graneri keeps steer activity
and wait primitives for active-turn user input, but it does not implement
reference subagents. Graneri injects accepted input at the next safe AI SDK
`prepareStep` boundary when the provider generation is still running. If that
generation completes first, Graneri drains the input across the stream restart
into a projected replacement prompt. When that generation continues an existing
assistant message, its projected transcript replaces the input's last assistant
message: the SDK response already includes its earlier steps, reasoning and
tool receipts. Appending both would duplicate provider item identities.
Convex remains the durable source of truth
for user input, chat runs, crash recovery, and cross-process coordination.


### Exact-run Stop

A Stop stops only runs its own requests started or the run the renderer already shows, never a run matched by time or by being next.

Every accepted turn response names its run in `X-Graneri-Assistant-Run-Id`.
The dependency-free [response header contract](../packages/ai/src/hosted-chat-response-headers.mjs)
owns acceptance receipts and `hostedChatResponseHeaders`, including `Retry-After`.
This list names the headers a cross-origin desktop renderer
may read. [[apps/web/server/chat-handler.ts#handleChatStopRequest]] requires
`runId` and acts only when it is the chat's attachable run, so a delayed Stop
cannot stop a newer run. [[apps/web/src/lib/chat-request-coordinator.ts]] tracks
each dispatched send by its own request signal until the response names its run
or fails, keeps the latest accepted run until a newer one replaces it (the
synced active run can arrive after the response), and stops every captured run
once, letting all stops settle before reporting a failure. Sends are never
aborted before acceptance, because the acceptance names the run. A captured local
stop ends the SDK stream only while no newer send or reconnect started.
[[apps/web/src/hooks/use-workspace-chat-client.ts]] exposes `stopRequests` and
`captureLocalStop` for the renderer's Stop.

### Turns interrupted by Stop

A turn submitted before Stop but not yet sent is never sent and never discarded: it waits paused behind the run Stop stopped, or stays unsent with Retry.

[[apps/web/src/hooks/use-chat-stop.ts]] does not cancel turn admission. It
aborts each preparing turn with a `ChatStopFence` from
[[apps/web/src/lib/chat-request-coordinator.ts]] that carries the runs this Stop
stopped; a failed stop still names the runs it tried. The admission chain keeps
its FIFO order, so follow-ups waiting behind an in-flight send are released in
order once it settles. [[apps/web/src/lib/chat-submit-session.ts#submitChatTurn]]
never dispatches an aborted turn. It offers the turn to
[[convex/assistantQueuedMessages.ts#enqueueStoppedFollowUp]], which keeps it
only behind the chat's latest run and only when that run is one the fence
names, so it never joins a run started after the click. The row is queued while
that run is still finishing, and its stop transition pauses it as
`interrupted`; once the run has ended the row is stored paused. With no fenced
run to wait behind (the first send never reached the server, or a newer run
took its place), or when the server refuses the row, the turn is kept by the
unconfirmed submission owner under the same message id, shown with Retry, so
several stopped turns never compete for the single composer draft. A refused
Convex mutation saved nothing; a lost connection is retried, not refused. An
edit of a sent message returns to the composer instead.

### Unconfirmed submissions and Retry

A failed turn is known only from the transport or the durable run, never from the transcript's shape, and Retry repeats exactly what failed.

[[apps/web/src/lib/resumable-chat-transport.ts]] raises
`ChatSendUnconfirmedError` when a send fails before its response confirms
acceptance (a refusal, a network failure, or a lost receipt); the server may
still have saved the message. The SDK records it on the chat, and
[[apps/web/src/lib/chat-send.ts#sendChatMessage]] reports the send as
`"unconfirmed"` rather than throwing: the error stays on the chat for display
and Retry, and `submitChatTurn` returns the turn as `unsent`. A direct
submission is the only kind that ends this way: an accepted turn whose stream
later breaks stays sent, and its error belongs to the reply.
[[apps/web/src/lib/unconfirmed-chat-submissions.ts]] is the single durable
owner of direct submissions from dispatch until acceptance: the exact message
id and request in the durable queue format (no token), per workspace and chat.
Each record is parsed once at the storage boundary by one named schema that
runs the queue's own parsers; a malformed record is dropped and logged, and a
storage event from another tab invalidates the cache. A record is cleared by the
acceptance receipt, by saved history containing its id, or by discarding the
unsaved message. [[apps/web/src/hooks/use-unconfirmed-chat-submission-owner.ts]]
projects stored submissions into the transcript, so a reload keeps the failed
message, and chats holding one stay valid routes before any chat is saved.
[[apps/web/src/hooks/use-chat-turn-failure.ts]] owns the reply error (durable
run failure, delivery, or an unconfirmed latest message, naming how many are
unconfirmed) and Retry. Unconfirmed submissions are re-sent all together,
oldest first, each as a turn through the same admission as a new message
(`submitChatTurn` with a `resubmit` origin carrying its stored message id), with a fresh token and without
touching the composer draft: the first is sent and the rest queue behind it
under their own ids, where Stop can pause them. Saving a submission again keeps
its place and `createdAt`, so a repeated failure keeps send order. A turn that
does not go through holds back those after it before its admission boundary
releases them (`holdBackOnFailure`), and the batch counts as in flight until
every turn settles, so a second Retry cannot repeat it. In-flight ids are
counted per holder (each send and the batch around it), so one send settling
never shows its submission as unconfirmed while the batch still runs.
Queued replay also uses the resend path in
[[apps/web/src/lib/chat-send.ts#resendChatMessage]]: it restores the durable
user message as the latest SDK message before dispatch. A message visible in
the retained transcript is not necessarily present in SDK history, and its id
must not be passed as an SDK edit target until it is restored there.
Queue preparation carries the durable user message without an SDK edit hint;
the send boundary alone owns SDK history and derives that hint from its id.
[[apps/web/src/hooks/use-chat-turn-admission.ts]] marks a turn as a pending
send only when it dispatches (`beginDirectSubmission`) and unmarks it when the
send is unconfirmed (`abandonDirectSubmission`), so a turn that ends unsent
(held back, canceled, queued, kept unsent, or never confirmed) never makes a
later turn wait on, or queue into, a run that does not exist. An unconfirmed
regenerate repeats itself; an accepted turn, the chat's latest under one run at
a time, regenerates its answer or re-sends its prompt when none was saved.

### Recorded work duration

Completed assistant message metadata carries `workDurationMs`, computed from the durable run start when its response is saved or interrupted.

The Working/Worked row is expandable only when its details contain visible commentary, reasoning or tools. The row and details renderer share the same work-part visibility predicate; empty completed reasoning and hidden transport tools do not create a disclosure or chevron. The duration label remains visible without an interactive trigger.

[[apps/web/src/components/chat/message-list.tsx]] groups each turn's work row and assistant messages into one response column. Its full-width divider has the same 16 px gap before expanded activity or the collapsed final answer; the expandable header keeps 4 px before the divider in either state. [[apps/web/src/components/ai-elements/tools/tool-row-base.tsx]] owns the matching disclosure spacing. Web chat and note discussion share this layout.

Both producers and generation-boundary saves use the shared [metadata encoder](../packages/ai/src/chat-message-metadata.mjs). Message `createdAt` remains an ordering timestamp and must not be used as a completion clock. When a live Working row becomes Worked, the renderer retains its last measured duration until recorded elapsed time arrives, then uses that authoritative value. A row mounted from completed history without recorded timing shows “Worked” without an inferred duration.

The durable attachable run and pending local request own execution visibility together. Text, final-answer phase markers, and completed plan steps do not end execution: Working and Stop remain active until the run/request finishes. The floating plan belongs to that same active run and disappears when it ends. This also keeps sidebar activity and queue admission consistent across tool continuations and reconnects.

The renderer exposes one `activeRun` for presentation, Stop, continuation, and queue admission; it does not synthesize separate display and queue runs. Retained work details are scoped to their turn and reset when the inactive history target changes, so removing a completed turn cannot attach its activity to another turn.
