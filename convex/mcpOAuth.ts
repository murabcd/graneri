import type { OAuthTokens } from "@ai-sdk/mcp";
import { auth as mcpSdkAuth } from "@ai-sdk/mcp";
import type { McpOAuthConnectionProvider } from "@workspace/ai/capability-metadata";
import {
	isMcpSdkOAuthConnectionProvider,
	remoteMcpConnectionDefaults,
} from "@workspace/ai/capability-metadata";
import { validateRemoteMcpConnection } from "@workspace/ai/remote-mcp-tools";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { oauthCallbackHtmlResponse } from "./oauthCallbackHtml";
import {
	type OAuthAuthorizationServer,
	OAuthRefreshRejectedError,
} from "./oauthTokenRefresh";

type McpOAuthProvider = Exclude<McpOAuthConnectionProvider, "zoom">;

/** Network seam for the SDK's discovery and token requests. */
type McpSdkFetch = NonNullable<Parameters<typeof mcpSdkAuth>[1]["fetchFn"]>;

type McpSdkOAuthClient = {
	clientId: string;
	clientSecret?: string;
};

type McpSdkOAuthTokenResult = {
	accessToken: string;
	refreshToken?: string;
	expiresIn?: number;
};

const mcpOAuthConnectionUpsertMutations = {
	figma: internal.appConnections.upsertFigma,
	"jira-mcp": internal.appConnections.upsertJiraMcp,
	linear: internal.appConnections.upsertLinear,
	notion: internal.appConnections.upsertNotion,
	posthog: internal.appConnections.upsertPostHog,
} as const;

const ensureUrlCanParse = () => {
	if (typeof URL.canParse === "function") {
		return;
	}

	URL.canParse = (value: string | URL, base?: string | URL) => {
		try {
			new URL(value, base);
			return true;
		} catch {
			return false;
		}
	};
};

const prepareMcpSdkAuth = () => {
	ensureUrlCanParse();
};

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const getConvexSiteUrl = () => process.env.CONVEX_SITE_URL?.trim() ?? "";

const getRedirectUri = (provider: McpOAuthProvider) =>
	`${getConvexSiteUrl()}/api/oauth/${provider}/callback`;

type McpTokenResponse = {
	access_token?: unknown;
	refresh_token?: unknown;
	expires_in?: unknown;
};

const getMcpSdkClientMetadata = (redirectUri: string) => ({
	redirect_uris: [redirectUri],
	client_name: "Graneri",
	grant_types: ["authorization_code", "refresh_token"],
	response_types: ["code"],
});

const toMcpSdkClientInformation = (client: McpSdkOAuthClient) => ({
	client_id: client.clientId,
	...(client.clientSecret && { client_secret: client.clientSecret }),
});

const toMcpSdkTokenResult = (
	tokens: OAuthTokens | undefined,
	displayName: string,
	action: string,
): McpSdkOAuthTokenResult => {
	if (!tokens?.access_token) {
		throw new Error(`${displayName} OAuth ${action} failed.`);
	}

	return {
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		expiresIn: tokens.expires_in,
	};
};

export const startMcpSdkOAuth = async ({
	baseUrl,
	redirectUri,
	client,
	createState,
	fetchFn,
}: {
	baseUrl: string;
	redirectUri: string;
	client?: McpSdkOAuthClient;
	createState: () => string;
	fetchFn?: McpSdkFetch;
}) => {
	prepareMcpSdkAuth();
	let authorizationUrl: string | undefined;
	let codeVerifier: string | undefined;
	let state: string | undefined;
	let authorizationServer: OAuthAuthorizationServer | undefined;
	let currentClient = client ?? { clientId: "" };

	const result = await mcpSdkAuth(
		{
			tokens: () => undefined,
			saveTokens: () => undefined,
			redirectToAuthorization: (url) => {
				authorizationUrl = url.toString();
			},
			saveCodeVerifier: (value) => {
				codeVerifier = value;
			},
			codeVerifier: () => codeVerifier ?? "",
			get redirectUrl() {
				return redirectUri;
			},
			get clientMetadata() {
				return getMcpSdkClientMetadata(redirectUri);
			},
			clientInformation: () =>
				currentClient.clientId
					? toMcpSdkClientInformation(currentClient)
					: undefined,
			saveClientInformation: (clientInformation) => {
				currentClient = {
					clientId: clientInformation.client_id,
					...(clientInformation.client_secret && {
						clientSecret: clientInformation.client_secret,
					}),
				};
			},
			state: () => {
				state = createState();
				return state;
			},
			saveState: (value) => {
				state = value;
			},
			// The SDK binds code exchange and every later refresh to the
			// authorization server discovered here (RFC 9207 mix-up defense).
			saveAuthorizationServerInformation: ({
				authorizationServerUrl,
				tokenEndpoint,
			}) => {
				authorizationServer = { authorizationServerUrl, tokenEndpoint };
			},
			validateResourceURL: async (serverUrl, resource) =>
				new URL(resource ?? serverUrl),
		},
		{ serverUrl: baseUrl, fetchFn },
	);

	if (
		result !== "REDIRECT" ||
		!authorizationUrl ||
		!codeVerifier ||
		!state ||
		!authorizationServer ||
		!currentClient.clientId
	) {
		throw new Error("MCP OAuth did not produce an authorization URL.");
	}

	return {
		authorizationUrl,
		codeVerifier,
		state,
		authorizationServer,
		client: currentClient,
	};
};

