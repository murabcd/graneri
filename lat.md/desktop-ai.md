# Desktop AI

Desktop AI modules preserve hosted model ownership while routing authenticated transport and explicitly shared local capabilities through Electron.

- [[assistant-runs]] owns shared hosted execution.
- [[transcription]] owns dictation and realtime capture.
- [hosted route catalog](../packages/ai/src/hosted-route-catalog.mjs)
- [local workspace session](../packages/ai/src/local-workspace-session.mjs)
- [desktop local-folder picker](../apps/desktop/src/desktop-local-folder-picker.mjs)
- [local capability session](../apps/desktop/src/local-capability-session.mjs)

## Loopback routes

The desktop local server exposes a fixed authenticated loopback route surface for chat, generation, transcription, and local tools.

The desktop local server owns the loopback HTTP boundary used by renderer
fetches and native capture:

- `/api/chat`
- `/api/chat/steer`
- `/api/chat/stop`
- `/api/chat/:chatId/stream`
- `/api/apply-template`
- `/api/classify-meeting-end`
- `/api/enhance-note`
- `/api/generate-project-description`
- `/api/realtime-transcription-session`
- `/api/dictation-transcription`

## Hosted route catalog

One shared catalog owns hosted route identity, methods, parameterized paths, and desktop proxy body strategies.

Hosted AI route identity, HTTP method, parameterized path matching/building,
and desktop proxy body mode are owned by
`@workspace/ai/hosted-route-catalog`. Vite middleware, Vercel wrappers,
renderer clients, and the desktop loopback proxy consume that catalog instead
of maintaining private endpoint lists. Handler wiring remains in the runtime
that owns the handler; the shared catalog contains transport metadata only.

## Proxy and local ownership

Hosted generation stays on the web or Convex, dictation crosses Convex HTTP, and local-folder execution stays inside Electron.

Chat, note generation, meeting-end classification, project description
generation, template application, and realtime session creation are
transport-only proxies to the web server in every environment. Dictation
transcription crosses the authenticated Convex HTTP boundary directly. Local
folder tool execution remains inside the desktop process because it operates on
folders the user explicitly shared with the installed app.

## Hosted configuration and admission

Packaged apps contain no OpenAI key, and every paid hosted operation crosses authenticated, rate-limited Convex admission.

Packaged desktop apps must not embed `OPENAI_API_KEY`, and the Electron process
must never consume it even when one exists in its local environment. During
development, the loopback server proxies hosted AI routes to the matching Vite
handlers at `SITE_URL`; production proxies those same routes to the Vercel
deployment at `GRANERI_HOSTED_SITE_URL`/`SITE_URL`. `.env.local` supplies the
OpenAI key only to the local web server handlers. Convex HTTP is not an AI SDK
streaming fallback; it remains the durable backend, auth/OAuth callback surface,
and state coordination layer. Release behavior must not depend on
terminal-inherited shell environment.
Hosted production deployments must expose the same AI HTTP routes as real
serverless functions under `/api/*`; Vite dev/preview middleware is only the
local development surface and is not a Vercel production route by itself.
Each model-producing hosted chat turn must pass through Convex admission before
the hosted route starts or continues paid AI SDK work. Convex authenticates and
rate-limits the stable identity; the active producer hashes that identity and
sends it as OpenAI's safety identifier. Chat admission also issues a
short-lived, identity-bound reservation
that exactly one Convex producer start or continuation mutation must consume
before scheduling paid background work. Used and expired reservations cannot be
replayed. Reconnect and stop-only requests do not consume chat admission.
Hosted note enhancement, meeting-end classification, project description
generation, and template application follow the same boundary: their renderer
requests carry the current Convex bearer token, all four routes consume one
shared per-identity `note-generation` admission bucket, and the web handler
sends only the hashed stable identity to OpenAI as its safety identifier.
Anonymous requests and unavailable admission fail closed before a model request
begins; there is no unauthenticated or client-key fallback.

## Hosted OpenAI envelope

