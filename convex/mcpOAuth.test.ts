import { expect, test } from "vitest";
import {
	exchangeMcpSdkOAuthCode,
	refreshMcpSdkOAuthToken,
	startMcpSdkOAuth,
} from "./mcpOAuth";
import { OAuthRefreshRejectedError } from "./oauthTokenRefresh";

const MCP_SERVER_URL = "https://mcp.example.com/mcp";
const AUTH_SERVER_ORIGIN = "https://auth.example.com";
const TOKEN_ENDPOINT = `${AUTH_SERVER_ORIGIN}/token`;
const REDIRECT_URI = "https://graneri.test/api/oauth/notion/callback";
const client = { clientId: "client-id" };

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

/** A rotating-refresh-token authorization server behind one MCP resource. */
const createOAuthServer = () => {
	const tokenRequests: URLSearchParams[] = [];
	let currentRefreshToken = "refresh-1";

	const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : input);

		if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
			return url.origin === new URL(MCP_SERVER_URL).origin
				? json({
						resource: MCP_SERVER_URL,
						authorization_servers: [AUTH_SERVER_ORIGIN],
					})
				: json({}, 404);
		}
		if (
			url.origin === AUTH_SERVER_ORIGIN &&
			url.pathname === "/.well-known/oauth-authorization-server"
		) {
			return json({
				issuer: AUTH_SERVER_ORIGIN,
				authorization_endpoint: `${AUTH_SERVER_ORIGIN}/authorize`,
				token_endpoint: TOKEN_ENDPOINT,
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
			});
		}
		if (url.href === TOKEN_ENDPOINT) {
			const body = new URLSearchParams(String(init?.body ?? ""));
			tokenRequests.push(body);
			const grantType = body.get("grant_type");
			if (
				grantType === "authorization_code" ||
				(grantType === "refresh_token" &&
					body.get("refresh_token") === currentRefreshToken)
			) {
				const generation = tokenRequests.length;
				currentRefreshToken = `refresh-${generation + 1}`;
				return json({
					access_token: `access-${generation}`,
					refresh_token: currentRefreshToken,
					token_type: "Bearer",
					expires_in: 3600,
				});
			}
			return json({ error: "invalid_grant" }, 400);
		}
		return json({}, 404);
	};

	return { fetchFn, tokenRequests };
};

const connect = async (fetchFn: typeof fetch) => {
	const start = await startMcpSdkOAuth({
		baseUrl: MCP_SERVER_URL,
		redirectUri: REDIRECT_URI,
		client,
		createState: () => "state-1",
		fetchFn,
	});
	const tokens = await exchangeMcpSdkOAuthCode({
		baseUrl: MCP_SERVER_URL,
		redirectUri: REDIRECT_URI,
		client,
		authorizationServer: start.authorizationServer,
		code: "code-1",
		codeVerifier: start.codeVerifier,
		state: start.state,
		displayName: "Notion",
		fetchFn,
	});
	return { authorizationServer: start.authorizationServer, tokens };
};

test("MCP SDK OAuth persists its authorization server and refreshes against it", async () => {
	const { fetchFn } = createOAuthServer();
	const { authorizationServer, tokens } = await connect(fetchFn);

	expect(authorizationServer).toEqual({
		authorizationServerUrl: `${AUTH_SERVER_ORIGIN}/`,
		tokenEndpoint: TOKEN_ENDPOINT,
	});
	expect(tokens).toMatchObject({
		accessToken: "access-1",
		refreshToken: "refresh-2",
	});

	await expect(
		refreshMcpSdkOAuthToken({
			baseUrl: MCP_SERVER_URL,
			redirectUri: REDIRECT_URI,
			client,
			authorizationServer,
			refreshToken: "refresh-2",
			tokenExpiresAt: undefined,
			displayName: "Notion",
			fetchFn,
		}),
	).resolves.toEqual({
		accessToken: "access-2",
		refreshToken: "refresh-3",
		expiresIn: 3600,
	});
});

test("an MCP SDK refresh rejected with invalid_grant requires reauthorization", async () => {
	const { fetchFn, tokenRequests } = createOAuthServer();
	const { authorizationServer } = await connect(fetchFn);
	const requestsBeforeRefresh = tokenRequests.length;

	await expect(
		refreshMcpSdkOAuthToken({
			baseUrl: MCP_SERVER_URL,
			redirectUri: REDIRECT_URI,
			client,
			authorizationServer,
			refreshToken: "refresh-stale",
			tokenExpiresAt: undefined,
			displayName: "Notion",
			fetchFn,
		}),
	).rejects.toBeInstanceOf(OAuthRefreshRejectedError);
	// The rejected token is not retried against the token endpoint.
	expect(tokenRequests.length - requestsBeforeRefresh).toBe(1);
});

test("legacy MCP SDK connections without a stored server need reauthorization only once expired", async () => {
	const { fetchFn, tokenRequests } = createOAuthServer();
	const legacyRefresh = (tokenExpiresAt: number | undefined) =>
		refreshMcpSdkOAuthToken({
			baseUrl: MCP_SERVER_URL,
			redirectUri: REDIRECT_URI,
			client,
			authorizationServer: undefined,
			refreshToken: "refresh-1",
			tokenExpiresAt,
			displayName: "Notion",
			fetchFn,
		});

	const transient = await legacyRefresh(undefined).catch((error) => error);
	expect(transient).toBeInstanceOf(Error);
	expect(transient).not.toBeInstanceOf(OAuthRefreshRejectedError);
	await expect(legacyRefresh(Date.now() - 1_000)).rejects.toBeInstanceOf(
		OAuthRefreshRejectedError,
	);
	expect(tokenRequests).toHaveLength(0);
});
