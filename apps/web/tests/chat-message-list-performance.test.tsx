import type { MarkdownProps } from "@pierre/words/react";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@workspace/ui/components/tooltip";
import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMessageListContent } from "../src/components/chat/message-list";
import ChatMessages from "../src/components/chat/messages";
import NoteChatMessages from "../src/components/note/note-chat-messages";
import { ChatThreadTestFrame } from "./helpers/chat-thread-test-frame";

const markdownRenderCounts = new Map<string, number>();

vi.mock("@pierre/words/react", () => ({
	Markdown: ({
		children = "",
		isAnimating,
		mode,
	}: Pick<MarkdownProps, "children" | "isAnimating" | "mode">) => {
		markdownRenderCounts.set(
			children,
			(markdownRenderCounts.get(children) ?? 0) + 1,
		);

		return (
			<div
				data-animating={isAnimating === true ? "true" : "false"}
				data-mode={mode}
				data-testid="markdown"
			>
				{children}
			</div>
		);
	},
}));

const createTextMessage = ({
	id,
	metadata,
	role,
	text,
}: {
	id: string;
	metadata?: UIMessage["metadata"];
	role: UIMessage["role"];
	text: string;
}): UIMessage => ({
	id,
	metadata,
	role,
	parts: [{ type: "text", text }],
});

const expectCanonicalChatThreadRows = () => {
	const lists = document.querySelectorAll('[data-slot="chat-message-list"]');
	expect(lists.length).toBeGreaterThan(0);
	for (const list of lists) {
		expect(list.children.length).toBeGreaterThan(0);
		for (const child of list.children) {
			expect(child.getAttribute("data-slot")).toBe("chat-thread-item");
		}
	}
};

