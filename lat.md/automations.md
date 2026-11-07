# Automations

Automation modules own schedules, reservations, execution state, assistant-run delegation, result classification, delivery leases, and the durable inbox.

- [[assistant-runs]] executes automation prompts through the normal durable run lifecycle.
- [[convex/automationRunStateMachine.ts]]
- [[convex/automationSchedule.ts]]

## State and schedule contract

One state machine owns run transitions, one schedule module owns calculation and registration, and one cross-runtime contract validates recurrence.

Automation execution state is owned by
`convex/automationRunStateMachine.ts`. Run reservation, active-run checks,
terminal transitions, and chat-linked pause/resume/move consequences
must enter through that module. `convex/automationSchedule.ts` is the canonical
home for next-run calculation and scheduled-function registration; definition
CRUD may invoke it but must not reproduce schedule arithmetic or cancellation
behavior.

## Definition schedule states

One schedule writer keeps every definition in exactly one of three states, and records why a paused definition is paused.

`setAutomationSchedule` in [[convex/automationSchedule.ts]] is the only writer
of `isPaused`, `isCompleted`, `pausedBy`, `nextRunAt`, and
`scheduledFunctionId`. It cancels any registered run and moves the definition
to `active` (registered future run), `paused` (no run, with `pausedBy` set to
`user` or `chat_archive`), or `completed` (paused and completed, no run). An
active target whose schedule has no future run becomes completed. Creation,
edits, pause/resume, run endings, and chat-linked consequences all enter
through it; reconciliation of a lost scheduled function only re-registers the
due occurrence without moving `nextRunAt`, and a scheduled start only clears
the `scheduledFunctionId` it consumed. `getAutomationScheduleStatus` is the
only reader of the stored flags: it decodes a row to `active`, `paused` (with
its reason, absent on legacy rows), or `completed`, letting completion win so
legacy rows completed while unpaused read as completed. Clients receive
`isPaused` true for every non-active definition.

Archiving a chat pauses its attached definitions as `chat_archive`; restoring
it resumes only those, subject to the workspace capacity limit, so a pause the
user chose survives an archive and restore. Legacy paused rows without a reason
stay paused. Retiring a chat moves its definitions to fresh standalone chats:
active and completed definitions keep their state, user pauses stay paused,
and an archive pause resumes when capacity allows (otherwise it becomes a user
pause). A manual run never changes the schedule, so running a paused definition
once leaves it paused. An attached definition cannot run manually or resume
while its chat is archived (`AUTOMATION_CHAT_ARCHIVED`), because appending the
run would silently restore the chat; a scheduled start that finds the chat
archived pauses the definition as `chat_archive` instead.

## Run settlement

An automation run leaves `running` through its assistant run's lifecycle, its delivery workflow, or a stale-run sweep, so no ending can hold the definition's active-run slot.

Every unsuccessful assistant-run ending (failed, stopped, superseded, or
expired) settles a linked automation run in the same transaction through
[[convex/assistantRunStateMachine.ts]], because a run that waited on the user
has no workflow left to report it. Successful completion still settles through
the assistant Workflow callback, which also covers runs that need delivery
classification. The delivery Workflow fails the run on any non-success ending,
including cancellation. `automationRuns.reconcileStaleRuns` runs every ten
minutes over `running` runs older than 30 minutes, paging with one fixed
cutoff per sweep: it re-syncs runs whose assistant run ended or disappeared,
fails delivery that never finished, and leaves runs that wait on the user.
Stopping an automation run stops its assistant run first and lets that
lifecycle settle the automation run; deleting a definition (alone or with its
owner) stops its active run before releasing the schedule. Authenticated automation functions and background AI producers share
the same owner-scoped CRUD operations; internal producers receive the owner from
durable run state and must never persist or forward a user Convex token.
The cross-runtime schedule contract lives in
`@workspace/ai/automation-schedule`. It supports exact one-time instants and
RFC 5545 recurring rules anchored to an IANA timezone. Recurring rules are
evaluated as local wall-clock schedules so daily and weekly tasks stay at the
same local time across daylight-saving transitions. Both manual and tool-based
creation reject schedules that run more than once per hour. A workspace may
have at most ten active automation definitions across creation and every resume
path. Chat creation accepts broader windows such as morning or evening by
choosing a visible local start time before persisting the exact schedule.
Recurrence validation checks the first 128 occurrences in one bounded traversal
of the rule; it must not restart enumeration for every sampled occurrence,
including when the renderer reads schedule labels and editor defaults.
Durable task prompts are limited to 64,000 characters, stop conditions to
2,000 characters, and monitoring comparison snapshots to 64,000 characters;
the full assistant answer remains authoritative in chat history.