One web envelope owns admission and safety identity, while durable Convex actions own normal model loops and desktop-local turns remain web-owned.

`apps/web/server/hosted-openai-admission.ts` is the single web-server envelope
for chat, note generation, project description generation, template
application, and realtime session admission. It owns operation-to-Convex
authorization, rate-limit responses and retry headers, conditional web-server
API-key enforcement, and the hashed safety identity handoff. Normal
Convex-produced chat turns do not require an OpenAI key in Vercel;
desktop-local web producers, note generation, project description generation,
templates, and realtime session creation still do.
Route handlers report rejected
admission to their wide event and own their request validation plus
response-specific handoff, stream, or payload behavior.
The OpenAI key and normal hosted streaming/tool loop run in the Convex internal
action so a Vercel request lifetime is not the turn lifetime. The web handler
retains request validation, context construction, branch preparation, user
message persistence, acceptance headers, and the durable start handoff. Convex
owns authorization plus run, queue, message, stream-snapshot, tool, and
lifecycle state. Vite-local and hosted production requests use this same
boundary. The only web-owned model loop is a turn with desktop-local folder
scope, because its tool calls must cross back through the live renderer and
desktop loopback server.

## Shared hosted interface

Consumers enter through intention-level package interfaces without binding to private orchestration files or server-only dependencies.

Hosted chat consumers enter shared orchestration through
`@workspace/ai/hosted-chat-turn`. Active-stream persistence, branch
preparation, queued input, run start/finalization, and transport-event modules
are package internals; app and route code must not bind to their individual
file boundaries. Browser-safe request validation and acceptance-header helpers
remain isolated in `@workspace/ai/hosted-chat-runtime` so renderer bundles do
not traverse server-only orchestration dependencies. The turn interface does
not re-export those request helpers; server consumers import each interface by
its runtime responsibility. Bearer-token parsing is
the separate `@workspace/ai/hosted-chat-http` transport utility.

## Local capability session

Electron owns durable local authorization and idempotent execution while hosted and Convex state carry only an opaque descriptor.

Local-folder chat uses a hosted-model, desktop-tool bridge:

1. Electron authorizes one canonical root for a renderer scope and persists its
   path behind a random capability id.
2. The renderer, hosted web route, durable queue, and Convex run store only the
   strict `{ id, label }` descriptor; authorization does not expose the root
   path. User file contents and native process output can contain local paths.
3. The hosted web AI route owns the OpenAI key and declares local tools without
   server-side executors.
4. The desktop renderer receives client-side calls and sends the capability id,
   tool-call id, input, and upload URLs to the authenticated loopback route.
5. Electron resolves the id to its private root, validates the tool input, and
   executes it through the shared-root workspace adapter.
6. The renderer attaches the output with the same run id and run-bound
   capability descriptor so the hosted producer continues one canonical turn.

`apps/desktop/src/local-capability-session.mjs` is the deep native module for
authorization, revocation, durable path ownership, and execution receipts.
Receipts bind one tool-call id to the hash of its capability, tool, and input.
Completed calls return their stored output across renderer or application
restarts. Receipts remain for the lifetime of the capability rather than using
a count-based eviction policy that could permit an old continuation to execute
twice. An execution that reached `started` without a durable result is never
repeated after restart; it fails explicitly so future native tools cannot apply
one action twice. Replacing or revoking a scope removes its mapping before any
later request can resolve it and deletes its receipts. The module does not run
while Graneri is completely quit; background-daemon execution is a separate
product capability.

