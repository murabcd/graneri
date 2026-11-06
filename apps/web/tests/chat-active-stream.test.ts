import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { stopChatRun } from "../src/lib/chat-active-stream";

const tokenMocks = vi.hoisted(() => ({
	getCachedConvexToken: vi.fn(),
}));

vi.mock("../src/lib/convex-token", () => ({
	getCachedConvexToken: tokenMocks.getCachedConvexToken,
}));

vi.mock("../src/lib/runtime-config", () => ({
	getHostedApiUrl: () => "/api/chat/stop",
}));

const workspaceId = "workspace-1" as Id<"workspaces">;
const runId = "run-1" as Id<"assistantRuns">;

describe("chat active stream client controls", () => {
	beforeEach(() => {
		tokenMocks.getCachedConvexToken.mockReset();
	});

	it("rejects stop requests before HTTP when the Convex token is missing", async () => {
		const fetchChatStop = vi.fn<typeof fetch>();
		tokenMocks.getCachedConvexToken.mockResolvedValue(null);

		await expect(
			stopChatRun({
				chatId: "chat-1",
				fetchChatStop,
				runId,
				workspaceId,
			}),
		).rejects.toThrow("Cannot stop chat stream without a Convex token.");

		expect(fetchChatStop).not.toHaveBeenCalled();
	});

	it("names the exact run to stop", async () => {
		const fetchChatStop = vi.fn<typeof fetch>(
			async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
		);
		tokenMocks.getCachedConvexToken.mockResolvedValue("token-1");

		await stopChatRun({ chatId: "chat-1", fetchChatStop, runId, workspaceId });

		expect(JSON.parse(String(fetchChatStop.mock.calls[0]?.[1]?.body))).toEqual({
			convexToken: "token-1",
			id: "chat-1",
			runId,
			workspaceId,
		});
	});
});
