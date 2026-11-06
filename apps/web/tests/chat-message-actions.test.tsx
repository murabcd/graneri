import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@workspace/ui/components/tooltip";
import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import ChatMessages from "../src/components/chat/messages";
import NoteChatMessages from "../src/components/note/note-chat-messages";
import { ChatThreadTestFrame } from "./helpers/chat-thread-test-frame";

const assistantMessage: UIMessage = {
	id: "assistant-1",
	role: "assistant",
	parts: [{ type: "text", text: "A completed response." }],
};

describe("chat message actions", () => {
	afterEach(cleanup);

	it.each([
		"chat",
		"note",
	])("passes the whole file-only message to the %s editor", async (surface) => {
		const message: UIMessage = {
			id: "file-message",
			role: "user",
			parts: [
				{
					type: "file",
					mediaType: "application/pdf",
					filename: "brief.pdf",
					url: "https://example.com/brief.pdf",
				},
			],
		};
		const onEditMessage = vi.fn();
		render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					{surface === "chat" ? (
						<ChatMessages messages={[message]} onEditMessage={onEditMessage} />
					) : (
						<NoteChatMessages
							chatError={undefined}
							chatId={null}
							latestSentMessageId={null}
							chatMessages={[message]}
							onEditMessage={onEditMessage}
							disableAddToNote={false}
							disablePadding={false}
							isChatLoading={false}
						/>
					)}
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);
		await userEvent.setup().click(screen.getByRole("button", { name: "Edit" }));
		expect(onEditMessage).toHaveBeenCalledWith(message);
	});

	it("uses the shared fenced-code renderer in Notes", async () => {
		const user = userEvent.setup();
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(globalThis.navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		const codeMessage: UIMessage = {
			id: "assistant-code",
			role: "assistant",
			parts: [
				{
					type: "text",
					text: "```bash\nnpm install streamdown@2.6.0\n```",
				},
			],
		};

		render(
			<TooltipProvider>
				<NoteChatMessages
					chatError={undefined}
					chatId={null}
					latestSentMessageId={null}
					chatMessages={[codeMessage]}
					disableAddToNote={false}
					disablePadding={false}
					isChatLoading={false}
				/>
			</TooltipProvider>,
		);

		await user.click(screen.getByRole("button", { name: "Copy code" }));
		expect(writeText).toHaveBeenCalledWith("npm install streamdown@2.6.0");
	});

	it("creates notes from the exact completed assistant message", async () => {
		const user = userEvent.setup();
		const onPlusAction = vi.fn(async () => "created" as const);
		const { rerender } = render(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessages
						messages={[assistantMessage]}
						onPlusAction={onPlusAction}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);

		await user.click(screen.getByRole("button", { name: "Create note" }));
		expect(onPlusAction).toHaveBeenCalledWith(assistantMessage);

		rerender(
			<TooltipProvider>
				<ChatThreadTestFrame>
					<ChatMessages
						isLoading
						messages={[assistantMessage]}
						onPlusAction={onPlusAction}
					/>
				</ChatThreadTestFrame>
			</TooltipProvider>,
		);
		expect(
			screen
				.getByRole("button", { name: "Create note" })
				.hasAttribute("disabled"),
		).toBe(true);
	});
});
