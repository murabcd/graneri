import { act, cleanup, renderHook } from "@testing-library/react";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import {
	type ResubmitChatTurn,
	useUnconfirmedChatSubmissionOwner,
} from "../src/hooks/use-unconfirmed-chat-submission-owner";
import type { ChatSendOutcome } from "../src/lib/chat-send";
import type { SendChatTurn } from "../src/lib/chat-submit-session";
import {
	getUnconfirmedChatSubmissionScope,
	listUnconfirmedChatIds,
	listUnconfirmedChatSubmissions,
} from "../src/lib/unconfirmed-chat-submissions";

const workspaceId = "workspace-1" as Id<"workspaces">;
const body = {
	...DEFAULT_CHAT_SETTINGS,
	convexToken: "secret-token",
	localCapabilitySession: null,
	projectId: null,
	timezone: "UTC",
	workspaceId,
} as Parameters<SendChatTurn>[1]["body"];

// The ids the store holds for a chat, in send order.
const storedIds = (chatId: string) =>
	listUnconfirmedChatSubmissions(
		getUnconfirmedChatSubmissionScope({ chatId, workspaceId }),
	).map((submission) => submission.input.messageId);

let chatCount = 0;
const renderOwner = (chatId: string, persistedMessages: UIMessage[] = []) => {
	const resendMessage = vi.fn<
		Parameters<typeof useUnconfirmedChatSubmissionOwner>[0]["resendMessage"]
	>(async () => "accepted");
	const rollbackOptimisticMessage = vi.fn();
	const hook = renderHook(
		({ persisted }) =>
			useUnconfirmedChatSubmissionOwner({
				chatId,
				persistedMessages: persisted,
				resendMessage,
				rollbackOptimisticMessage,
				workspaceId,
			}),
		{ initialProps: { persisted: persistedMessages } },
	);
	return { ...hook, resendMessage, rollbackOptimisticMessage };
};

// A first send whose acceptance receipt never arrived.
const failSend = async (
	chatId: string,
	message = { messageId: "message-a", text: "Question A" },
) => {
	const owner = renderOwner(chatId);
	const send = owner.result.current.trackSubmission(async () => "unconfirmed");
	await act(async () => {
		await expect(send(message, { body })).resolves.toBe("unconfirmed");
	});
	return owner;
};

const nextChatId = () => {
	chatCount += 1;
	return `chat-${chatCount}`;
};

afterEach(() => {
	cleanup();
});

