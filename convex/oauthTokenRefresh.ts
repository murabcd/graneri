import { type Infer, v } from "convex/values";
import { z } from "zod";

/**
 * Authorization server that issued an MCP SDK OAuth connection's tokens
 * (`OAuthAuthorizationServerInformation` from `@ai-sdk/mcp`). The SDK binds
 * code exchange and every later refresh to it (RFC 9207 mix-up defense).
 */
export const oauthAuthorizationServerValidator = v.object({
	authorizationServerUrl: v.string(),
	tokenEndpoint: v.string(),
});

export type OAuthAuthorizationServer = Infer<
	typeof oauthAuthorizationServerValidator
>;

/** Result of one refresh-token exchange, committed with compare-and-set. */
export const oauthTokenRefreshOutcomeValidator = v.union(
	v.object({
		kind: v.literal("refreshed"),
		oauthAccessToken: v.string(),
		oauthRefreshToken: v.optional(v.string()),
		tokenExpiresAt: v.number(),
	}),
	v.object({ kind: v.literal("rejected") }),
);

export type OAuthTokenRefreshOutcome = Infer<
	typeof oauthTokenRefreshOutcomeValidator
>;

/**
 * The authorization server definitively rejected the stored refresh token (or
 * the connection can provably never refresh again), so only a new user
 * authorization can restore the connection.
 */
export class OAuthRefreshRejectedError extends Error {}

/** RFC 6749 section 5.2 token endpoint error body. */
const oauthTokenErrorResponseSchema = z.object({ error: z.string() });

const parseOAuthTokenErrorCode = (responseText: string) => {
	try {
		const parsed = oauthTokenErrorResponseSchema.safeParse(
			JSON.parse(responseText),
		);
		return parsed.success ? parsed.data.error : undefined;
	} catch {
		return undefined;
	}
};

/**
 * Throws for a failed refresh-token request. `invalid_grant` (which Zoom also
 * returns for a stale or superseded refresh token) is a definitive rejection;
 * every other failure is treated as transient.
 */
export const throwOAuthRefreshFailure = async (
	label: string,
	response: Response,
): Promise<never> => {
	const responseText = await response.text().catch(() => "");
	const message = `${label} failed (${response.status}).${responseText ? ` ${responseText}` : ""}`;

	if (
		(response.status === 400 || response.status === 401) &&
		parseOAuthTokenErrorCode(responseText) === "invalid_grant"
	) {
		throw new OAuthRefreshRejectedError(message);
	}

	throw new Error(message);
};