describe("ChatMessageListContent performance", () => {
	afterEach(() => {
		cleanup();
		markdownRenderCounts.clear();
	});

	it("does not rerender historical markdown when only the active stream changes", async () => {
		const longHistoricalText = [
			"# Earlier city morning",
			"",
			...Array.from(
				{ length: 60 },
				(_, index) =>
					`Paragraph ${index + 1}: the city stays quiet while windows brighten and footsteps pass below.`,
			),
		].join("\n\n");
		const userMessage = createTextMessage({
			id: "user-1",
			role: "user",
			text: "write a long city morning story",
		});
		const historicalAssistantMessage = createTextMessage({
			id: "assistant-1",
			role: "assistant",
			text: longHistoricalText,
		});
		const streamingAssistantMessage = createTextMessage({
			id: "assistant-2",
			role: "assistant",
			text: "The morning starts softly.",
		});
		const renderAssistantActions = () => null;
		const renderUserActions = () => null;

		const { rerender } = render(
			<ChatThreadTestFrame>
				<ChatMessageListContent
					messages={[
						userMessage,
						historicalAssistantMessage,
						streamingAssistantMessage,
					]}
					isLoading={true}
					renderAssistantActions={renderAssistantActions}
					renderUserActions={renderUserActions}
				/>
			</ChatThreadTestFrame>,
		);

		expect(markdownRenderCounts.get(longHistoricalText)).toBe(1);
		expect(markdownRenderCounts.get("The morning starts softly.")).toBe(1);

		rerender(
			<ChatThreadTestFrame>
				<ChatMessageListContent
					messages={[
						userMessage,
						historicalAssistantMessage,
						createTextMessage({
							id: "assistant-2",
							role: "assistant",
							text: "The morning starts softly. More light gathers on the street.",
						}),
					]}
					isLoading={true}
					renderAssistantActions={renderAssistantActions}
					renderUserActions={renderUserActions}
				/>
			</ChatThreadTestFrame>,
		);

		await waitFor(() => {
			expect(
				markdownRenderCounts.get(
					"The morning starts softly. More light gathers on the street.",
				),
			).toBe(1);
		});
		expect(markdownRenderCounts.get(longHistoricalText)).toBe(1);
	});

	it("renders interrupted assistant markdown through the markdown renderer", () => {
		const interruptedText = [
			"# Interrupted answer",
			"",
			"- first point",
			"- second point",
		].join("\n");
		const interruptedAssistantMessage = createTextMessage({
			id: "assistant-1",
			metadata: { interruptReason: "failed" },
			role: "assistant",
			text: interruptedText,
		});

		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessageListContent
						messages={[interruptedAssistantMessage]}
						isLoading={false}
						renderAssistantActions={() => null}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		const markdown = document.querySelector('[data-testid="markdown"]');

		expect(markdownRenderCounts.get(interruptedText)).toBe(1);
		expect(markdown?.getAttribute("data-mode")).toBe("streaming");
		expect(markdown?.getAttribute("data-animating")).toBe("false");
		expect(document.body.textContent).toContain("# Interrupted answer");
		expect(document.body.textContent).toContain("Response interrupted");
	});

	it("shows a failed send under the user message, with Retry", () => {
		const onRetry = vi.fn(async () => undefined);
		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessageListContent
						messages={[
							createTextMessage({ id: "sent", role: "user", text: "Earlier" }),
							createTextMessage({ id: "failed", role: "user", text: "Latest" }),
						]}
						error={new Error("fetch failed")}
						onRetry={onRetry}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		const failure = screen.getByRole("alert");
		expect(failure.textContent).toBe("Failed to send");
		expect(failure.closest('[data-chat-message-id="failed"]')).not.toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(onRetry).toHaveBeenCalledOnce();
	});

	it("shows a failed reply's reason under the reply", () => {
		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessageListContent
						messages={[
							createTextMessage({ id: "question", role: "user", text: "Q" }),
							createTextMessage({
								id: "reply",
								role: "assistant",
								text: "Partial",
							}),
						]}
						error={new Error("The response failed to finish.")}
						renderAssistantActions={() => null}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		const failure = screen.getByRole("alert");
		expect(failure.textContent).toBe("The response failed to finish.");
		expect(failure.closest('[data-chat-message-id="reply"]')).not.toBeNull();
	});

	it("keeps the current reply streaming above a pending steer without an interruption marker", () => {
		const assistantText = "The original answer is still being generated.";
		const handoffAssistantMessage = createTextMessage({
			id: "assistant-handoff",
			role: "assistant",
			text: assistantText,
		});

		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessageListContent
						messages={[
							handoffAssistantMessage,
							createTextMessage({
								id: "queued-user",
								role: "user",
								text: "Change direction",
							}),
						]}
						isLoading={true}
						streamingMessageIds={new Set(["assistant-handoff"])}
						renderAssistantActions={() => null}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		const markdown = document.querySelector('[data-testid="markdown"]');

		expect(markdownRenderCounts.get(assistantText)).toBe(1);
		expect(markdown?.getAttribute("data-mode")).toBe("streaming");
		expect(markdown?.getAttribute("data-animating")).toBe("true");
		expect(document.body.textContent).not.toContain("Response interrupted");
	});

	it("keeps historical markdown stable through the production chat message wrapper", async () => {
		const longHistoricalText = [
			"# Earlier city morning",
			"",
			...Array.from(
				{ length: 60 },
				(_, index) =>
					`Paragraph ${index + 1}: the city stays quiet while windows brighten and footsteps pass below.`,
			),
		].join("\n\n");
		const userMessage = createTextMessage({
			id: "user-1",
			role: "user",
			text: "write a long city morning story",
		});
		const historicalAssistantMessage = createTextMessage({
			id: "assistant-1",
			role: "assistant",
			text: longHistoricalText,
		});
		const onDeleteMessage = vi.fn();
		const onEditMessage = vi.fn();
		const onPlusAction = vi.fn();
		const onRegenerateMessage = vi.fn();

		const { rerender } = render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessages
						messages={[
							userMessage,
							historicalAssistantMessage,
							createTextMessage({
								id: "assistant-2",
								role: "assistant",
								text: "The morning starts softly.",
							}),
						]}
						isLoading={true}
						onDeleteMessage={onDeleteMessage}
						onEditMessage={onEditMessage}
						onPlusAction={onPlusAction}
						onRegenerateMessage={onRegenerateMessage}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		expect(markdownRenderCounts.get(longHistoricalText)).toBe(1);
		expect(markdownRenderCounts.get("The morning starts softly.")).toBe(1);

		rerender(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessages
						messages={[
							userMessage,
							historicalAssistantMessage,
							createTextMessage({
								id: "assistant-2",
								role: "assistant",
								text: "The morning starts softly. More light gathers on the street.",
							}),
						]}
						isLoading={true}
						onDeleteMessage={onDeleteMessage}
						onEditMessage={onEditMessage}
						onPlusAction={onPlusAction}
						onRegenerateMessage={onRegenerateMessage}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		await waitFor(() => {
			expect(
				markdownRenderCounts.get(
					"The morning starts softly. More light gathers on the street.",
				),
			).toBe(1);
		});
		expect(markdownRenderCounts.get(longHistoricalText)).toBe(1);
	});

	it("anchors note composer user messages above streaming replies", () => {
		const userMessage = createTextMessage({
			id: "user-1",
			role: "user",
			text: "write a short note",
		});
		const assistantMessage = createTextMessage({
			id: "assistant-1",
			role: "assistant",
			text: "Here is the generated note text.",
		});

		render(
			<TooltipProvider>
				<NoteChatMessages
					chatError={undefined}
					chatId={null}
					latestSentMessageId={null}
					chatMessages={[userMessage, assistantMessage]}
					compactionActivity={{
						anchorMessageId: "user-1",
						status: "running",
					}}
					disableAddToNote={false}
					disablePadding={false}
					isChatLoading={true}
				/>
			</TooltipProvider>,
		);

		expect(
			document
				.querySelector('[data-message-id="user-1"]')
				?.getAttribute("data-scroll-anchor"),
		).toBe("true");
		expect(screen.getByText("Conversation compacting")).toBeTruthy();
		expect(
			document
				.querySelector('[data-message-id="assistant-1"]')
				?.getAttribute("data-scroll-anchor"),
		).toBe("false");
	});

	it("loads earlier history when the transcript reaches its start", async () => {
		const onForkMessage = vi.fn();
		const onLoadEarlierMessages = vi.fn();
		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessages
						compactionActivity={{
							anchorMessageId: "assistant-1",
							status: "completed",
						}}
						hasEarlierMessages={true}
						messages={[
							createTextMessage({
								id: "assistant-1",
								role: "assistant",
								text: "Fork this answer.",
							}),
						]}
						onForkMessage={onForkMessage}
						onLoadEarlierMessages={onLoadEarlierMessages}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		const historyLoader = document.querySelector(
			'[data-message-id="chat-history-loader"]',
		);
		expect(historyLoader).not.toBeNull();
		expect(
			screen.queryByRole("button", { name: "Load earlier messages" }),
		).toBeNull();
		await waitFor(() => expect(onLoadEarlierMessages).toHaveBeenCalledOnce());
		fireEvent.click(screen.getByRole("button", { name: "Branch in new chat" }));

		expect(onForkMessage).toHaveBeenCalledWith("assistant-1");
		expect(screen.getByText("Conversation compacted")).toBeTruthy();
		expectCanonicalChatThreadRows();
	});

	it("transitions the anchored compaction activity from shimmer to completed", () => {
		const { rerender } = render(
			<ChatThreadTestFrame>
				<ChatMessageListContent
					compactionActivity={{
						anchorMessageId: "user-2",
						status: "running",
					}}
					messages={[
						createTextMessage({
							id: "user-1",
							role: "user",
							text: "Earlier question.",
						}),
						createTextMessage({
							id: "assistant-1",
							role: "assistant",
							text: "Earlier answer.",
						}),
						createTextMessage({
							id: "user-2",
							role: "user",
							text: "New question.",
						}),
					]}
				/>
			</ChatThreadTestFrame>,
		);

		const anchorMessage = document.querySelector('[data-message-id="user-2"]');
		const shimmeringLabel = screen.getByText("Conversation compacting");
		expect(
			(anchorMessage?.compareDocumentPosition(shimmeringLabel) ?? 0) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		rerender(
			<ChatThreadTestFrame>
				<ChatMessageListContent
					compactionActivity={{
						anchorMessageId: "user-2",
						status: "completed",
					}}
					messages={[
						createTextMessage({
							id: "user-1",
							role: "user",
							text: "Earlier question.",
						}),
						createTextMessage({
							id: "assistant-1",
							role: "assistant",
							text: "Earlier answer.",
						}),
						createTextMessage({
							id: "user-2",
							role: "user",
							text: "New question.",
						}),
					]}
				/>
			</ChatThreadTestFrame>,
		);

		expect(screen.queryByText("Conversation compacting")).toBeNull();
		expect(screen.getByText("Conversation compacted")).toBeTruthy();
		const completedLabel = screen.getByText("Conversation compacted");
		expect(
			(document
				.querySelector('[data-message-id="user-2"]')
				?.compareDocumentPosition(completedLabel) ?? 0) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});
