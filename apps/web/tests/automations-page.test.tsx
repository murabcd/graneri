import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import type { FunctionReturnType } from "convex/server";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomationListItem } from "@/components/automations/automation-types";
import {
	AutomationsPage,
	type AutomationsPageProps,
} from "@/components/automations/automations-page";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

const { usePaginatedQueryMock, loadMoreMock } = vi.hoisted(() => ({
	usePaginatedQueryMock: vi.fn(),
	loadMoreMock: vi.fn(),
}));
vi.mock("convex/react", () => ({
	usePaginatedQuery: usePaginatedQueryMock,
}));
type RunResult = FunctionReturnType<
	typeof api.automationRuns.listForAutomation
>["page"][number];
const run = (id: string, overrides: Partial<RunResult> = {}): RunResult => ({
	id: id as Id<"automationRuns">,
	automationId: "automation-1" as Id<"automations">,
	title: "Morning summary",
	chatId: `chat-${id}`,
	scheduledFor: Date.UTC(2026, 10, 3, 6),
	reason: "scheduled",
	status: "completed",
	deliveryStatus: "delivered",
	resultSummary: `Summary ${id}`,
	error: null,
	isUnread: false,
	startedAt: Date.UTC(2026, 10, 3, 6),
	completedAt: Date.UTC(2026, 10, 3, 6, 1),
	chat: { title: `Conversation ${id}`, updatedAt: Date.UTC(2026, 10, 3, 6) },
	...overrides,
});
const setResults = (runs: RunResult[], status = "Exhausted") => {
	usePaginatedQueryMock.mockReturnValue({
		results: runs,
		status,
		loadMore: loadMoreMock,
	});
};
beforeEach(() => {
	vi.clearAllMocks();
	setResults([]);
});

const automation: AutomationListItem = {
	id: "automation-1" as Id<"automations">,
	title: "Morning summary",
	prompt: "Summarize my upcoming meetings.",
	chatId: "result-chat-not-created-yet",
	projectId: null,
	model: "gpt-6-sol",
	reasoningEffort: "xhigh",
	serviceTier: "auto",
	appSources: [],
	webSearchEnabled: false,
	appsEnabled: false,
	schedule: {
		kind: "recurring",
		rrule: "FREQ=DAILY",
		startsAt: "2026-11-03T09:00:00",
		timezone: "Europe/Moscow",
	},
	destination: "standalone",
	deliveryPolicy: "always",
	target: { kind: "workspace", label: "Workspace" },
	createdAt: Date.UTC(2026, 10, 3),
	updatedAt: Date.UTC(2026, 10, 3),
	isPaused: false,
	status: "active",
	lastRunAt: null,
	nextRunAt: Date.UTC(2026, 10, 4, 6),
};

const createProps = (): AutomationsPageProps => ({
	automations: [automation],
	projects: [],
	isDesktopMac: false,
	onCreateAutomation: vi.fn(),
	onOpenChat: vi.fn(),
	onDeleteAutomation: vi.fn(),
	onEditAutomation: vi.fn(),
	onRunAutomationNow: vi.fn().mockResolvedValue(undefined),
	onToggleAutomationPaused: vi.fn(),
});

afterEach(cleanup);

