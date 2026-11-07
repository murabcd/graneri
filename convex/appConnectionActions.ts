"use node";

import { createHash, randomBytes } from "node:crypto";
import type {
	McpOAuthConnectionProvider,
	McpSdkOAuthConnectionProvider,
	RemoteMcpConnectionProvider,
} from "@workspace/ai/capability-metadata";
import {
	isMcpSdkOAuthConnectionProvider,
	remoteMcpConnectionDefaults,
} from "@workspace/ai/capability-metadata";
import { validateContext7McpConnection } from "@workspace/ai/context7-tools";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { action, internalAction } from "./_generated/server";
import {
	type ChatToolConnection,
	chatToolConnectionValidator,
} from "./appConnections";
import { createResourceAccess } from "./domain";
import { refreshMcpSdkOAuthToken, startMcpSdkOAuth } from "./mcpOAuth";
import {
	OAuthRefreshRejectedError,
	type OAuthTokenRefreshOutcome,
	throwOAuthRefreshFailure,
} from "./oauthTokenRefresh";
import {
	verifyYandexCalendarConnection,
	YANDEX_CALENDAR_SERVER_ADDRESS,
} from "./yandexCalendar";
import { ZOOM_OAUTH_TOKEN_URL } from "./zoomOAuth";

const ZOOM_OAUTH_AUTHORIZE_URL = "https://zoom.us/oauth/authorize";
const TRAILING_SLASHES_PATTERN = /\/+$/u;
const TRAILING_SLASH_PATTERN = /\/$/u;

const yandexTrackerOrgTypeValidator = v.union(
	v.literal("x-org-id"),
	v.literal("x-cloud-org-id"),
);

const yandexTrackerConnectionResultValidator = v.object({
	sourceId: v.string(),
	provider: v.literal("yandex-tracker"),
	status: v.union(v.literal("connected"), v.literal("disconnected")),
	displayName: v.string(),
	orgType: yandexTrackerOrgTypeValidator,
	orgId: v.string(),
});

const yandexCalendarConnectionResultValidator = v.object({
	sourceId: v.string(),
	provider: v.literal("yandex-calendar"),
	status: v.union(v.literal("connected"), v.literal("disconnected")),
	displayName: v.string(),
	email: v.string(),
	serverAddress: v.string(),
	calendarHomePath: v.string(),
});

const jiraConnectionResultValidator = v.object({
	sourceId: v.string(),
	provider: v.literal("jira"),
	status: v.union(v.literal("connected"), v.literal("disconnected")),
	displayName: v.string(),
	baseUrl: v.string(),
	email: v.string(),
	accountId: v.optional(v.string()),
	webhookSecret: v.optional(v.string()),
	lastWebhookReceivedAt: v.optional(v.number()),
	lastMentionSyncAt: v.optional(v.number()),
});

const zoomOAuthStartResultValidator = v.object({
	authorizationUrl: v.string(),
});

const mcpOAuthStartResultValidator = v.object({
	authorizationUrl: v.string(),
});

const remoteHeaderMcpConnectionResultValidator = <TProvider extends "context7">(
	provider: TProvider,
) =>
	v.object({
		sourceId: v.string(),
		provider: v.literal(provider),
		status: v.union(v.literal("connected"), v.literal("disconnected")),
		displayName: v.string(),
		endpoint: v.string(),
	});

type YandexTrackerConnectionResult = {
	sourceId: string;
	provider: "yandex-tracker";
	status: "connected" | "disconnected";
	displayName: string;
	orgType: "x-org-id" | "x-cloud-org-id";
	orgId: string;
};

type YandexCalendarConnectionResult = {
	sourceId: string;
	provider: "yandex-calendar";
	status: "connected" | "disconnected";
	displayName: string;
	email: string;
	serverAddress: string;
	calendarHomePath: string;
};

type JiraConnectionResult = {
	sourceId: string;
	provider: "jira";
	status: "connected" | "disconnected";
	displayName: string;
	baseUrl: string;
	email: string;
	accountId?: string;
	webhookSecret?: string;
	lastWebhookReceivedAt?: number;
	lastMentionSyncAt?: number;
};

type ZoomOAuthStartResult = {
	authorizationUrl: string;
};

type McpOAuthStartResult = {
	authorizationUrl: string;
};

type RemoteHeaderMcpConnectionResult<TProvider extends "context7"> = {
	sourceId: string;
	provider: TProvider;
	status: "connected" | "disconnected";
	displayName: string;
	endpoint: string;
};

type McpOAuthRedirectProvider = Exclude<McpOAuthConnectionProvider, "zoom">;
type StandardRemoteMcpConnectionProvider = Exclude<
	RemoteMcpConnectionProvider,
	"zoom"
>;
type McpOAuthClientCredentials = {
	oauthClientId?: string;
	oauthClientSecret?: string;
};
type RemoteMcpOAuthConnectionInput = McpOAuthClientCredentials & {
	workspaceId: Id<"workspaces">;
	displayName: string;
	baseUrl: string;
	env: Record<string, string>;
};
type McpOAuthClient = {
	clientId: string;
	clientSecret?: string;
};
type McpSdkOAuthStart = Awaited<ReturnType<typeof startMcpSdkOAuth>>;

const ZOOM_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MCP_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const FIGMA_MCP_CLIENT_REVIEW_MESSAGE =
	"Figma only allows MCP clients listed in the Figma MCP Catalog to use the hosted remote server. Graneri needs Figma remote MCP access approval before this connection can be started.";