## Execution

Scheduled and manual starts share one atomic orchestration operation and inherit the normal assistant Workflow and single-flight rules.

Scheduled automation execution is not a standalone action loop. The scheduled
mutation delegates to one run-start orchestration operation that atomically
reserves an `automationRuns` row, saves the task prompt into its destination
chat, and starts a normal Convex-owned assistant run through the same Convex
producer start operation as hosted chat (see
[[assistant-runs#Producer start]]), so automation jobs get the same validation,
projection, and model gate. Manual and scheduled entrypoints do not assemble
those lifecycle steps independently, and orchestration never assembles the run,
stream, job, and schedule steps itself. Automation runs therefore inherit
the same rich message snapshots, approvals, focused user-question pauses,
idempotent tool receipts, three-attempt action retries, and twenty-step logical
limit as interactive hosted chat. `current_chat` destinations continue from the
selected conversation and capture that chat's live mode, model, reasoning
effort, service tier, and Web setting when each run is reserved. Appending an
automation turn must not replace the attached chat's settings or title.
`standalone` destinations start a fresh result chat for every run, and run in Default mode with the automation
definition's model, effort, service tier, Web setting, and selected app
sources. Reservation stores that chat ID on the run and points the definition's
`chatId` at the latest run chat. The same definition settings become the
standalone configuration if deleting an attached chat moves its automations to
fresh result chats. Archiving, restoring, or deleting a chat pauses, resumes,
or moves only `current_chat` automations; standalone run chats are ordinary
results, so trashing one leaves the schedule untouched.
Multiple task definitions may use one chat, but the one-active-run-per-chat
invariant still serializes their execution; reservation reads the chat's active
run from the lifecycle owner. The five-minute reconciliation cron
retries a due task whose scheduled function was lost or could not reserve the
busy chat.

Each automation also stores one required nullable cloud `projectId`, separate
from its model and capability settings. A standalone run assigns that project
to its new run chat before execution, so note tools can
retrieve relevant notes on demand. Creating a standalone definition from chat
copies the source chat's project inside the same [[convex/automations.ts]]
mutation that creates the definition; both hosted and durable-run adapters pass
only the source chat identity, so ownership cannot change between a separate
read and write. The automation dialog stores its explicit selection. A
`current_chat` run instead uses the attached chat's live
project relationship at reservation time; changing a definition cannot
silently replace the container of an existing chat. Assistant-authored updates
also preserve the definition's project inside their mutation instead of
round-tripping the relationship through an adapter. Project deletion clears
affected automation relationships through the same retirement path that clears
chat relationships.

The automation composer remembers model, reasoning effort, service tier, and
Web search as defaults for the next new definition. Editing an existing
automation hydrates that definition's own stored settings instead. Enabled Web
search is visible beside the scope picker and can be disabled directly without
reopening the menu. [[apps/web/src/lib/ai/automation-settings.ts]] and
[[apps/web/src/components/automations/create-automation-dialog.tsx]] own this
definition-composer behavior. The same dialog exposes the searchable cloud
project selector used by chat composers and renders the chosen project's own
icon and color as a removable chip. The selection persists with the definition;
it is never interpreted as a desktop-local folder capability.
The Automations route preloads the dialog entry after the page commits, keeping
the dependency graph out of unrelated initial routes while allowing the first
open on the Automations page to bypass the lazy Suspense boundary.

## Summary drawer

Automation list rows open a floating right drawer without navigating to a result chat.

[[apps/web/src/components/automations/automation-details-sheet.tsx]] presents a
Planned automation header and an Edit automation footer. Read-only
[[apps/web/src/components/automations/automation-summary-fields.tsx]] content
shows collapsible Schedule (state, next run, last run), then Details (cloud execution,
project, repeat interval, model, reasoning). Plain values retain the active status
dot without badge backgrounds. Sections reuse
[[packages/ui/src/components/summary-section.tsx]] with the chat summary's
disclosure behavior. The sheet variant uses typography, row sizing, and section
spacing from [[packages/ui/src/lib/reference-sheet-styles.ts]], shared with
[[apps/web/src/components/sidebar/keyboard-shortcuts-sheet.tsx]]. Dates use the schedule timezone.
Project names reuse the app shell's loaded project list and model labels come
from the shared model catalog. The drawer shares the floating sheet geometry
and bottom scroll fade with the shortcut reference. Project-name resolution,
date formatting, and history queries mount only when the drawer opens.

[[apps/web/src/components/automations/automation-runs.tsx]] lists Previous runs
below the summary fields, 25 per page, newest first. Each row shows the run
state (a spinner while running), its chat title, and relative start time, and
opens that run's chat directly. A run whose chat was archived or deleted stays
listed under the automation title but cannot open. The owner-authorized
`listForAutomation` query in [[convex/automationRuns.ts]] uses the
automation/scheduled-time index and cursor pagination, including runs archived
from the inbox, and resolves active chat titles once per distinct chat ID on
each page. The `getResult` query still serves
stored run details to existing clients. Full result texts live in `automationRunResults` and the
last delivered observation in `automationObservedResults`, both behind
[[convex/automationResultStore.ts]], so run lists, notification sweeps, and
schedulers read only small rows. `automations.list` and the assistant's
`list_automations` tool return a `promptPreview`; the edit dialog and
`get_automation` load the full prompt. [[convex/automationAccess.ts]] owns the shared definition
ownership check. List rows retain
[[apps/web/src/components/automations/automation-actions-menu.tsx]] for run,
pause/resume, and delete actions; the summary drawer has no action menu.
Closing restores focus to the row; Edit hands focus to the existing definition
editor immediately on click, without waiting for the drawer exit animation.
The closing drawer suppresses focus restoration so it cannot steal focus from
the editor. Empty history and query failures have explicit states; query failures
can be retried without losing access to Edit. New and edit definition dialogs
retain their existing content and behavior.

## Results and delivery

Automation runs form a durable result inbox with explicit classification, unread state, delivery leases, notifications, and stop conditions.

`automationRuns` is also the durable task-result inbox. Successful, failed, and
unchanged checks retain their result summary, read state, delivery state, and
archive state and are exposed through cursor pagination. `always` delivery
publishes every successful result. `failed_runs_only` retains successful runs
without marking them unread or emitting notifications while failures remain
unread and notification-eligible. `meaningful_change` compares a scheduled
result with the last observed result in a retryable classification Workflow;
routine checks remain in history without becoming unread. An optional stop
condition is classified at the same boundary and completes the definition when
met. Scheduled unread results are leased transactionally before the renderer
asks Electron to show a native notification, preventing concurrent alerts from
multiple open clients. A successful display is acknowledged durably; failed or
interrupted delivery releases its fenced lease for retry. Clicking the alert
opens the owning chat. Native alerts require the desktop process to be running;
the durable in-app inbox remains the authoritative delivery surface when it is
not.
