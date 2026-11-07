# Connected Apps

Connected-app modules own capability identity, selected scope, tool assembly, credential protection, provider failures, and renderer connection lifecycle.

- [[assistant-runs]] consumes the assembled tool catalog.
- [capability metadata](../packages/ai/src/capability-metadata.mjs)
- [[apps/web/src/components/settings/use-connected-app-settings-session.ts]]

## Workspace capability selection

Meeting knowledge is always available, interactive app selection exposes every enabled connection, and automations keep explicit source scope.

The read-only `search_meeting_notes` tool is part of every authenticated workspace
tool set, independent of connected-app selection. Both web and durable Convex
producers call the same owner/workspace-checked relationship query, which reads
only non-archived calendar-linked notes through person/company association
indexes and returns bounded note text plus event schedule details. Its name and
description deliberately reserve it for stored meeting knowledge. When apps are
enabled, interactive chat builds its deferred tool catalog from every connected
and enabled workspace app; a source mention adds provider-specific prompt
guidance but never narrows that catalog. OpenAI Tool Search decides which
deferred tools to load, using the capability registry's provider namespaces.
When apps are disabled, no connected-app tool enters the run. Calendar
capabilities own current and future schedules, including attendee-name lookups.
Automations retain an explicit selected-source scope: they may use only the app
connections stored on that automation rather than every connection in the
workspace.

## Workspace tool catalog

One catalog assembles safe runtime-specific tools, isolates discovery failures, and keeps credentials out of public functions and jobs.

The workspace tool catalog is the canonical policy and assembly boundary for
both hosted-web and Convex-produced tool sets. It owns inventory deduplication,
failure isolation, available-versus-selected scope, source guidance, meeting
tool inclusion, and capability assembly; web and Convex supply narrow
runtime-specific adapters. The hosted web runtime loads only sanitized source
descriptors. Remote MCP and Yandex Tracker discovery and execution cross back
through authenticated public Convex actions that validate ownership and return
only tool inventories or tool results; those actions are rate-limited per
authenticated principal and resolve or refresh the credential-bearing
connection through internal Convex functions. Raw OAuth tokens, API tokens,
passwords, and connection headers must never be returned by a public Convex
function. Durable Convex runs may use the same credentials directly through
internal functions without crossing a public boundary.
Connection inventory failures and individual
provider discovery failures are isolated so one unavailable app does not remove
healthy providers or prevent a non-tool answer. Remote MCP discovery runs in
parallel, has a bounded timeout and inventory size, and uses a bounded
short-lived process cache;
tool execution still reconnects with server-held credentials and never moves
tokens into model context or durable Assistant Run jobs. Interactive durable
runs retain only the authenticated Better Auth user id alongside the job. A
Convex action uses that trusted server-side identity to request the user's
current Google token from Better Auth when a Google tool is enabled; the token
itself remains outside job state. Automations do not inherit an interactive
user identity and remain restricted to their explicitly selected server-owned
connections.
The [remote MCP adapter](../packages/ai/src/remote-mcp-tools.mjs) maps every
discovered tool into the shared
[tool-authority module](../packages/ai/src/ai-tool-authority.mjs). A tool is
treated as read-only without approval only when its validated MCP annotation
declares `readOnlyHint: true`; missing or write-capable annotations require
durable user approval before execution. Provider discovery cannot bypass this
classification by supplying presentation metadata alone.

## OAuth token refresh lifecycle

Refresh-token exchanges commit with compare-and-set, stay isolated per connection, and record a definitive rejection as a disconnected connection.

Zoom and remote MCP OAuth connections refresh inside Convex actions in
[[convex/appConnectionActions.ts]] when the stored access token is within two
minutes of expiry. Each exchange commits through
`appConnections.commitOAuthTokenRefresh` in [[convex/appConnections.ts]], which
writes only if the row still holds the refresh token that was exchanged; a
result from a rotated or reconnected token is discarded as superseded and
callers re-read the connection instead of failing. A token endpoint
`invalid_grant` response marks the connection `disconnected`, which removes it
from chat tool assembly and tells settings it needs reauthorization; a winning
exchange of the same token that commits after a racing rejection restores it,
and reconnecting always writes `connected`. Transient refresh failures are
logged and leave the row unchanged, and one provider's failure never removes
other connections from the chat tool catalog. When a token endpoint omits
`expires_in`, a fifteen-minute fallback lifetime is stored so the connection is
not refreshed on every call.

MCP SDK OAuth providers bind code exchange and refresh to the authorization
server discovered when the flow starts, as `@ai-sdk/mcp` requires.
[[convex/mcpOAuth.ts]] captures that server in `mcpOAuthStates` and stores it
on the connection as one `oauthAuthorizationServer` object
(`oauthAuthorizationServerValidator` in [[convex/oauthTokenRefresh.ts]]), so
the URL and token endpoint are present together or not at all; every reconnect
replaces it. Refresh supplies the stored server, and an SDK
credential invalidation (`invalid_grant` or a revoked client) is a definitive
rejection while any other redirect outcome is transient. Connections stored
before the server was persisted cannot refresh; they stay connected until their
access token is known to have expired and then require reauthorization.
[[convex/oauthTokenRefresh.ts]] owns the shared rejection classification and
the refresh outcome contract.

## Capability metadata and adapters

Capability metadata owns provider identity and behavior while the runtime registry requires one adapter per app source.

Connected app AI capabilities are declared in
`@workspace/ai/capability-metadata`. The catalog is the source of truth
for provider identity, source classification, connection and OAuth behavior,
settings identity, source instructions, remote defaults, and tool-discovery
prefixes. `@workspace/ai/capability-registry` attaches runtime-specific
tool adapters to every app-source capability and fails at module load when an
adapter is missing. Desktop-local capabilities such as shared local folders
and native transcription remain desktop bridge APIs, not generic connected-app
capabilities.

## Renderer connection lifecycle

One renderer session owns connection snapshots, provider flows, OAuth navigation, cleanup, and workspace loading.

Renderer connection lifecycle is owned by
`apps/web/src/components/settings/use-connected-app-settings-session.ts`.
Provider views consume its stable connection snapshot and provider-family
sessions; they must not reimplement form reset, OAuth navigation, connection
failure cleanup, or workspace-scoped loading. Remote MCP providers enter through
`use-remote-mcp-connection-session.ts`, while capability identity and defaults
remain authoritative in `@workspace/ai/capability-metadata`.

Settings rows derive installation state through `getConnectionInstallation`:
only a `connected` row shows as installed, and any other stored status shows a
Reconnect action. A connect that resolves after its dialog was closed and
reopened does not close the new dialog session. Google Calendar and Drive are
enabled for a workspace only once the linked account holds the required
scopes; before the OAuth redirect the renderer records a short-lived enable
intent and applies it when the scopes appear.

## MCP discovery and cancellation

Remote MCP catalogs are complete, bounded inventories discovered within one deadline before tools are exposed to the model.

The shared adapter applies a five-second abort deadline to initialization and
all discovery pages. It follows `nextCursor`, rejects repeated cursors,
duplicate tool names, and inventories exceeding the configured tool or character
limits, and caches only a complete validated inventory. Native OpenAI deferred
loading remains model-driven. Execution signals reach direct MCP transports;
hosted proxy requests also carry the durable run and generation identity for
[[assistant-runs]]. Local HTTP regression tests use the
installed MCP client to verify timeouts, pagination, and aborted execution.
