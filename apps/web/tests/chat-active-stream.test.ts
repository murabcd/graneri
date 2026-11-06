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
});