export const exchangeMcpSdkOAuthCode = async ({
	baseUrl,
	redirectUri,
	client,
	authorizationServer,
	code,
	codeVerifier,
	state,
	displayName,
	fetchFn,
}: {
	baseUrl: string;
	redirectUri: string;
	client: McpSdkOAuthClient;
	authorizationServer: OAuthAuthorizationServer;
	code: string;
	codeVerifier: string;
	state: string;
	displayName: string;
	fetchFn?: McpSdkFetch;
}) => {
	prepareMcpSdkAuth();
	let oauthTokens: OAuthTokens | undefined;

	const result = await mcpSdkAuth(
		{
			tokens: () => undefined,
			saveTokens: (tokens) => {
				oauthTokens = tokens;
			},
			redirectToAuthorization: () => undefined,
			saveCodeVerifier: () => undefined,
			codeVerifier: () => codeVerifier,
			get redirectUrl() {
				return redirectUri;
			},
			get clientMetadata() {
				return getMcpSdkClientMetadata(redirectUri);
			},
			clientInformation: () => toMcpSdkClientInformation(client),
			authorizationServerInformation: () => authorizationServer,
			storedState: () => state,
			validateResourceURL: async (serverUrl, resource) =>
				new URL(resource ?? serverUrl),
		},
		{
			serverUrl: baseUrl,
			authorizationCode: code,
			callbackState: state,
			fetchFn,
		},
	);

	if (result !== "AUTHORIZED") {
		throw new Error(`${displayName} OAuth authorization failed.`);
	}

	return toMcpSdkTokenResult(oauthTokens, displayName, "token exchange");
};

/**
 * Refreshes an MCP SDK OAuth connection against the authorization server that
 * issued its tokens. A definitive rejection (`invalid_grant`, or a revoked
 * client) throws {@link OAuthRefreshRejectedError}; anything else, including a
 * server error the SDK swallows into a redirect, is a transient failure.
 *
 * Connections stored before the server was persisted cannot be refreshed: the
 * SDK refuses to send a refresh token to an unverified server. They keep
 * working until their access token is known to have expired, after which they
 * need reauthorization.
 */
export const refreshMcpSdkOAuthToken = async ({
	baseUrl,
	redirectUri,
	client,
	authorizationServer,
	refreshToken,
	tokenExpiresAt,
	displayName,
	fetchFn,
}: {
	baseUrl: string;
	redirectUri: string;
	client: McpSdkOAuthClient;
	authorizationServer: OAuthAuthorizationServer | undefined;
	refreshToken: string;
	tokenExpiresAt: number | undefined;
	displayName: string;
	fetchFn?: McpSdkFetch;
}) => {
	if (!authorizationServer) {
		const message = `${displayName} OAuth connection has no stored authorization server and cannot refresh.`;
		if (tokenExpiresAt !== undefined && tokenExpiresAt <= Date.now()) {
			throw new OAuthRefreshRejectedError(message);
		}
		throw new Error(message);
	}

	prepareMcpSdkAuth();
	let oauthTokens: OAuthTokens | undefined;
	// The SDK invalidates tokens on `invalid_grant` and all credentials on a
	// revoked client before retrying; either means reauthorization is required.
	let credentialsRejected = false;

	let result: Awaited<ReturnType<typeof mcpSdkAuth>> | undefined;
	try {
		result = await mcpSdkAuth(
			{
				tokens: () =>
					credentialsRejected
						? undefined
						: {
								access_token: "",
								token_type: "Bearer",
								refresh_token: refreshToken,
							},
				saveTokens: (tokens) => {
					oauthTokens = tokens;
				},
				invalidateCredentials: (scope) => {
					if (scope === "tokens" || scope === "all") {
						credentialsRejected = true;
					}
				},
				redirectToAuthorization: () => undefined,
				saveCodeVerifier: () => undefined,
				codeVerifier: () => "",
				get redirectUrl() {
					return redirectUri;
				},
				get clientMetadata() {
					return getMcpSdkClientMetadata(redirectUri);
				},
				clientInformation: () => toMcpSdkClientInformation(client),
				authorizationServerInformation: () => authorizationServer,
				validateResourceURL: async (serverUrl, resource) =>
					new URL(resource ?? serverUrl),
			},
			{ serverUrl: baseUrl, fetchFn },
		);
	} catch (error) {
		if (!credentialsRejected) {
			throw error;
		}
	}

	if (credentialsRejected) {
		throw new OAuthRefreshRejectedError(
			`${displayName} OAuth refresh was rejected by the authorization server.`,
		);
	}
	if (result !== "AUTHORIZED") {
		throw new Error(`${displayName} OAuth refresh failed.`);
	}

	return toMcpSdkTokenResult(oauthTokens, displayName, "refresh");
};

