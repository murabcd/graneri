import { cleanup, render, waitFor } from "@testing-library/react";
import type { UIMessage } from "ai";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatMessageSearchNavigator } from "../src/components/chat/chat-message-search";
import { getChatSearchMatches } from "../src/components/chat/chat-message-search-matches";
import {
	ChatThreadItem,
	ChatThreadScroller,
	ChatThreadSpacer,
	ChatThreadTranscript,
	ChatThreadViewport,
} from "../src/components/chat/chat-thread-scroller";

const getViewport = () => {
	const viewport = document.querySelector<HTMLElement>(
		'[data-slot="chat-thread-viewport"]',
	);
	if (!viewport) throw new Error("Missing chat thread viewport.");
	return viewport;
};

function NavigatorFixture({ scrollerId }: { scrollerId: string | null }) {
	React.useLayoutEffect(() => {
		const viewport = getViewport();
		const item = document.querySelector<HTMLElement>(
			'[data-message-id="turn-1"]',
		);
		if (!item) return;
		Object.defineProperties(viewport, {
			clientHeight: { configurable: true, value: 200 },
			scrollHeight: { configurable: true, value: 1000 },
		});
		viewport.getBoundingClientRect = () => createRect({ height: 200, top: 0 });
		item.getBoundingClientRect = () =>
			createRect({ height: 50, top: 400 - viewport.scrollTop });
		Object.defineProperty(item, "offsetHeight", {
			configurable: true,
			value: 50,
		});
	}, []);

	return (
		<ChatThreadScroller
			hasError={false}
			isResponding={false}
			sentMessageId={null}
		>
			<ChatMessageSearchNavigator scrollerId={scrollerId} />
			<ChatThreadViewport>
				<ChatThreadTranscript>
					<ChatThreadItem messageId="turn-1">
						<p>Search result</p>
					</ChatThreadItem>
				</ChatThreadTranscript>
				<ChatThreadSpacer />
			</ChatThreadViewport>
		</ChatThreadScroller>
	);
}

const createRect = ({
	height,
	top,
}: {
	height: number;
	top: number;
}): DOMRect => ({
	bottom: top + height,
	height,
	left: 0,
	right: 0,
	toJSON: () => ({}),
	top,
	width: 0,
	x: 0,
	y: top,
});

const renderNavigator = (scrollerId: string | null) =>
	render(<NavigatorFixture scrollerId={scrollerId} />);

describe("getChatSearchMatches", () => {
	it("targets the stable scroller row that contains each matching message", () => {
		const userMessage: UIMessage = {
			id: "user-1",
			role: "user",
			parts: [{ type: "text", text: "Question" }],
		};
		const assistantMessage: UIMessage = {
			id: "assistant-1",
			role: "assistant",
			parts: [{ type: "text", text: "Matching answer" }],
		};

		expect(
			getChatSearchMatches([userMessage, assistantMessage], "matching answer"),
		).toEqual([
			{
				messageId: "assistant-1",
				scrollerId: "user-1",
				text: "Matching answer",
			},
		]);
	});
});

describe("ChatMessageSearchNavigator", () => {
	afterEach(() => {
		cleanup();
	});

	it("centers the active search result in the chat thread", async () => {
		const view = renderNavigator(null);
		getViewport().scrollTop = 100;
		view.rerender(<NavigatorFixture scrollerId="turn-1" />);

		// Item content offset 400, height 50, viewport 200: centered at 325.
		await waitFor(() => expect(getViewport().scrollTop).toBe(325));
	});
});