Convex binds the descriptor to `assistantRuns` and projects pending local calls
from durable `chatToolCalls`. On renderer reattachment, the shared recovery
module executes each pending call through Electron and continues the original
run. The renderer and reconnect route do not attempt HTTP stream attachment or
orphan cleanup while a pending local call is waiting for its desktop executor.
Every continuation must present exactly the descriptor bound at run creation;
neither adding a capability to a capability-free run nor omitting a run-bound
capability is allowed.
An execution ending with unresolved local tool calls has the shared
`waiting_for_local_tools` outcome. This is an execution outcome, not a new
Convex run status: the run stays `running`, preserving its pending calls and
same-run continuation identity. The web producer saves the canonical assistant
message and closes persistence before ending the HTTP response, so an immediate
desktop continuation cannot race an older save. It starts no replacement model
generation until those local tool results are supplied. Human decisions take
precedence when the same step also requires approval or a user answer.
Tool-output persistence requires the current web run and its bound local
capability. It atomically updates the canonical message, tool-call status, and
running snapshot. Starting the next HTTP generation reuses that exact run and
assistant snapshot without emitting another message-start event. Other runs
and stale assistant identities retain the existing rejection behavior.
When consumed steering has split that response, request preparation selects
the current run-owned assistant segment. Only matching pending tool calls can
receive outputs; completed calls from earlier stored segments may be carried
by the SDK but cannot overwrite their saved outputs. Unknown calls are rejected.
[[apps/web/src/lib/local-capability-continuation.ts]] aligns the SDK with the
durable segments before an automatic continuation snapshots its response;
history is reloaded when the SDK's last message is not the current assistant
segment. Stream observation
also seeds a copy of the continued message, preserving prior tool steps in
mid-stream recovery and Stop snapshots.
Durable queued follow-ups may retain the opaque descriptor because it carries no
path and Electron revalidates the capability at execution time.
The shared local-folder tool contract owns tool names and completed-output
validation across the renderer, hosted route, and Convex. A desktop tool
continuation is an assistant message, not an empty user input or an edited
branch: the hosted route reconstructs it against the stored pending assistant
message, Convex atomically replaces only the matching tool output fields, and
the next hosted turn must not persist the preceding user message again. Every
model step in that AI SDK client-tool loop reuses the current assistant segment id,
so accumulated tool parts replace one canonical Convex message instead of
creating overlapping assistant-message copies.
If one AI SDK step contains both a completed desktop-local tool and a tool
approval response, request preparation must compose both strict canonicalizers
against the same stored assistant message so neither client-controlled copy of
the original tool input is trusted and neither continuation result is dropped.
The server derives every web continuation identity from its owned run before
validating local outputs or human decisions. Renderer history alignment keeps
older loaded messages and replaces only the segmented response tail.
Automatic local continuation requires a matching durable pending call. Queue
identifiers belong only to user submissions and are removed from every assistant
continuation, including approval replies. Recovered tool outputs install their
request context before the SDK evaluates automatic continuation.
The workspace chat client owns local-call claims shared by live execution and
recovery. A full stream replay reuses the owned call's resolved output, applying
it to the replayed SDK message without executing the tool again. Automatic
continuation reserves resolved local outputs after its asynchronous validity
checks, so concurrent completion and replay checks cannot send them twice.
Failed continuation submissions retain the reservation and expose Retry;
reactive recovery must not turn a persistent failure into an automatic loop.
Recovery rechecks its ownership immediately before submitting output, including
after loading history. Automatic local continuation defers while a reconnect
request is attaching or reading its stream; resolved outputs are checked again
when that request ends. Stop and newer sends invalidate those deferred outputs,
including validation already in progress. Reconnect also checks the SDK's
current request status immediately before resuming, so a stale render cannot
replace a continuation that has already started. Recovery reseeds from
durable history through that same alignment module and rechecks the current run
after loading it. New sends and Stop
invalidate older recovery work before it can replace messages or submit output.
Web approval and questionnaire continuations keep that current segment ID,
including when local-tool output accompanies the decision. The renderer seeds
either decision from the durable displayed message before applying its answer.
The local-folder tool definition catalog is authoritative for each tool's name,
input validation, model-facing description, multimodal output conversion, and
UI metadata. Hosted declarations, continuation recognition, desktop executor
attachment, and tool presentation derive from that catalog; adding a local tool
must not require another parallel name or metadata registry.
`createLocalWorkspaceSession` remains the canonical owner of shared-root validation,
root lookup, symlink-safe containment, no-follow file access, traversal limits,
ignored-directory policy, and media-aware local search. Shared roots are
canonical real paths, one chat may expose one root, and an
invalid or stale root fails the request visibly instead of being dropped. The
AI SDK tool builder is only an adapter over this workspace interface and the
desktop file-storage and command capabilities. `read_local_file` has one
automatic, signature-based input path: it returns explicit byte ranges for
UTF-8 text and model file content for supported images, PDF, DOCX, XLSX, and
PPTX. OOXML packages are classified from their ZIP entry names, not their file
extensions or caller-provided MIME types. There is no content-mode argument or
format-specific read tool. `search_local_files` similarly owns both
filename/text-content search and bounded image discovery. Image searches and
non-text reads keep discovery and byte access in Electron, then use
authenticated Convex upload URLs to cross the hosted boundary. Their client
tool outputs contain storage-backed file references, and the hosted AI SDK tool
declaration converts those references into model file content for the next chat
step. Electron neither constructs an OpenAI model nor consumes an OpenAI key.
Chat attachment reference tracking owns those temporary file bytes until the
last referencing chat message is removed.