const exchangeMcpOAuthCode = async ({
	clientId,
	clientSecret,
	code,
	codeVerifier,
	redirectUri,
	tokenEndpoint,
	displayName,
}: {
	clientId: string;
	clientSecret?: string;
	code: string;
	codeVerifier: string;
	redirectUri: string;
	tokenEndpoint: string;
	displayName: string;
}) => {
	const params = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		client_id: clientId,
		redirect_uri: redirectUri,
		code_verifier: codeVerifier,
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
		const responseText = await response.text().catch(() => "");
		throw new Error(
			`${displayName} OAuth token exchange failed (${response.status}).${responseText ? ` ${responseText}` : ""}`,
		);
	}

	const tokenResponse = (await response.json()) as McpTokenResponse;

	if (typeof tokenResponse.access_token !== "string") {
		throw new Error(
			`${displayName} OAuth token exchange did not return an access token.`,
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

export const handleMcpOAuthCallbackRequest = async (
	ctx: ActionCtx,
	request: Request,
	provider: McpOAuthProvider,
) => {
	const { displayName } = remoteMcpConnectionDefaults[provider];
	const url = new URL(request.url);
	const code = url.searchParams.get("code")?.trim();
	const state = url.searchParams.get("state")?.trim();
	const error = url.searchParams.get("error")?.trim();
	const errorDescription = url.searchParams.get("error_description")?.trim();

	if (error) {
		return oauthCallbackHtmlResponse(
			`${displayName} connection failed`,
			errorDescription || error,
			400,
		);
	}

	if (!code || !state) {
		return jsonResponse(
			{ message: `Missing ${displayName} OAuth code or state.` },
			400,
		);
	}

	const pendingState = await ctx.runMutation(
		internal.appConnections.consumeMcpOAuthState,
		{ provider, state },
	);

	if (!pendingState || pendingState.expiresAt < Date.now()) {
		return oauthCallbackHtmlResponse(
			`${displayName} connection expired`,
			`Start the ${displayName} connection again.`,
			400,
		);
	}

	const redirectUri = getRedirectUri(provider);
	if (!redirectUri.startsWith("http")) {
		return oauthCallbackHtmlResponse(
			`${displayName} connection failed`,
			"CONVEX_SITE_URL is not configured.",
			500,
		);
	}

	const {
		codeVerifier,
		oauthAuthorizationServer: authorizationServer,
		oauthTokenEndpoint: tokenEndpoint,
	} = pendingState;
	const client = {
		clientId: pendingState.oauthClientId,
		...(pendingState.oauthClientSecret && {
			clientSecret: pendingState.oauthClientSecret,
		}),
	};
	const exchangeCode = !codeVerifier
		? undefined
		: isMcpSdkOAuthConnectionProvider(provider)
			? authorizationServer &&
				(() =>
					exchangeMcpSdkOAuthCode({
						baseUrl: pendingState.baseUrl,
						redirectUri,
						client,
						authorizationServer,
						code,
						codeVerifier,
						state: pendingState.state,
						displayName,
					}))
			: tokenEndpoint &&
				(() =>
					exchangeMcpOAuthCode({
						...client,
						code,
						codeVerifier,
						redirectUri,
						tokenEndpoint,
						displayName,
					}));

	if (!exchangeCode) {
		return oauthCallbackHtmlResponse(
			`${displayName} connection failed`,
			`${displayName} OAuth state is incomplete.`,
			500,
		);
	}

	try {
		const tokens = await exchangeCode();
		const env = pendingState.envJson
			? (JSON.parse(pendingState.envJson) as Record<string, string>)
			: undefined;

		await validateRemoteMcpConnection({
			provider,
			displayName,
			baseUrl: pendingState.baseUrl,
			...(env && { env }),
			oauthClientId: pendingState.oauthClientId,
			oauthAccessToken: tokens.accessToken,
		});

		await ctx.runMutation(mcpOAuthConnectionUpsertMutations[provider], {
			ownerTokenIdentifier: pendingState.ownerTokenIdentifier,
			workspaceId: pendingState.workspaceId,
			displayName: pendingState.displayName,
			baseUrl: pendingState.baseUrl,
			...(env && { env }),
			oauthClientId: pendingState.oauthClientId,
			...(pendingState.oauthClientSecret && {
				oauthClientSecret: pendingState.oauthClientSecret,
			}),
			oauthAccessToken: tokens.accessToken,
			...(tokens.refreshToken && { oauthRefreshToken: tokens.refreshToken }),
			...(tokens.expiresIn && {
				tokenExpiresAt: Date.now() + tokens.expiresIn * 1000,
			}),
			...(authorizationServer && {
				oauthAuthorizationServer: authorizationServer,
			}),
		});
	} catch (connectionError) {
		console.error(
			`Failed to complete ${displayName} OAuth connection`,
			connectionError,
		);
		return oauthCallbackHtmlResponse(
			`${displayName} connection failed`,
			`Graneri could not complete the ${displayName} connection.`,
			500,
		);
	}

	return oauthCallbackHtmlResponse(
		`${displayName} connected`,
		"You can close this window and return to Graneri.",
	);
};
