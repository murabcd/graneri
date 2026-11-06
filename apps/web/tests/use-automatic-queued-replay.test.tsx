import { act, cleanup, renderHook } from "@testing-library/react";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import {
	hostedChatReplayAcceptedHeader,
	hostedChatReplayQueuedMessageIdHeader,
} from "@workspace/ai/hosted-chat-response-headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { useAutomaticQueuedReplay } from "../src/hooks/use-automatic-queued-replay";
import { useQueuedChatSession } from "../src/hooks/use-queued-chat-session";

const backend = vi.hoisted(() => ({
	token: vi.fn<() => Promise<string | null>>(),
	mutation: vi.fn(),
	convex: { query: vi.fn() },
}));
vi.mock("convex/react", () => ({
	useConvex: () => backend.convex,
	useMutation: () => backend.mutation,
}));
vi.mock("../src/lib/convex-token", () => ({
	getCachedConvexToken: backend.token,
}));

const workspaceId = "workspace-1" as Id<"workspaces">;
const chatId = "chat-1";
const head = {
	_id: "queued-row-1" as Id<"assistantQueuedMessages">,
	_creationTime: 1,
	claimVersion: 0,
	chatId: "chat-doc-1" as Id<"chats">,
	createdAt: 1,
	messageId: "queued-message-1",
	ownerTokenIdentifier: "owner",
	filesJson: "[]",
	requestBodyJson: JSON.stringify({
		...DEFAULT_CHAT_SETTINGS,
		localCapabilitySession: null,
		projectId: null,
		timezone: "UTC",
	}),
	runId: "run-1" as Id<"assistantRuns">,
	status: "queued" as const,
	text: "Follow-up",
	updatedAt: 1,
	workspaceId,
};

// The server accepts the replay; the reply itself arrives through Convex.
const acceptedReplayResponse = () =>
	new Response("", {
		status: 200,
		headers: {
			"Content-Type": "text/event-stream",
			[hostedChatReplayAcceptedHeader]: "true",
			[hostedChatReplayQueuedMessageIdHeader]: head._id,
		},
	});

const originalFetch = globalThis.fetch;
const fetchMock = vi.fn<typeof fetch>();

const renderVisibleSession = () =>
	renderHook(() =>
		useQueuedChatSession({
			activeRunId: null,
			scopeKey: `${workspaceId}:${chatId}`,
		}),
	);

beforeEach(() => {
	globalThis.fetch = fetchMock;
});

afterEach(() => {
	cleanup();
	globalThis.fetch = originalFetch;
	vi.clearAllMocks();
});

describe("useAutomaticQueuedReplay", () => {
	it("publishes nothing when the head unmounts during the token wait", async () => {
		let resolveToken!: (token: string) => void;
		backend.token.mockReturnValue(
			new Promise((resolve) => {
				resolveToken = resolve;
			}),
		);
		// The open chat keeps the shared session for this scope connected.
		const visible = renderVisibleSession();
		// The dispatcher mounts for the head, then unmounts while the token
		// request is still in flight (the row left the head: deleted or edited).
		const replay = renderHook(() => useAutomaticQueuedReplay(head, chatId));
		replay.unmount();

		await act(async () => {
			resolveToken("token");
		});

		// A canceled replay never reached the transport, so it must not leave a
		// pending bubble: nothing would reconcile it once the row is gone.
		expect(fetchMock).not.toHaveBeenCalled();
		expect(visible.result.current.snapshot.sending).toBeNull();
		expect(visible.result.current.snapshot.pendingMessages.size).toBe(0);
	});

	it("keeps a send that already reached the transport when the head unmounts", async () => {
		backend.token.mockResolvedValue("token");
		let respond!: (response: Response) => void;
		fetchMock.mockReturnValue(
			new Promise((resolve) => {
				respond = resolve;
			}),
		);
		const visible = renderVisibleSession();
		const replay = renderHook(() => useAutomaticQueuedReplay(head, chatId));
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		const signal = fetchMock.mock.calls[0]?.[1]?.signal;

		replay.unmount();
		await act(async () => {
			respond(acceptedReplayResponse());
		});

		// Leaving the head does not abort the request the server is accepting,
		// and the accepted message stays pending until it is saved.
		expect(signal?.aborted ?? false).toBe(false);
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(visible.result.current.snapshot.acceptedIds.has(head._id)).toBe(
			true,
		);
		expect(
			visible.result.current.snapshot.pendingMessages.get(head._id)?.id,
		).toBe(head.messageId);
	});
});