describe("automation details", () => {
	it("opens a job without a result chat and restores row focus on Escape", async () => {
		const input = userEvent.setup();
		const props = createProps();
		const url = window.location.href;
		const { rerender } = render(<AutomationsPage {...props} />);
		const row = screen.getByRole("button", { name: /^Morning summary/ });

		expect(usePaginatedQueryMock).not.toHaveBeenCalled();
		await input.click(row);

		const drawer = await screen.findByRole("dialog", {
			name: "Planned automation",
		});
		expect(within(drawer).getByText("Never")).not.toBeNull();
		expect(within(drawer).queryByText(automation.prompt)).toBeNull();
		expect(
			within(drawer).getByRole("heading", { name: "Schedule" }),
		).not.toBeNull();
		expect(
			within(drawer).getByRole("heading", { name: "Details" }),
		).not.toBeNull();
		expect(within(drawer).getByText("Cloud")).not.toBeNull();
		expect(within(drawer).getByText("GPT-6 Sol")).not.toBeNull();
		expect(within(drawer).getByText("Extra High")).not.toBeNull();
		expect(
			within(drawer).queryByRole("button", { name: /Automation actions/ }),
		).toBeNull();
		await input.click(
			within(drawer).getByRole("button", { name: "Schedule", exact: true }),
		);
		expect(within(drawer).queryByText("Never")).toBeNull();
		await input.click(
			within(drawer).getByRole("button", { name: "Schedule", exact: true }),
		);
		expect(within(drawer).getByText("Never")).not.toBeNull();
		await input.click(
			within(drawer).getByRole("button", { name: "Details", exact: true }),
		);
		expect(within(drawer).queryByText("Cloud")).toBeNull();
		await input.click(
			within(drawer).getByRole("button", { name: "Details", exact: true }),
		);
		await input.click(
			within(drawer).getByRole("button", {
				name: "Chats",
				exact: true,
			}),
		);
		expect(within(drawer).queryByText("No chats yet")).toBeNull();
		await input.click(
			within(drawer).getByRole("button", {
				name: "Chats",
				exact: true,
			}),
		);
		expect(within(drawer).getByText("No chats yet")).not.toBeNull();
		expect(
			within(drawer).queryByRole("button", { name: "Open chat" }),
		).toBeNull();
		expect(window.location.href).toBe(url);
		expect(props.onRunAutomationNow).not.toHaveBeenCalled();
		expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();

		rerender(
			<AutomationsPage
				{...props}
				automations={[
					{ ...automation, isPaused: true, status: "paused", nextRunAt: null },
				]}
			/>,
		);
		expect(within(drawer).getByText("Paused")).not.toBeNull();
		expect(within(drawer).getByText("Not scheduled")).not.toBeNull();

		await input.keyboard("{Escape}");
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(document.activeElement).toBe(row);
		});
	});

	it("opens the editor on click without waiting for drawer teardown", async () => {
		const input = userEvent.setup();
		const props = createProps();
		function EditorHandoff() {
			const [editorOpen, setEditorOpen] = React.useState(false);
			return (
				<>
					<AutomationsPage
						{...props}
						onEditAutomation={(id) => {
							props.onEditAutomation(id);
							setEditorOpen(true);
						}}
					/>
					<Dialog open={editorOpen} onOpenChange={setEditorOpen}>
						<DialogContent>
							<DialogTitle>Edit automation</DialogTitle>
							<DialogDescription>
								Edit the schedule definition.
							</DialogDescription>
							<input aria-label="Title" defaultValue={automation.title} />
						</DialogContent>
					</Dialog>
				</>
			);
		}
		render(<EditorHandoff />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		fireEvent.click(
			await screen.findByRole("button", { name: "Edit automation" }),
		);

		expect(props.onEditAutomation).toHaveBeenCalledExactlyOnceWith(
			automation.id,
		);
		await waitFor(() => {
			expect(
				screen.queryByRole("dialog", { name: "Planned automation" }),
			).toBeNull();
			expect(document.activeElement).toBe(
				screen.getByRole("textbox", { name: "Title" }),
			);
		});
	});
	it("lists distinct conversations and opens a chat directly", async () => {
		const input = userEvent.setup();
		const latest = run("latest");
		const earlier = run("earlier");
		setResults(
			[
				latest,
				run("same-chat", {
					chatId: latest.chatId,
					chat: latest.chat,
					status: "running",
					completedAt: null,
				}),
				earlier,
				run("missing-chat", { chat: null }),
			],
			"CanLoadMore",
		);
		const props = createProps();
		const { rerender } = render(<AutomationsPage {...props} />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Planned automation",
		});
		const chats = within(drawer).getByRole("region", { name: "Chats" });
		expect(within(chats).getAllByRole("listitem")).toHaveLength(2);
		const sharedChat = within(chats).getByRole("button", {
			name: /Conversation latest/,
		});
		expect(
			within(sharedChat).getByRole("status", { name: "Generating" }),
		).not.toBeNull();
		setResults([latest, earlier], "CanLoadMore");
		rerender(<AutomationsPage {...props} />);
		expect(within(sharedChat).queryByRole("status")).toBeNull();
		await input.click(within(chats).getByRole("button", { name: "Load more" }));
		expect(loadMoreMock).toHaveBeenCalledExactlyOnceWith(10);
		const chat = within(chats).getByRole("button", {
			name: /^Conversation earlier/,
		});
		expect(chat.hasAttribute("aria-expanded")).toBe(false);
		await input.click(chat);
		expect(props.onOpenChat).toHaveBeenCalledExactlyOnceWith(earlier.chatId);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("distinguishes loading from an empty chat list", async () => {
		const input = userEvent.setup();
		setResults([], "LoadingFirstPage");
		const props = createProps();
		const { rerender } = render(<AutomationsPage {...props} />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Planned automation",
		});
		expect(
			within(drawer).getByRole("status", { name: "Loading automation chats" }),
		).not.toBeNull();
		expect(within(drawer).queryByText("No chats yet")).toBeNull();
		setResults([run("failed", { status: "failed", chat: null })]);
		rerender(<AutomationsPage {...props} />);
		expect(within(drawer).getByText("No chats yet")).not.toBeNull();
	});

	it("keeps editing available when result loading fails and retries in place", async () => {
		const input = userEvent.setup();
		usePaginatedQueryMock.mockImplementation(() => {
			throw new Error("Unavailable");
		});
		render(<AutomationsPage {...createProps()} />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Planned automation",
		});
		expect(within(drawer).getByRole("alert")).not.toBeNull();
		expect(
			within(drawer).getByRole("button", { name: "Edit automation" }),
		).not.toBeNull();
		setResults([]);
		await input.click(
			within(drawer).getByRole("button", { name: "Try again" }),
		);
		expect(within(drawer).getByText("No chats yet")).not.toBeNull();
	});
});
