import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { OAuthTokenRefreshOutcome } from "./oauthTokenRefresh";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const createWorkspace = async () => {
	const t = convexTest(schema, modules);
	const asOwner = t.withIdentity(ownerIdentity);
	const workspaceId = await t.run((ctx) =>
		ctx.db.insert("workspaces", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			name: "Workspace",
			normalizedName: "workspace",
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);

	return { asOwner, t, workspaceId };
};

test("PostHog settings include endpoint metadata for token-backed connections", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const connectionId = await t.run((ctx) =>
		ctx.db.insert("appConnections", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			provider: "posthog",
			status: "connected",
			displayName: "PostHog Cloud",
			baseUrl: "https://us.posthog.com/mcp",
			token: "access-token",
			accountId: "client-id",
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);

	const settings = await asOwner.query(api.appConnections.getPostHog, {
		workspaceId,
	});

	expect(settings).toEqual({
		sourceId: `app:${connectionId}`,
		provider: "posthog",
		status: "connected",
		displayName: "PostHog Cloud",
		endpoint: "https://us.posthog.com/mcp",
		oauthClientId: "client-id",
	});
});

test("PostHog settings are hidden until the connection has a token", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await t.run((ctx) =>
		ctx.db.insert("appConnections", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			provider: "posthog",
			status: "connected",
			displayName: "PostHog Cloud",
			baseUrl: "https://us.posthog.com/mcp",
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);

	const settings = await asOwner.query(api.appConnections.getPostHog, {
		workspaceId,
	});

	expect(settings).toBeNull();
});

test("chat sources expose connected MCP metadata without credentials", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const [posthogConnectionId, notionConnectionId, zoomConnectionId] =
		await t.run(async (ctx) => {
			const commonFields = {
				ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
				workspaceId,
				status: "connected" as const,
				token: "access-token",
				accountId: "client-id",
				envJson: JSON.stringify({ "X-Team": "growth" }),
				createdAt: 1_000,
				updatedAt: 1_000,
			};

			return await Promise.all([
				ctx.db.insert("appConnections", {
					...commonFields,
					provider: "posthog",
					displayName: "PostHog Cloud",
					baseUrl: "https://us.posthog.com/mcp",
				}),
				ctx.db.insert("appConnections", {
					...commonFields,
					provider: "notion",
					displayName: "Notion",
					baseUrl: "https://mcp.notion.com/mcp",
				}),
				ctx.db.insert("appConnections", {
					...commonFields,
					provider: "zoom",
					displayName: "Zoom",
					baseUrl: "https://mcp.zoom.us/mcp/zoom/streamable",
				}),
			]);
		});

	const selected = await asOwner.query(api.appConnections.listSources, {
		workspaceId,
	});

	expect(selected).toEqual(
		expect.arrayContaining([
			{
				id: `app:${posthogConnectionId}`,
				provider: "posthog",
				title: "PostHog Cloud",
				preview: "us.posthog.com",
			},
			{
				id: `app:${notionConnectionId}`,
				provider: "notion",
				title: "Notion",
				preview: "mcp.notion.com",
			},
			{
				id: `app:${zoomConnectionId}`,
				provider: "zoom",
				title: "Zoom",
				preview: "mcp.zoom.us",
			},
		]),
	);
	expect(selected).toHaveLength(3);
	expect(JSON.stringify(selected)).not.toContain("access-token");
	expect(JSON.stringify(selected)).not.toContain("X-Team");
});

