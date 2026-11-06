import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@workspace/ui/components/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ChatQueuedFollowUpBar,
	type QueuedFollowUpBarItem,
} from "../src/components/chat/chat-queued-follow-up-bar";

const createQueuedFollowUp = (
	overrides: Partial<QueuedFollowUpBarItem> = {},
): QueuedFollowUpBarItem => ({
	actionLabel: "Retry",
	id: "queued-1",
	helpText: undefined,
	isActionDisabled: false,
	isSendingNow: false,
	isUpdatingFollowUpBehavior: false,
	followUpBehavior: "queue",
	onDelete: vi.fn(),
	onEdit: vi.fn(),
	onFollowUpBehaviorChange: vi.fn(),
	onSendNow: vi.fn(),
	pauseReason: "failed",
	statusLabel: "Paused",
	text: "Queued follow-up: Continue",
	...overrides,
});

describe("chat queued follow-up bar", () => {
	afterEach(cleanup);

	it("moves a focused row with arrow keys without moving rows from action buttons", async () => {
		const user = userEvent.setup();
		const onReorder = vi.fn();
		render(
			<TooltipProvider>
				<ChatQueuedFollowUpBar
					onReorder={onReorder}
					queuedFollowUps={[
						createQueuedFollowUp({ id: "first", text: "First" }),
						createQueuedFollowUp({ id: "second", text: "Second" }),
					]}
				/>
			</TooltipProvider>,
		);
		const rows = screen.getAllByRole("option");
		rows[1]?.focus();
		await user.keyboard("{ArrowUp}");
		expect(onReorder).toHaveBeenLastCalledWith(["second", "first"]);
		rows[0]?.focus();
		await user.keyboard("{ArrowDown}");
		expect(onReorder).toHaveBeenCalledTimes(2);
		expect(onReorder).toHaveBeenLastCalledWith(["second", "first"]);
		await user.keyboard("{ArrowUp}");
		expect(onReorder).toHaveBeenCalledTimes(2);
		screen
			.getAllByRole("button", { name: "Delete queued message" })[0]
			?.focus();
		await user.keyboard("{ArrowDown}");
		expect(onReorder).toHaveBeenCalledTimes(2);
		rows[0]?.focus();
		await user.keyboard(" ");
		expect(rows[0]?.getAttribute("aria-pressed")).toBe("true");
		await user.keyboard("{Escape}");
		expect(rows[0]?.getAttribute("aria-pressed")).toBeNull();
		expect(onReorder).toHaveBeenCalledTimes(2);
	});

	it("renders paused rows without a separate interruption banner", async () => {
		const user = userEvent.setup();
		const interruptedFollowUp = createQueuedFollowUp({
			actionLabel: null,
			id: "queued-1",
			helpText: undefined,
			pauseReason: "interrupted",
		});
		render(
			<TooltipProvider delayDuration={0}>
				<ChatQueuedFollowUpBar
					queuedFollowUps={[
						interruptedFollowUp,
						createQueuedFollowUp({ id: "queued-2" }),
					]}
				/>
			</TooltipProvider>,
		);

		expect(
			screen.queryByText("Queue paused because you interrupted"),
		).toBeNull();
		expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
		expect(screen.getAllByText("Paused")).toHaveLength(2);
		expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
		expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
		expect(screen.queryByText("Turn off queueing")).toBeNull();
		expect(
			screen.getAllByRole("button", { name: "Delete queued message" }),
		).toHaveLength(2);

		await user.click(
			screen.getAllByRole("button", {
				name: "Queued message actions",
			})[0] as HTMLElement,
		);
		await user.click(
			screen.getByRole("menuitem", { name: "Turn off queueing" }),
		);
		expect(interruptedFollowUp.onDelete).not.toHaveBeenCalled();
		expect(interruptedFollowUp.onFollowUpBehaviorChange).toHaveBeenCalledWith(
			"steer",
		);
	});

	it("turns queueing back on without changing the queued row", async () => {
		const user = userEvent.setup();
		const queuedFollowUp = createQueuedFollowUp({ followUpBehavior: "steer" });
		render(
			<TooltipProvider delayDuration={0}>
				<ChatQueuedFollowUpBar queuedFollowUps={[queuedFollowUp]} />
			</TooltipProvider>,
		);

		await user.click(
			screen.getByRole("button", { name: "Queued message actions" }),
		);
		await user.click(
			screen.getByRole("menuitem", { name: "Turn on queueing" }),
		);

		expect(queuedFollowUp.onDelete).not.toHaveBeenCalled();
		expect(queuedFollowUp.onFollowUpBehaviorChange).toHaveBeenCalledWith(
			"queue",
		);
	});
});