## Resumable local discovery

Local directory listing and text/image discovery return bounded pages with explicit coverage and a continuation cursor rather than implying that a bounded sample covers the folder.

[local-workspace-traversal.mjs](../packages/ai/src/local-workspace-traversal.mjs) owns deterministic traversal, visibility policy, per-page entry budgets, cursor validation, and directory-change detection. Cursors bind the root, relative path, operation, and query; they contain only relative traversal positions and a context hash. Changed directories reject resumption visibly. Listing returns at most 200 entries; recursive pages visit at most 1,000 entries, resume inside the current subtree, and never reread earlier file contents. Each directory is bounded to 50,000 entries and depth to 64; larger workloads fail explicitly so callers can narrow the path. Hidden/generated entries and symlinks are excluded and counted.

`nextCursor: null` means traversal ended under that visibility policy. `skippedFiles` separately records non-text or oversized contents; it must be considered before claiming a complete content search. Text search inspects files up to 20 MB, with a 20 MB soft page budget (one admitted file can take the total below 40 MB), and returns up to 40 matching files. Supported Office/PDF files are read separately through `read_local_file`. Image discovery returns consecutive pages for model inspection with at most ten uploaded images per call; it does not claim a visual/OCR index or a total image count before traversal finishes. Its model output preserves the continuation and skipped-file metadata alongside image parts.

## Attachments and local commands

Signature-based files and a bounded virtual Bash environment reach the model without native command execution or network access.

Chat composer attachments use the same browser-safe signature detector before
requesting storage. The detector, rather than the browser-declared MIME type,
owns the canonical media type and accepts UTF-8 text, supported images, PDF,
DOCX, XLSX, and PPTX up to the model file limit. Unsupported binary files and
generic ZIP archives fail before upload. Both direct attachments and local-file
tool results reach the hosted OpenAI Responses model as URL-backed AI SDK file
parts; no renderer or Electron process parses document contents itself.
`run_local_command` executes one cross-platform virtual Bash environment from a
selected root. The Electron main process creates a fresh `just-bash` `ReadWriteFs`
environment for every call and executes the command directly; the shared AI
package is the only owner of the model-facing AI SDK tool and receives desktop
execution only through an explicit adapter. The adapter returns only exit code,
standard output, standard error, and truncation state; the shared local-folder
contract validates that semantic
result and keeps the command input, canonical root, and sandbox implementation
private to Electron. Reads and writes use the live selected root. Files persist
between calls and application restarts; shell variables and processes do not.
The folder picker discloses read/create/modify access. Existing files can be
edited, and saved scripts can be executed in subsequent calls. Execution
receipts prevent a repeated tool call from applying a write twice.
`ReadWriteFs` rejects symlink traversal and replaces file directory entries to
isolate writes through hard links. File reads and copies are limited to 20 MB.
Filesystem operations for overlapping roots serialize inside the adapter;
whole commands are not transactions and partial writes survive failure. The
shell exposes
the bounded `just-bash` tool catalog, sandboxed QuickJS and WASM CPython. It
exposes neither network access nor native host executables. Command length,
execution, traversal, file reads, file copies, and captured output are
bounded. The optional `just-bash` host-global defense monkey patches must
remain disabled because Electron main owns unrelated timers and process state;
the capability boundary, virtual filesystem, worker runtimes, and explicit
limits are the isolation layers. Native scripts use the separate managed
execution interface described below.