describe("useUnconfirmedChatSubmissionOwner", () => {
	it("keeps an unconfirmed message across a reload, under its own id", async () => {
		const chatId = nextChatId();
		const first = await failSend(chatId);
		first.unmount();

		const reloaded = renderOwner(chatId);

		expect(reloaded.result.current.messages).toEqual([
			{
				id: "message-a",
				role: "user",
				metadata: undefined,
				parts: [{ type: "text", text: "Question A" }],
			},
		]);
		// The chat address stays valid although no chat was saved yet.
		expect(listUnconfirmedChatIds(workspaceId)).toContain(chatId);
	});

	it("treats a send still in flight as pending, not unconfirmed", async () => {
		const chatId = nextChatId();
		const owner = renderOwner(chatId);
		let failInFlight!: () => void;
		const inFlight = new Promise<ChatSendOutcome>((resolve) => {
			failInFlight = () => resolve("unconfirmed");
		});
		const send = owner.result.current.trackSubmission(() => inFlight);
		let sent!: Promise<unknown>;
		act(() => {
			sent = send({ messageId: "message-a", text: "Question A" }, { body });
		});

		// Stored durably, but no error or Retry while it is in flight.
		expect(storedIds(chatId)).toEqual(["message-a"]);
		expect(owner.result.current.unconfirmedSubmissions).toEqual([]);

		await act(async () => {
			failInFlight();
			await expect(sent).resolves.toBe("unconfirmed");
		});
		expect(
			owner.result.current.unconfirmedSubmissions.map(
				(submission) => submission.input.messageId,
			),
		).toEqual(["message-a"]);
	});

	it("keeps a turn Stop interrupted unsent, durable and retryable as itself", () => {
		const chatId = nextChatId();
		const owner = renderOwner(chatId);
		act(() => {
			owner.result.current.keepUnsent(
				{ messageId: "message-s", text: "Stopped follow-up" },
				{ body },
			);
		});
		owner.unmount();

		const reloaded = renderOwner(chatId);
		expect(
			reloaded.result.current.unconfirmedSubmissions.map(
				(submission) => submission.input.messageId,
			),
		).toEqual(["message-s"]);
		expect(
			reloaded.result.current.messages.map((message) => message.id),
		).toEqual(["message-s"]);
	});

	it("never stores the token", async () => {
		const chatId = nextChatId();
		await failSend(chatId);

		const stored = window.localStorage.getItem(
			`graneri:unconfirmed-chat-submissions:${workspaceId}:${chatId}`,
		);
		expect(stored).toContain("message-a");
		expect(stored).not.toContain("secret-token");
	});

	it("retries every unconfirmed message once, oldest first, under its own id", async () => {
		const chatId = nextChatId();
		const owner = renderOwner(chatId);
		act(() => {
			for (const [messageId, text] of [
				["message-a", "A"],
				["message-b", "B"],
				["message-c", "C"],
			] as const) {
				owner.result.current.keepUnsent({ messageId, text }, { body });
			}
		});
		const order: string[] = [];
		let finish!: () => void;
		const pending = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const submit: ResubmitChatTurn = async (submission, { send }) => {
			order.push(submission.input.messageId);
			if (submission.input.messageId !== "message-a") {
				await pending;
				return { status: "queued" };
			}
			await send(
				{ messageId: "message-a", text: submission.message.text },
				{ body },
			);
			return { status: "sent" };
		};
		let retry!: Promise<void>;
		act(() => {
			retry = owner.result.current.resubmitAll(submit);
		});
		// A second Retry while they run repeats nothing, and none shows as
		// unconfirmed meanwhile.
		await act(() => owner.result.current.resubmitAll(submit));
		expect(owner.result.current.unconfirmedSubmissions).toEqual([]);
		await act(async () => {
			finish();
			await retry;
		});

		expect(order).toEqual(["message-a", "message-b", "message-c"]);
		expect(owner.resendMessage).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: "message-a" }),
			expect.objectContaining({ messageId: "message-a" }),
			{ body },
		);
		// Sent or queued, each is owned elsewhere now.
		expect(storedIds(chatId)).toEqual([]);
	});

	it("keeps the batch guarded until every turn settles, then reports the failure", async () => {
		const chatId = nextChatId();
		const owner = renderOwner(chatId);
		act(() => {
			owner.result.current.keepUnsent(
				{ messageId: "message-a", text: "A" },
				{ body },
			);
			owner.result.current.keepUnsent(
				{ messageId: "message-b", text: "B" },
				{ body },
			);
		});
		const failure = new Error("Preparation failed");
		let settleB!: () => void;
		const bSettles = new Promise<void>((resolve) => {
			settleB = resolve;
		});
		const calls: string[] = [];
		const submit: ResubmitChatTurn = async (submission, { holdBack }) => {
			calls.push(submission.input.messageId);
			if (submission.input.messageId === "message-a") {
				// The turn holds back the rest before it settles.
				holdBack.abort();
				throw failure;
			}
			await bSettles;
			expect(holdBack.signal.aborted).toBe(true);
			return { status: "canceled" };
		};
		let retry!: Promise<void>;
		act(() => {
			retry = owner.result.current.resubmitAll(submit);
		});
		const rejected = expect(retry).rejects.toBe(failure);
		// A has failed, but B is still settling: a second Retry repeats nothing.
		await act(() => owner.result.current.resubmitAll(submit));
		expect(calls).toEqual(["message-a", "message-b"]);
		expect(owner.result.current.unconfirmedSubmissions).toEqual([]);

		await act(async () => {
			settleB();
			await rejected;
		});
		// Both stay, in order, and the next Retry can send them.
		expect(
			owner.result.current.unconfirmedSubmissions.map(
				(submission) => submission.input.messageId,
			),
		).toEqual(["message-a", "message-b"]);
	});

	it("keeps send order when the first retry fails again, so the next Retry starts with it", async () => {
		const chatId = nextChatId();
		const owner = renderOwner(chatId);
		const ids = ["message-a", "message-b", "message-c", "message-d"];
		act(() => {
			for (const messageId of ids) {
				owner.result.current.keepUnsent(
					{ messageId, text: messageId },
					{ body },
				);
			}
		});
		owner.resendMessage.mockResolvedValueOnce("unconfirmed");
		const order: string[] = [];
		const submit: ResubmitChatTurn = async (submission, { holdBack, send }) => {
			const { messageId } = submission.input;
			order.push(messageId);
			if (messageId !== "message-a") return { status: "canceled" };
			// The real send path re-saves A before dispatch.
			if (
				(await send({ messageId, text: messageId }, { body })) === "accepted"
			) {
				return { status: "sent" };
			}
			holdBack.abort();
			return { status: "unsent" };
		};
		await act(() => owner.result.current.resubmitAll(submit));

		const storedIds = () =>
			owner.result.current.unconfirmedSubmissions.map(
				(submission) => submission.input.messageId,
			);
		expect(storedIds()).toEqual(ids);
		order.length = 0;
		await act(() => owner.result.current.resubmitAll(submit));
		expect(order[0]).toBe("message-a");
	});

	it("clears the record once the saved history has the message", async () => {
		const chatId = nextChatId();
		const owner = await failSend(chatId);

		owner.rerender({
			persisted: [
				{
					id: "message-a",
					role: "user",
					parts: [{ type: "text", text: "Question A" }],
				},
			],
		});

		expect(storedIds(chatId)).toEqual([]);
		expect(owner.result.current.messages).toEqual([]);
	});

	it("discards an unconfirmed message that was never saved", async () => {
		const chatId = nextChatId();
		const owner = await failSend(chatId);

		act(() => {
			expect(owner.result.current.discard("message-a")).toBe(true);
		});

		expect(storedIds(chatId)).toEqual([]);
		expect(owner.rollbackOptimisticMessage).toHaveBeenCalledWith("message-a");
	});

	it("keeps a files-only message", async () => {
		const chatId = nextChatId();
		const owner = await failSend(chatId, { messageId: "message-f", text: "" });

		expect(owner.result.current.messages.map((message) => message.id)).toEqual([
			"message-f",
		]);
	});

	it("drops a record whose request no longer parses", () => {
		const chatId = nextChatId();
		window.localStorage.setItem(
			`graneri:unconfirmed-chat-submissions:${workspaceId}:${chatId}`,
			JSON.stringify([
				{
					createdAt: 1,
					input: {
						filesJson: "[]",
						messageId: "message-x",
						requestBodyJson: "{}",
						text: "Broken",
					},
				},
			]),
		);

		expect(renderOwner(chatId).result.current.messages).toEqual([]);
	});

	it("picks up a record another tab cleared", async () => {
		const chatId = nextChatId();
		const owner = await failSend(chatId);
		const key = `graneri:unconfirmed-chat-submissions:${workspaceId}:${chatId}`;

		act(() => {
			window.localStorage.removeItem(key);
			window.dispatchEvent(new StorageEvent("storage", { key }));
		});

		expect(owner.result.current.messages).toEqual([]);
	});
});
