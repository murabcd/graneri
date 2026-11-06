import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { hostedChatAssistantRunIdHeader } from "@workspace/ai/hosted-chat-response-headers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceChatClient } from "@/hooks/use-workspace-chat-client";
import type { Id } from "../../../convex/_generated/dataModel";

const dependencies = vi.hoisted(() => ({
	convex: { query: vi.fn() },
	mutation: vi.fn(),
}));
vi.mock("convex/react", () => ({
	useConvex: () => dependencies.convex,
	useMutation: () => dependencies.mutation,
}));
vi.mock("@/lib/convex-token", () => ({
	getCachedConvexToken: async () => "test-token",
}));

const originalFetch = globalThis.fetch;
afterEach(() => {
	cleanup();
	globalThis.fetch = originalFetch;
});

describe("workspace client Stop acceptance", () => {
	it.each([
		"pending",
		"received",
	] as const)("stops the exact run through the real SDK and fetch when receipt is %s", async (receipt) => {
		let accept!: (response: Response) => void;
		const response = new Promise<Response>((resolve) => {
			accept = resolve;
		});
		const stopBodies: string[] = [];
		const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/chat/stop")) {
				stopBodies.push(String(init?.body));
				return Response.json({ ok: true });
			}
			return response;
		});
		globalThis.fetch = fetchMock;
		const { result, rerender } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		const client = result.current.chat;
		let sending!: Promise<void>;
		act(() => {
			sending = result.current.sendMessage({ text: "Stop this request" });
		});
		await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		rerender();
		expect(result.current.chat).toBe(client);
		let stopping: Promise<void> | undefined;
		if (receipt === "pending") {
			stopping = result.current.stopRequests(null);
			expect(stopBodies).toEqual([]);
		}
		await act(async () => {
			accept(
				new Response("data: [DONE]\n\n", {
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-exact",
					},
				}),
			);
			await sending;
		});
		await (stopping ?? result.current.stopRequests(null));
		expect(stopBodies).toHaveLength(1);
		expect(JSON.parse(stopBodies[0] ?? "{}")).toMatchObject({
			id: "chat-1",
			runId: "run-exact",
			workspaceId: "workspace-1",
		});
	});
});