## Native scripts and process control

Managed Python and Node scripts run locally in the authorized folder, with bounded jobs, piped input, paged output, and macOS filesystem/network isolation.

`run_local_script` resolves a saved script through the workspace adapter, then [local-native-process.mjs](../apps/desktop/src/local-native-process.mjs) launches the bundled interpreter under pinned `@anthropic-ai/sandbox-runtime` macOS isolation. Scripts can read system libraries and managed runtimes, read/write the shared folder and private scratch space, and cannot access the network or other user folders. Only a clean environment is passed; no shell profile, host credentials, user Python site packages, or system Node installation is used. Sandbox policy paths containing wildcard characters fail explicitly. Native writes are ordinary filesystem writes and are not transactions.

[local-process-worker.mjs](../apps/desktop/src/local-process-worker.mjs) is a separate managed-Node supervisor: it owns the sandboxed process group, deadline, and aggregate 10 MB output limit. IPC disconnect on app exit kills that process group. Process-group termination is idempotent: after a successful kill or an already-absent group, later output, stream-error, and exit callbacks do not signal it again, preserving the original termination status. Workers are unpacked beside the native runtimes. Scripts and local MCP operations share a four-process limit; scripts run for at most ten minutes; no background daemon or hosted executor is created.

[local-process-jobs.mjs](../apps/desktop/src/local-process-jobs.mjs) owns process ids, stdin, cancellation, a 1 MB/512-event output tail, 20 KB response pages, and completed records beneath the capability's receipt directory. `interact_local_process` takes a process id, cursor, wait duration, and a discriminated `action` object to read, write/close stdin, or terminate. Its root object remains compatible with provider function schemas. Stdin uses pipes; terminal emulation is not provided. App restart marks unfinished records interrupted without replaying their scripts. Completed results remain readable until capability revocation. Revoking or replacing the folder waits for admitted tool calls, stops its jobs, and removes their records. Output schemas and model instructions live in the shared local tool catalog; hosted workers never execute these scripts.

## Saving local outputs

Chat files and generated artifacts can be saved into the shared folder without replacing existing files.

`save_local_file` resolves a storage id through the existing chat-owned attachment URL lookup before requesting a desktop download. Electron accepts only the configured HTTPS Convex origin, rejects redirects, and caps streaming downloads at 50 MB with a 30-second deadline. The workspace publishes complete bytes atomically to a new relative path; the parent must exist and symlink traversal or an existing destination fails without replacing user content. Generated artifacts retain their existing Docker worker and Convex lifecycle; saving consumes file egress but introduces no additional hosted executor or service. The same durable capability receipt prevents duplicate saves during reconnects.

## Local skills

Local skill discovery reads paged SKILL.md metadata inside the shared folder, then the model loads relevant instructions through the existing file tools.

[local-skills.mjs](../packages/ai/src/local-skills.mjs) scans `.agents/skills/<folder>/SKILL.md` through the workspace adapter. `list_local_skills` examines at most twenty visible entries per page and preserves the directory cursor and coverage counts. YAML frontmatter must fit in the first 8 KB and contain a name and description; invalid or inaccessible manifests appear in `skippedFiles` without hiding valid neighbors. Missing skill directories return an empty inventory, while stale roots and invalid cursors fail. Discovery does not execute scripts or widen folder authorization. Model instructions require reading the selected SKILL.md and resolving its supporting files relative to its directory before use.

## Local MCP servers

Local MCP discovery and calls launch managed stdio servers from the shared folder under the same native isolation, without an always-running service.