const getConvexSiteUrl = () => {
	const siteUrl = process.env.CONVEX_SITE_URL?.trim();

	if (!siteUrl) {
		throw new ConvexError({
			code: "OAUTH_NOT_CONFIGURED",
			message: "OAuth redirect URL is not configured.",
		});
	}

	return siteUrl.replace(TRAILING_SLASHES_PATTERN, "");
};

const getZoomOAuthRedirectUri = () =>
	`${getConvexSiteUrl()}/api/oauth/zoom/callback`;

const createMcpOAuthState = () => randomBytes(32).toString("hex");

const getMcpOAuthRedirectUri = (provider: McpOAuthRedirectProvider) =>
	`${getConvexSiteUrl()}/api/oauth/${provider}/callback`;

const getZoomOAuthConfig = (overrides: {
	oauthClientId?: string;
	oauthClientSecret?: string;
}) => {
	const oauthClientId =
		overrides.oauthClientId?.trim() || process.env.ZOOM_OAUTH_CLIENT_ID?.trim();
	const oauthClientSecret =
		overrides.oauthClientSecret?.trim() ||
		process.env.ZOOM_OAUTH_CLIENT_SECRET?.trim();

	if (!oauthClientId || !oauthClientSecret) {
		throw new ConvexError({
			code: "ZOOM_OAUTH_NOT_CONFIGURED",
			message: "Zoom OAuth is not configured.",
		});
	}

	return { oauthClientId, oauthClientSecret };
};

const OAUTH_REFRESH_SKEW_MS = 2 * 60 * 1000;
/**
 * Access-token lifetime assumed when a token endpoint omits `expires_in`.
 * Without it a stale `tokenExpiresAt` would force a refresh on every call.
 */
const OAUTH_ACCESS_TOKEN_FALLBACK_TTL_MS = 15 * 60 * 1000;

type OAuthRefreshedTokens = {
	accessToken: string;
	refreshToken?: string;
	expiresIn?: number;
};

type OAuthRefreshableConnection = {
	connectionId: Id<"appConnections">;
	ownerTokenIdentifier: string;
	workspaceId: Id<"workspaces">;
	oauthRefreshToken: string;
	tokenExpiresAt?: number;
};

const isOAuthRefreshDue = (connection: OAuthRefreshableConnection) =>
	!connection.tokenExpiresAt ||
	connection.tokenExpiresAt <= Date.now() + OAUTH_REFRESH_SKEW_MS;

/**
 * Exchanges one connection's refresh token and commits the result with
 * compare-and-set on the exchanged token. Failures stay isolated to this
 * connection: transient errors are logged and leave the row untouched, while a
 * definitive `invalid_grant` marks it as needing reauthorization. A superseded
 * commit means a concurrent refresh or reconnect already stored newer tokens,
 * which callers pick up by re-reading the connection.
 */