test("MCP OAuth upsert preserves an existing optional client secret", async () => {
	const { t, workspaceId } = await createWorkspace();
	const initial = await t.mutation(internal.appConnections.upsertPostHog, {
		ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
		workspaceId,
		displayName: "PostHog Cloud",
		baseUrl: "https://us.posthog.com/mcp",
		oauthClientId: "client-id",
		oauthClientSecret: "client-secret",
		oauthAccessToken: "access-token",
		oauthRefreshToken: "refresh-token",
		tokenExpiresAt: 2_000,
	});

	const updated = await t.mutation(internal.appConnections.upsertPostHog, {
		ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
		workspaceId,
		displayName: "PostHog Cloud",
		baseUrl: "https://us.posthog.com/mcp",
		oauthClientId: "client-id",
		oauthAccessToken: "new-access-token",
		oauthRefreshToken: "new-refresh-token",
		tokenExpiresAt: 3_000,
	});
	const storedConnection = await t.run((ctx) => {
		const appConnectionId = ctx.db.normalizeId(
			"appConnections",
			initial.sourceId.slice("app:".length),
		);

		if (!appConnectionId) {
			throw new Error(`Invalid app connection source id ${initial.sourceId}`);
		}

		return ctx.db.get(appConnectionId);
	});

	expect(updated).toEqual(initial);
	expect(storedConnection).toMatchObject({
		accountId: "client-id",
		oauthClientSecret: "client-secret",
		token: "new-access-token",
		oauthRefreshToken: "new-refresh-token",
		tokenExpiresAt: 3_000,
	});
});

const insertZoomOAuthConnection = async (
	t: Awaited<ReturnType<typeof createWorkspace>>["t"],
	workspaceId: Awaited<ReturnType<typeof createWorkspace>>["workspaceId"],
) =>
	await t.run((ctx) =>
		ctx.db.insert("appConnections", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			provider: "zoom",
			status: "connected",
			displayName: "Zoom",
			baseUrl: "https://mcp.zoom.us/mcp/zoom/streamable",
			token: "access-0",
			accountId: "client-id",
			oauthClientSecret: "client-secret",
			oauthRefreshToken: "refresh-0",
			tokenExpiresAt: 1_000,
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);

test("a late OAuth refresh of a rotated refresh token cannot overwrite newer tokens", async () => {
	const { t, workspaceId } = await createWorkspace();
	const connectionId = await insertZoomOAuthConnection(t, workspaceId);
	const commit = (
		exchangedRefreshToken: string,
		outcome: OAuthTokenRefreshOutcome,
	) =>
		t.mutation(internal.appConnections.commitOAuthTokenRefresh, {
			connectionId,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			provider: "zoom",
			exchangedRefreshToken,
			outcome,
		});

	await expect(
		commit("refresh-0", {
			kind: "refreshed",
			oauthAccessToken: "access-a",
			oauthRefreshToken: "refresh-a",
			tokenExpiresAt: 50_000,
		}),
	).resolves.toBe("committed");
	// A racing refresh of the same, now rotated, token loses in either form.
	await expect(
		commit("refresh-0", {
			kind: "refreshed",
			oauthAccessToken: "access-b",
			oauthRefreshToken: "refresh-b",
			tokenExpiresAt: 60_000,
		}),
	).resolves.toBe("superseded");
	await expect(commit("refresh-0", { kind: "rejected" })).resolves.toBe(
		"superseded",
	);

	const connection = await t.run((ctx) => ctx.db.get(connectionId));
	expect(connection).toMatchObject({
		status: "connected",
		token: "access-a",
		oauthRefreshToken: "refresh-a",
		tokenExpiresAt: 50_000,
	});
});

test("a rejected OAuth refresh marks the connection as needing reauthorization", async () => {
	const { t, workspaceId } = await createWorkspace();
	const connectionId = await insertZoomOAuthConnection(t, workspaceId);
	const args = {
		connectionId,
		ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
		workspaceId,
		provider: "zoom" as const,
		exchangedRefreshToken: "refresh-0",
	};

	await t.mutation(internal.appConnections.commitOAuthTokenRefresh, {
		...args,
		outcome: { kind: "rejected" },
	});
	expect((await t.run((ctx) => ctx.db.get(connectionId)))?.status).toBe(
		"disconnected",
	);
	expect(
		await t.query(internal.appConnections.getForChatInternal, {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
		}),
	).toEqual([]);

	// The winning exchange of the same token committed after the racing
	// rejection restores the connection.
	await t.mutation(internal.appConnections.commitOAuthTokenRefresh, {
		...args,
		outcome: {
			kind: "refreshed",
			oauthAccessToken: "access-a",
			oauthRefreshToken: "refresh-a",
			tokenExpiresAt: 50_000,
		},
	});
	expect(await t.run((ctx) => ctx.db.get(connectionId))).toMatchObject({
		status: "connected",
		token: "access-a",
	});
});