`list_local_mcp_tools` reads a bounded `.mcp.json` inventory. Its `mcpServers` object maps names to `{ "command": "node" | "python3", "args": ["relative/server/script", ...] }`; at most twenty servers may be configured. Only the managed interpreters are supported, and the script must resolve inside the authorized root. Omitted configuration gives an empty inventory; malformed configuration fails explicitly. Shell commands, environment overrides, package installation, and access to other user folders are not supported by this local contract. Existing remote HTTP MCP integrations retain their hosted authorization and network behavior.

[local-mcp-operations.mjs](../packages/ai/src/local-mcp-operations.mjs) owns configuration parsing, folder checks, paged discovery, and the hash required by `call_local_mcp_tool`. Cursors bind the root/configuration hash and server name; configuration changes require rediscovery. [local-mcp-client.mjs](../apps/desktop/src/local-mcp-client.mjs) uses the installed AI SDK client with retries disabled. Its [stdio transport](../apps/desktop/src/local-mcp-transport.mjs) runs through the native supervisor, validates JSON-RPC using the SDK, bounds each protocol message to 1 MB, and closes after each operation or failure. Each operation has a 30-second process deadline and shares the four-process native admission limit with script jobs. File-backed state persists; server memory is scoped to one operation. Capability revocation drains already-admitted operations before removing receipts.

The call tool explicitly uses non-strict function arguments because discovered servers own their arbitrary argument keys; its desktop boundary still validates the JSON contract. Model-facing responses are capped at 120 KB. Larger results must be written to shared-folder files by the server and read with existing file tools. The shared [MCP output converter](../packages/ai/src/mcp-tool-output.mjs) preserves text, images, structured content, and error status for local and remote tools. Durable capability receipts prevent replaying a tool call after success or interruption; restarting a server for a new operation never retries an earlier call.

## Desktop-local availability

Desktop-only capabilities require the real bridge and one scope-aware local capability session; unavailable, revoked, or stale state fails visibly.

Hosted handlers must never claim direct access to the user's Mac filesystem.
Desktop-local capabilities must fail visibly when the desktop bridge contract is
unavailable. Local path references must be registered through
`authorizeLocalCapabilitySession` before they reach `/api/chat`, or request
preparation must fail with an actionable error.
Renderer chat surfaces use `useLocalCapabilitySession` as the scope-aware
adapter over Electron authorization, selection, revocation, and descriptor
loading. The renderer does not persist paths or duplicate native capability
state. A late load result must never replace newer request state or expose the
descriptor from the previously active chat scope.
[[apps/web/src/lib/chat-request-preparation.ts]] owns the two explicit sources
for a request's local capability: authorize references from a new message, or
reuse an already-authorized opaque session for continuation. Workspace and note
chat callers use the same request builder for both sources. The existing
[[apps/web/src/hooks/use-renderer-chat-session.ts]] seam owns continuation
request preparation and pending local-tool recovery so chat surfaces cannot
install divergent recovery effects or supply a different continuation policy to
regeneration and human-decision flows.
In the desktop Ask AI composer, `Add local folder` opens the native single-directory
picker and registers the selected root through that same session. The active
root appears beside the Web and Plan controls as a removable folder chip. The
picker or a local path referenced in a later message replaces the active root.
The browser composer does not expose the picker, and browser requests report the
native capability as unavailable. Neither picker state nor local paths cross
into Convex chat settings or durable queued input; queued input stores only an
opaque run-replay descriptor. A Graneri
cloud project may be selected beside this control, but it is a separate durable
relationship used for project-owned resources; it does not grant filesystem
access and cannot replace the Electron-owned local-folder capability.

## Proxy response integrity

Proxy headers must match streamed, buffered, or decoded body handling.

Proxy response handling must match the body strategy. Streamed routes may pipe
the upstream body with upstream headers. Buffered or decoded proxy responses
must emit fresh body headers and must not forward stale `content-encoding`,
`content-length`, or `transfer-encoding`.