const refreshOAuthConnection = async (
	ctx: ActionCtx,
	provider: McpOAuthConnectionProvider,
	connection: OAuthRefreshableConnection,
	exchange: () => Promise<OAuthRefreshedTokens>,
) => {
	try {
		let outcome: OAuthTokenRefreshOutcome;
		try {
			const tokens = await exchange();
			const lifetimeMs =
				tokens.expiresIn && tokens.expiresIn > 0
					? tokens.expiresIn * 1000
					: OAUTH_ACCESS_TOKEN_FALLBACK_TTL_MS;
			outcome = {
				kind: "refreshed",
				oauthAccessToken: tokens.accessToken,
				...(tokens.refreshToken && { oauthRefreshToken: tokens.refreshToken }),
				tokenExpiresAt: Date.now() + lifetimeMs,
			};
		} catch (error) {
			if (!(error instanceof OAuthRefreshRejectedError)) {
				throw error;
			}
			outcome = { kind: "rejected" };
		}

		await ctx.runMutation(internal.appConnections.commitOAuthTokenRefresh, {
			connectionId: connection.connectionId,
			ownerTokenIdentifier: connection.ownerTokenIdentifier,
			workspaceId: connection.workspaceId,
			provider,
			exchangedRefreshToken: connection.oauthRefreshToken,
			outcome,
		});
	} catch (error) {
		console.error("OAuth token refresh failed", {
			provider,
			connectionId: connection.connectionId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
};

type ZoomRefreshResponse = {
	access_token?: unknown;
	refresh_token?: unknown;
	expires_in?: unknown;
};

const refreshZoomOAuthToken = async ({
	clientId,
	clientSecret,
	refreshToken,
}: {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}) => {
	const tokenUrl = `${ZOOM_OAUTH_TOKEN_URL}?${new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: refreshToken,
	})}`;

	const response = await fetch(tokenUrl, {
		method: "POST",
		headers: {
			Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
		},
	});

	if (!response.ok) {
		await throwOAuthRefreshFailure("Zoom OAuth refresh", response);
	}

	const tokenResponse = (await response.json()) as ZoomRefreshResponse;

	if (typeof tokenResponse.access_token !== "string") {
		throw new Error("Zoom OAuth refresh did not return an access token.");
	}

	return {
		accessToken: tokenResponse.access_token,
		refreshToken:
			typeof tokenResponse.refresh_token === "string"
				? tokenResponse.refresh_token
				: undefined,
		expiresIn:
			typeof tokenResponse.expires_in === "number"
				? tokenResponse.expires_in
				: undefined,
	};
};

const refreshZoomTokensForWorkspace = async (
	ctx: ActionCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
) => {
	const connections = await ctx.runQuery(
		internal.appConnections.getZoomOAuthConnectionsForWorkspace,
		{ ownerTokenIdentifier, workspaceId },
	);

	await Promise.all(
		connections.filter(isOAuthRefreshDue).map((connection) =>
			refreshOAuthConnection(ctx, "zoom", connection, () =>
				refreshZoomOAuthToken({
					clientId: connection.oauthClientId,
					clientSecret: connection.oauthClientSecret,
					refreshToken: connection.oauthRefreshToken,
				}),
			),
		),
	);
};

type OAuthMetadata = {
	authorization_endpoint?: unknown;
	token_endpoint?: unknown;
	registration_endpoint?: unknown;
};

type ProtectedResourceMetadata = {
	authorization_servers?: unknown;
};

type DynamicClientRegistrationResponse = {
	client_id?: unknown;
	client_secret?: unknown;
};

type McpOAuthTokenResponse = {
	access_token?: unknown;
	refresh_token?: unknown;
	expires_in?: unknown;
};

const base64UrlEncode = (value: Buffer) =>
	value
		.toString("base64")
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");

const createPkceVerifier = () => base64UrlEncode(randomBytes(32));

const createPkceChallenge = (verifier: string) =>
	base64UrlEncode(createHash("sha256").update(verifier).digest());

const discoverMcpOAuthMetadata = async (
	baseUrl: string,
	displayName: string,
) => {
	const mcpUrl = new URL(baseUrl);
	const resourceMetadataUrls = [
		new URL(`/.well-known/oauth-protected-resource${mcpUrl.pathname}`, mcpUrl),
		new URL("/.well-known/oauth-protected-resource", mcpUrl),
	];
	let resourceResponse: Response | undefined;

	for (const resourceMetadataUrl of resourceMetadataUrls) {
		resourceResponse = await fetch(resourceMetadataUrl, {
			headers: { Accept: "application/json" },
		});
		if (resourceResponse.ok) {
			break;
		}
	}

	if (!resourceResponse?.ok) {
		throw new Error(
			`${displayName} MCP OAuth resource discovery failed (${resourceResponse?.status ?? "unknown"}).`,
		);
	}

	const protectedResource =
		(await resourceResponse.json()) as ProtectedResourceMetadata;
	const authServerUrl =
		Array.isArray(protectedResource.authorization_servers) &&
		typeof protectedResource.authorization_servers[0] === "string"
			? protectedResource.authorization_servers[0]
			: "";

	if (!authServerUrl) {
		throw new Error(
			`${displayName} MCP OAuth discovery did not return an auth server.`,
		);
	}

	const authServer = new URL(authServerUrl);
	const authServerPath = authServer.pathname.replace(
		TRAILING_SLASH_PATTERN,
		"",
	);
	const metadataUrls = [
		new URL(
			`/.well-known/oauth-authorization-server${authServerPath === "/" ? "" : authServerPath}`,
			authServer.origin,
		),
		new URL("/.well-known/oauth-authorization-server", authServer.origin),
	];
	let metadataResponse: Response | undefined;

	for (const metadataUrl of metadataUrls) {
		metadataResponse = await fetch(metadataUrl, {
			headers: { Accept: "application/json" },
		});
		if (metadataResponse.ok) {
			break;
		}
	}

	if (!metadataResponse?.ok) {
		throw new Error(
			`${displayName} MCP OAuth metadata discovery failed (${metadataResponse?.status ?? "unknown"}).`,
		);
	}

	const metadata = (await metadataResponse.json()) as OAuthMetadata;

	if (
		typeof metadata.authorization_endpoint !== "string" ||
		typeof metadata.token_endpoint !== "string" ||
		typeof metadata.registration_endpoint !== "string"
	) {
		throw new Error(
			`${displayName} MCP OAuth metadata is missing required endpoints.`,
		);
	}

	return {
		authorizationEndpoint: metadata.authorization_endpoint,
		tokenEndpoint: metadata.token_endpoint,
		registrationEndpoint: metadata.registration_endpoint,
	};
};

const registerMcpOAuthClient = async ({
	registrationEndpoint,
	redirectUri,
	displayName,
}: {
	registrationEndpoint: string;
	redirectUri: string;
	displayName: string;
}) => {
	const response = await fetch(registrationEndpoint, {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			client_name: "Graneri",
			redirect_uris: [redirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});

	if (!response.ok) {
		const responseText = await response.text().catch(() => "");
		throw new Error(
			`${displayName} MCP OAuth client registration failed (${response.status}).${responseText ? ` ${responseText}` : ""}`,
		);
	}

	const registration =
		(await response.json()) as DynamicClientRegistrationResponse;

	if (typeof registration.client_id !== "string") {
		throw new Error(
			`${displayName} MCP OAuth client registration did not return a client ID.`,
		);
	}

	return {
		clientId: registration.client_id,
		clientSecret:
			typeof registration.client_secret === "string"
				? registration.client_secret
				: undefined,
	};
};

const refreshMcpOAuthToken = async ({
	baseUrl,
	clientId,
	clientSecret,
	refreshToken,
	displayName,
}: {
	baseUrl: string;
	clientId: string;
	clientSecret?: string;
	refreshToken: string;
	displayName: string;
}) => {
	const { tokenEndpoint } = await discoverMcpOAuthMetadata(
		baseUrl,
		displayName,
	);
	const params = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: refreshToken,
		client_id: clientId,
	});

	if (clientSecret) {
		params.set("client_secret", clientSecret);
	}

	const response = await fetch(tokenEndpoint, {
		method: "POST",
		headers: {
			Accept: "application/json",
			"Content-Type": "application/x-www-form-urlencoded",
			"User-Agent": "Graneri-MCP-Client/1.0",
		},
		body: params.toString(),
	});

	if (!response.ok) {
		await throwOAuthRefreshFailure(
			`${displayName} MCP OAuth refresh`,
			response,
		);
	}

	const tokenResponse = (await response.json()) as McpOAuthTokenResponse;

	if (typeof tokenResponse.access_token !== "string") {
		throw new Error(
			`${displayName} MCP OAuth refresh did not return an access token.`,
		);
	}

	return {
		accessToken: tokenResponse.access_token,
		refreshToken:
			typeof tokenResponse.refresh_token === "string"
				? tokenResponse.refresh_token
				: undefined,
		expiresIn:
			typeof tokenResponse.expires_in === "number"
				? tokenResponse.expires_in
				: undefined,
	};
};

const refreshMcpTokensForWorkspace = async (
	ctx: ActionCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	provider: McpOAuthRedirectProvider,
) => {
	const connections = await ctx.runQuery(
		internal.appConnections.getMcpOAuthConnectionsForWorkspace,
		{ ownerTokenIdentifier, workspaceId, provider },
	);
	const { displayName } = remoteMcpConnectionDefaults[provider];

	await Promise.all(
		connections.filter(isOAuthRefreshDue).map((connection) =>
			refreshOAuthConnection(ctx, provider, connection, () =>
				isMcpSdkOAuthConnectionProvider(provider)
					? refreshMcpSdkOAuthToken({
							baseUrl: connection.baseUrl,
							redirectUri: getMcpOAuthRedirectUri(provider),
							client: {
								clientId: connection.oauthClientId,
								...(connection.oauthClientSecret && {
									clientSecret: connection.oauthClientSecret,
								}),
							},
							authorizationServer: connection.oauthAuthorizationServer,
							refreshToken: connection.oauthRefreshToken,
							tokenExpiresAt: connection.tokenExpiresAt,
							displayName,
						})
					: refreshMcpOAuthToken({
							baseUrl: connection.baseUrl,
							clientId: connection.oauthClientId,
							...(connection.oauthClientSecret && {
								clientSecret: connection.oauthClientSecret,
							}),
							refreshToken: connection.oauthRefreshToken,
							displayName,
						}),
			),
		),
	);
};

const chatMcpOAuthRefreshProviders: McpOAuthRedirectProvider[] = [
	"figma",
	"jira-mcp",
	"notion",
	"posthog",
	"linear",
];

const isChatMcpOAuthRefreshProvider = (
	provider: ChatToolConnection["provider"],
): provider is McpOAuthRedirectProvider =>
	chatMcpOAuthRefreshProviders.some((candidate) => candidate === provider);

const refreshChatConnectionToken = async (
	ctx: ActionCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	provider: ChatToolConnection["provider"],
) => {
	if (provider === "zoom") {
		await refreshZoomTokensForWorkspace(ctx, ownerTokenIdentifier, workspaceId);
		return true;
	}
	if (isChatMcpOAuthRefreshProvider(provider)) {
		await refreshMcpTokensForWorkspace(
			ctx,
			ownerTokenIdentifier,
			workspaceId,
			provider,
		);
		return true;
	}
	return false;
};

const refreshChatConnectionTokensForWorkspace = async (
	ctx: ActionCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
) => {
	// Each provider refresh is isolated: one unavailable app must not remove
	// the healthy connections from the chat tool catalog.
	const results = await Promise.allSettled([
		...chatMcpOAuthRefreshProviders.map((provider) =>
			refreshMcpTokensForWorkspace(
				ctx,
				ownerTokenIdentifier,
				workspaceId,
				provider,
			),
		),
		refreshZoomTokensForWorkspace(ctx, ownerTokenIdentifier, workspaceId),
	]);
	for (const result of results) {
		if (result.status === "rejected") {
			console.error("OAuth connection inventory refresh failed", {
				error:
					result.reason instanceof Error
						? result.reason.message
						: String(result.reason),
			});
		}
	}
};

type JiraCurrentUserResponse = {
	accountId?: unknown;
};

const TRACKER_API_BASE_URL =
	process.env.TRACKER_API_BASE_URL ?? "https://api.tracker.yandex.net";

const normalizeJiraBaseUrl = (value: string) => {
	const trimmedValue = value.trim();

	let url: URL;

	try {
		url = new URL(trimmedValue);
	} catch {
		throw new ConvexError({
			code: "INVALID_CONNECTION_DETAILS",
			message: "Jira base URL must be a valid URL.",
		});
	}

	url.pathname = url.pathname.replace(TRAILING_SLASHES_PATTERN, "");
	url.search = "";
	url.hash = "";

	return url.toString().replace(TRAILING_SLASH_PATTERN, "");
};

const normalizeZoomMcpEndpoint = (value: string) => {
	const trimmedValue = value.trim();

	let url: URL;

	try {
		url = new URL(trimmedValue);
	} catch {
		throw new ConvexError({
			code: "INVALID_CONNECTION_DETAILS",
			message: "Zoom MCP endpoint must be a valid URL.",
		});
	}

	if (url.protocol !== "https:") {
		throw new ConvexError({
			code: "INVALID_CONNECTION_DETAILS",
			message: "Zoom MCP endpoint must use HTTPS.",
		});
	}

	url.hash = "";

	return url.toString();
};

const normalizeRemoteMcpEndpoint = (
	value: string,
	{
		provider,
		label,
	}: {
		provider: StandardRemoteMcpConnectionProvider;
		label: string;
	},
) => {
	const trimmedValue = value.trim();

	if (!trimmedValue) {
		throw new ConvexError({
			code: `${provider.toUpperCase()}_MCP_ENDPOINT_REQUIRED`,
			message: `${label} MCP endpoint is required.`,
		});
	}

	let url: URL;

	try {
		url = new URL(trimmedValue);
	} catch {
		throw new ConvexError({
			code: `${provider.toUpperCase()}_MCP_ENDPOINT_INVALID`,
			message: `${label} MCP endpoint must be a valid URL.`,
		});
	}

	if (url.protocol !== "https:") {
		throw new ConvexError({
			code: `${provider.toUpperCase()}_MCP_ENDPOINT_INVALID`,
			message: `${label} MCP endpoint must use HTTPS.`,
		});
	}

	url.hash = "";
	return url.toString();
};

const getJiraAuthHeader = (email: string, token: string) =>
	`Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;

const getTrackerHeaderName = (
	orgType: "x-org-id" | "x-cloud-org-id",
): "X-Org-Id" | "X-Cloud-Org-Id" =>
	orgType === "x-cloud-org-id" ? "X-Cloud-Org-Id" : "X-Org-Id";

const { requireIdentity } = createResourceAccess("app integrations");

const sanitizeRemoteMcpEnv = (env?: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(env ?? {})
			.map(([key, value]) => [key.trim(), value] as const)
			.filter(([key, value]) => key.length > 0 && value.length > 0),
	);

const filterRemoteMcpEnv = (env?: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(env ?? {}).filter(
			([key, value]) => key.trim().length > 0 && value.length > 0,
		),
	);

const getRequestedMcpOAuthClient = ({
	oauthClientId,
	oauthClientSecret,
}: McpOAuthClientCredentials): McpOAuthClient | undefined => {
	const clientId = oauthClientId?.trim();

	if (!clientId) {
		return undefined;
	}

	const clientSecret = oauthClientSecret?.trim();

	return {
		clientId,
		...(clientSecret && { clientSecret }),
	};
};

const persistMcpSdkOAuthState = async ({
	ctx,
	provider,
	ownerTokenIdentifier,
	workspaceId,
	displayName,
	baseUrl,
	env,
	client,
	oauthStart,
}: {
	ctx: ActionCtx;
	provider: McpSdkOAuthConnectionProvider;
	ownerTokenIdentifier: string;
	workspaceId: Id<"workspaces">;
	displayName: string;
	baseUrl: string;
	env: Record<string, string>;
	client: McpOAuthClient;
	oauthStart: McpSdkOAuthStart;
}) => {
	await ctx.runMutation(internal.appConnections.createMcpOAuthState, {
		provider,
		ownerTokenIdentifier,
		workspaceId,
		displayName,
		baseUrl,
		...(Object.keys(env).length > 0 && { env }),
		oauthClientId: client.clientId,
		...(client.clientSecret && { oauthClientSecret: client.clientSecret }),
		codeVerifier: oauthStart.codeVerifier,
		oauthAuthorizationServer: oauthStart.authorizationServer,
		state: oauthStart.state,
		expiresAt: Date.now() + MCP_OAUTH_STATE_TTL_MS,
	});
};

const startRemoteMcpOAuthConnection = async ({
	ctx,
	connection,
	provider,
	label,
	errorCode,
	errorMessage,
}: {
	ctx: ActionCtx;
	connection: RemoteMcpOAuthConnectionInput;
	provider: McpSdkOAuthConnectionProvider;
	label: string;
	errorCode: string;
	errorMessage: string;
}): Promise<McpOAuthStartResult> => {
	const identity = await requireIdentity(ctx);
	const redirectUri = getMcpOAuthRedirectUri(provider);
	const requestedClient = getRequestedMcpOAuthClient(connection);

	if (!redirectUri.startsWith("http")) {
		throw new ConvexError({
			code: errorCode,
			message: `${label} OAuth is not configured.`,
		});
	}

	let client: McpOAuthClient;
	let oauthStart: McpSdkOAuthStart;
	try {
		oauthStart = await startMcpSdkOAuth({
			baseUrl: connection.baseUrl,
			redirectUri,
			client: requestedClient,
			createState: createMcpOAuthState,
		});
		client = oauthStart.client;
	} catch (error) {
		console.error(`Failed to prepare ${label} MCP OAuth connection`, error);

		throw new ConvexError({
			code: errorCode,
			message: errorMessage,
		});
	}

	await persistMcpSdkOAuthState({
		ctx,
		provider,
		ownerTokenIdentifier: identity.tokenIdentifier,
		workspaceId: connection.workspaceId,
		displayName: connection.displayName,
		baseUrl: connection.baseUrl,
		env: connection.env,
		client,
		oauthStart,
	});

	return { authorizationUrl: oauthStart.authorizationUrl };
};

const remoteHeaderMcpConfigs = {
	context7: {
		defaultEndpoint: remoteMcpConnectionDefaults.context7.endpoint,
		defaultName: remoteMcpConnectionDefaults.context7.displayName,
		errorCode: "CONTEXT7_MCP_CONNECTION_FAILED",
		failedMessage: "Failed to connect Context7 MCP.",
		label: remoteMcpConnectionDefaults.context7.displayName,
		validateConnection: validateContext7McpConnection,
		upsert: internal.appConnections.upsertContext7,
	},
} as const;

const connectRemoteHeaderMcp = async <
	TProvider extends keyof typeof remoteHeaderMcpConfigs,
>(
	ctx: ActionCtx,
	args: {
		workspaceId: Id<"workspaces">;
		displayName: string;
		baseUrl: string;
		env?: Record<string, string>;
	},
	provider: TProvider,
): Promise<RemoteHeaderMcpConnectionResult<TProvider>> => {
	const config = remoteHeaderMcpConfigs[provider];
	const identity = await requireIdentity(ctx);
	const baseUrl = normalizeRemoteMcpEndpoint(
		args.baseUrl.trim() || config.defaultEndpoint,
		{
			provider,
			label: config.label,
		},
	);
	const displayName = args.displayName.trim() || config.defaultName;
	const env = sanitizeRemoteMcpEnv(args.env);
	const envArgs = Object.keys(env).length > 0 ? { env } : {};

	await ctx.runQuery(internal.workspaces.assertAccess, {
		ownerTokenIdentifier: identity.tokenIdentifier,
		workspaceId: args.workspaceId,
	});

	try {
		await config.validateConnection({
			baseUrl,
			displayName,
			...envArgs,
		});
	} catch (error) {
		console.error(`Failed to validate ${config.label} MCP connection`, error);
		throw new ConvexError({
			code: config.errorCode,
			message: config.failedMessage,
		});
	}

	return (await ctx.runMutation(config.upsert, {
		ownerTokenIdentifier: identity.tokenIdentifier,
		workspaceId: args.workspaceId,
		displayName,
		baseUrl,
		...envArgs,
	})) as RemoteHeaderMcpConnectionResult<TProvider>;
};

export const connectYandexTracker = action({
	args: {
		workspaceId: v.id("workspaces"),
		orgType: yandexTrackerOrgTypeValidator,
		orgId: v.string(),
		token: v.string(),
	},
	returns: yandexTrackerConnectionResultValidator,
	handler: async (ctx, args): Promise<YandexTrackerConnectionResult> => {
		const identity = await requireIdentity(ctx);
		const orgId = args.orgId.trim();
		const token = args.token.trim();

		if (!orgId || !token) {
			throw new ConvexError({
				code: "INVALID_CONNECTION_DETAILS",
				message: "Organization ID and OAuth token are required.",
			});
		}

		const response = await fetch(`${TRACKER_API_BASE_URL}/v3/myself`, {
			headers: {
				Authorization: `OAuth ${token}`,
				[getTrackerHeaderName(args.orgType)]: orgId,
			},
		});

		if (!response.ok) {
			const responseText = await response.text().catch(() => "");
			throw new ConvexError({
				code: "TRACKER_CONNECTION_FAILED",
				message: responseText.trim()
					? `Failed to connect Yandex Tracker: ${responseText.trim()}`
					: `Failed to connect Yandex Tracker (${response.status}).`,
			});
		}

		return await ctx.runMutation(internal.appConnections.upsertYandexTracker, {
			ownerTokenIdentifier: identity.tokenIdentifier,
			workspaceId: args.workspaceId,
			orgType: args.orgType,
			orgId,
			token,
		});
	},
});

export const connectYandexCalendar = action({
	args: {
		workspaceId: v.id("workspaces"),
		email: v.string(),
		password: v.string(),
	},
	returns: yandexCalendarConnectionResultValidator,
	handler: async (ctx, args): Promise<YandexCalendarConnectionResult> => {
		const identity = await requireIdentity(ctx);
		const email = args.email.trim().toLowerCase();
		const password = args.password.trim();

		if (!email || !password) {
			throw new ConvexError({
				code: "INVALID_CONNECTION_DETAILS",
				message: "Email and app password are required.",
			});
		}

		try {
			const verifiedConnection = await verifyYandexCalendarConnection({
				email,
				password,
				serverAddress: YANDEX_CALENDAR_SERVER_ADDRESS,
			});

			return await ctx.runMutation(
				internal.appConnections.upsertYandexCalendar,
				{
					ownerTokenIdentifier: identity.tokenIdentifier,
					workspaceId: args.workspaceId,
					email: verifiedConnection.email,
					password,
					serverAddress: verifiedConnection.serverAddress,
					calendarHomePath: verifiedConnection.calendarHomePath,
				},
			);
		} catch (error) {
			throw new ConvexError({
				code: "YANDEX_CALENDAR_CONNECTION_FAILED",
				message:
					error instanceof Error
						? error.message
						: "Failed to connect Yandex Calendar.",
			});
		}
	},
});

export const connectJira = action({
	args: {
		workspaceId: v.id("workspaces"),
		baseUrl: v.string(),
		email: v.string(),
		token: v.string(),
	},
	returns: jiraConnectionResultValidator,
	handler: async (ctx, args): Promise<JiraConnectionResult> => {
		const identity = await requireIdentity(ctx);
		const baseUrl = normalizeJiraBaseUrl(args.baseUrl);
		const email = args.email.trim().toLowerCase();
		const token = args.token.trim();

		if (!email || !token) {
			throw new ConvexError({
				code: "INVALID_CONNECTION_DETAILS",
				message: "Jira email and API token are required.",
			});
		}

		const response = await fetch(`${baseUrl}/rest/api/3/myself`, {
			headers: {
				Authorization: getJiraAuthHeader(email, token),
				Accept: "application/json",
			},
		});

		if (!response.ok) {
			const responseText = await response.text().catch(() => "");
			throw new ConvexError({
				code: "JIRA_CONNECTION_FAILED",
				message: responseText.trim()
					? `Failed to connect Jira: ${responseText.trim()}`
					: `Failed to connect Jira (${response.status}).`,
			});
		}

		const currentUser = (await response
			.json()
			.catch(() => null)) as JiraCurrentUserResponse | null;
		const accountId =
			currentUser && typeof currentUser.accountId === "string"
				? currentUser.accountId
				: undefined;

		return await ctx.runMutation(internal.appConnections.upsertJira, {
			ownerTokenIdentifier: identity.tokenIdentifier,
			workspaceId: args.workspaceId,
			baseUrl,
			email,
			token,
			...(accountId && { accountId }),
		});
	},
});

export const connectJiraMcp = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: mcpOAuthStartResultValidator,
	handler: async (ctx, args): Promise<McpOAuthStartResult> => {
		const defaults = remoteMcpConnectionDefaults["jira-mcp"];
		const baseUrl = normalizeRemoteMcpEndpoint(
			args.baseUrl.trim() || defaults.endpoint,
			{
				provider: "jira-mcp",
				label: defaults.displayName,
			},
		);

		return await startRemoteMcpOAuthConnection({
			ctx,
			provider: "jira-mcp",
			label: defaults.displayName,
			connection: {
				workspaceId: args.workspaceId,
				displayName: args.displayName.trim() || defaults.displayName,
				baseUrl,
				env: filterRemoteMcpEnv(args.env),
				oauthClientId: args.oauthClientId,
				oauthClientSecret: args.oauthClientSecret,
			},
			errorCode: "JIRA_MCP_OAUTH_NOT_CONFIGURED",
			errorMessage: "Failed to start Jira OAuth.",
		});
	},
});

export const connectContext7 = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
	},
	returns: remoteHeaderMcpConnectionResultValidator("context7"),
	handler: async (
		ctx,
		args,
	): Promise<RemoteHeaderMcpConnectionResult<"context7">> =>
		await connectRemoteHeaderMcp(ctx, args, "context7"),
});

export const connectFigma = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: mcpOAuthStartResultValidator,
	handler: async (): Promise<McpOAuthStartResult> => {
		throw new ConvexError({
			code: "FIGMA_MCP_CLIENT_REVIEW_REQUIRED",
			message: FIGMA_MCP_CLIENT_REVIEW_MESSAGE,
		});
	},
});

export const connectLinear = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: mcpOAuthStartResultValidator,
	handler: async (ctx, args): Promise<McpOAuthStartResult> => {
		const defaults = remoteMcpConnectionDefaults.linear;
		const baseUrl = normalizeRemoteMcpEndpoint(
			args.baseUrl.trim() || defaults.endpoint,
			{
				provider: "linear",
				label: defaults.displayName,
			},
		);

		return await startRemoteMcpOAuthConnection({
			ctx,
			provider: "linear",
			label: defaults.displayName,
			connection: {
				workspaceId: args.workspaceId,
				displayName: args.displayName.trim() || defaults.displayName,
				baseUrl,
				env: sanitizeRemoteMcpEnv(args.env),
				oauthClientId: args.oauthClientId,
				oauthClientSecret: args.oauthClientSecret,
			},
			errorCode: "LINEAR_MCP_OAUTH_NOT_CONFIGURED",
			errorMessage: "Failed to start Linear OAuth.",
		});
	},
});

export const connectPostHog = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: mcpOAuthStartResultValidator,
	handler: async (ctx, args): Promise<McpOAuthStartResult> => {
		const defaults = remoteMcpConnectionDefaults.posthog;
		const baseUrl = normalizeRemoteMcpEndpoint(args.baseUrl, {
			provider: "posthog",
			label: defaults.displayName,
		});

		return await startRemoteMcpOAuthConnection({
			ctx,
			provider: "posthog",
			label: defaults.displayName,
			connection: {
				workspaceId: args.workspaceId,
				displayName: args.displayName.trim() || defaults.displayName,
				baseUrl,
				env: filterRemoteMcpEnv(args.env),
				oauthClientId: args.oauthClientId,
				oauthClientSecret: args.oauthClientSecret,
			},
			errorCode: "POSTHOG_OAUTH_NOT_CONFIGURED",
			errorMessage: "Failed to start PostHog OAuth.",
		});
	},
});

export const connectNotion = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: mcpOAuthStartResultValidator,
	handler: async (ctx, args): Promise<McpOAuthStartResult> => {
		const defaults = remoteMcpConnectionDefaults.notion;
		const identity = await requireIdentity(ctx);
		const redirectUri = getMcpOAuthRedirectUri("notion");
		const baseUrl = normalizeRemoteMcpEndpoint(args.baseUrl, {
			provider: "notion",
			label: defaults.displayName,
		});
		const displayName = args.displayName.trim() || defaults.displayName;
		const env = filterRemoteMcpEnv(args.env);
		const requestedClient = getRequestedMcpOAuthClient(args);

		if (!redirectUri.startsWith("http")) {
			throw new ConvexError({
				code: "NOTION_OAUTH_NOT_CONFIGURED",
				message: "Notion OAuth is not configured.",
			});
		}

		let metadata: Awaited<ReturnType<typeof discoverMcpOAuthMetadata>>;
		let client: McpOAuthClient;
		try {
			metadata = await discoverMcpOAuthMetadata(baseUrl, defaults.displayName);
			client =
				requestedClient ??
				(await registerMcpOAuthClient({
					registrationEndpoint: metadata.registrationEndpoint,
					redirectUri,
					displayName: defaults.displayName,
				}));
		} catch (error) {
			console.error(
				`Failed to prepare ${defaults.displayName} MCP OAuth connection`,
				error,
			);
			throw new ConvexError({
				code: "NOTION_OAUTH_NOT_CONFIGURED",
				message: "Failed to start Notion OAuth.",
			});
		}

		const codeVerifier = createPkceVerifier();
		const codeChallenge = createPkceChallenge(codeVerifier);
		const state = createMcpOAuthState();

		await ctx.runMutation(internal.appConnections.createMcpOAuthState, {
			provider: "notion",
			ownerTokenIdentifier: identity.tokenIdentifier,
			workspaceId: args.workspaceId,
			displayName,
			baseUrl,
			...(Object.keys(env).length > 0 && { env }),
			oauthClientId: client.clientId,
			...(client.clientSecret && { oauthClientSecret: client.clientSecret }),
			oauthTokenEndpoint: metadata.tokenEndpoint,
			codeVerifier,
			state,
			expiresAt: Date.now() + MCP_OAUTH_STATE_TTL_MS,
		});

		const authorizationUrl = new URL(metadata.authorizationEndpoint);
		authorizationUrl.searchParams.set("response_type", "code");
		authorizationUrl.searchParams.set("client_id", client.clientId);
		authorizationUrl.searchParams.set("redirect_uri", redirectUri);
		authorizationUrl.searchParams.set("state", state);
		authorizationUrl.searchParams.set("code_challenge", codeChallenge);
		authorizationUrl.searchParams.set("code_challenge_method", "S256");
		authorizationUrl.searchParams.set("prompt", "consent");

		return { authorizationUrl: authorizationUrl.toString() };
	},
});

export const connectZoom = action({
	args: {
		workspaceId: v.id("workspaces"),
		displayName: v.string(),
		baseUrl: v.string(),
		env: v.optional(v.record(v.string(), v.string())),
		oauthClientId: v.optional(v.string()),
		oauthClientSecret: v.optional(v.string()),
	},
	returns: zoomOAuthStartResultValidator,
	handler: async (ctx, args): Promise<ZoomOAuthStartResult> => {
		const defaults = remoteMcpConnectionDefaults.zoom;
		const identity = await requireIdentity(ctx);
		const baseUrl = normalizeZoomMcpEndpoint(args.baseUrl);
		const displayName = args.displayName.trim() || defaults.displayName;
		const { oauthClientId, oauthClientSecret } = getZoomOAuthConfig({
			oauthClientId: args.oauthClientId,
			oauthClientSecret: args.oauthClientSecret,
		});
		const env = filterRemoteMcpEnv(args.env);

		const state = createMcpOAuthState();
		await ctx.runMutation(internal.appConnections.createMcpOAuthState, {
			provider: "zoom",
			ownerTokenIdentifier: identity.tokenIdentifier,
			workspaceId: args.workspaceId,
			displayName,
			baseUrl,
			env,
			oauthClientId,
			oauthClientSecret,
			state,
			expiresAt: Date.now() + ZOOM_OAUTH_STATE_TTL_MS,
		});

		const authorizationParams = new URLSearchParams({
			response_type: "code",
			client_id: oauthClientId,
			redirect_uri: getZoomOAuthRedirectUri(),
			state,
		});

		return {
			authorizationUrl: `${ZOOM_OAUTH_AUTHORIZE_URL}?${authorizationParams}`,
		};
	},
});

export const getForChatInternalWithFreshTokens = internalAction({
	args: {
		ownerTokenIdentifier: v.string(),
		workspaceId: v.id("workspaces"),
	},
	returns: v.array(chatToolConnectionValidator),
	handler: async (ctx, args): Promise<ChatToolConnection[]> => {
		await refreshChatConnectionTokensForWorkspace(
			ctx,
			args.ownerTokenIdentifier,
			args.workspaceId,
		);
		return await ctx.runQuery(internal.appConnections.getForChatInternal, {
			ownerTokenIdentifier: args.ownerTokenIdentifier,
			workspaceId: args.workspaceId,
		});
	},
});

export const getChatToolConnectionInternalWithFreshToken = internalAction({
	args: {
		ownerTokenIdentifier: v.string(),
		workspaceId: v.id("workspaces"),
		sourceId: v.string(),
	},
	returns: v.union(chatToolConnectionValidator, v.null()),
	handler: async (ctx, args): Promise<ChatToolConnection | null> => {
		const getConnection = async () => {
			const connections = await ctx.runQuery(
				internal.appConnections.getForChatInternal,
				{
					ownerTokenIdentifier: args.ownerTokenIdentifier,
					workspaceId: args.workspaceId,
				},
			);
			return (
				connections.find(
					(connection) => connection.sourceId === args.sourceId,
				) ?? null
			);
		};
		const connection = await getConnection();
		if (!connection) {
			return null;
		}

		if (
			await refreshChatConnectionToken(
				ctx,
				args.ownerTokenIdentifier,
				args.workspaceId,
				connection.provider,
			)
		) {
			return await getConnection();
		}

		return connection;
	},
});

export const prepareJiraMentionSync = action({
	args: {
		workspaceId: v.id("workspaces"),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const identity = await requireIdentity(ctx);
		const connection = await ctx.runQuery(
			internal.appConnections.getOwnedJiraConnectionInternal,
			{
				ownerTokenIdentifier: identity.tokenIdentifier,
				workspaceId: args.workspaceId,
			},
		);

		if (!connection) {
			return null;
		}

		let accountId = connection.accountId;

		if (!accountId) {
			const response = await fetch(`${connection.baseUrl}/rest/api/3/myself`, {
				headers: {
					Authorization: getJiraAuthHeader(connection.email, connection.token),
					Accept: "application/json",
				},
			});

			if (!response.ok) {
				const responseText = await response.text().catch(() => "");
				throw new ConvexError({
					code: "JIRA_CONNECTION_FAILED",
					message: responseText.trim()
						? `Failed to prepare Jira sync: ${responseText.trim()}`
						: `Failed to prepare Jira sync (${response.status}).`,
				});
			}

			const currentUser = (await response
				.json()
				.catch(() => null)) as JiraCurrentUserResponse | null;
			accountId =
				currentUser && typeof currentUser.accountId === "string"
					? currentUser.accountId
					: undefined;
		}

		await ctx.runMutation(internal.appConnections.ensureJiraSyncMetadata, {
			ownerTokenIdentifier: identity.tokenIdentifier,
			workspaceId: args.workspaceId,
			...(accountId && { accountId }),
		});

		return null;
	},
});
