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
import { getFunctionName } from "convex/server";
import * as React from "react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type { AutomationListItem } from "@/components/automations/automation-types";
import {
	AutomationsPage,
	type AutomationsPageProps,
} from "@/components/automations/automations-page";
import { MarkdownStreamEntry } from "@/components/chat/markdown-stream-entry";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

const { usePaginatedQueryMock, useQueryMock, loadMoreMock } = vi.hoisted(
	() => ({
		usePaginatedQueryMock: vi.fn(),
		useQueryMock: vi.fn(),
		loadMoreMock: vi.fn(),
	}),
);
vi.mock("convex/react", () => ({
	usePaginatedQuery: usePaginatedQueryMock,
	useQuery: useQueryMock,
}));
type RunResult = NonNullable<
	FunctionReturnType<typeof api.automationRuns.getResult>
>;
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
	resultText: `Full result ${id}`,
	chatAvailable: true,
	...overrides,
});
const setResults = (runs: RunResult[], status = "Exhausted") => {
	usePaginatedQueryMock.mockReturnValue({
		results: runs,
		status,
		loadMore: loadMoreMock,
	});
	useQueryMock.mockImplementation(
		(_query, args) => runs.find((result) => result.id === args.runId) ?? null,
	);
};
beforeAll(async () => {
	await MarkdownStreamEntry.preload();
}, 60000);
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
			name: "Summary",
		});
		expect(within(drawer).getByText("Never")).not.toBeNull();
		expect(within(drawer).queryByText(automation.prompt)).toBeNull();
		expect(
			within(drawer).getByRole("heading", { name: "Status" }),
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
			within(drawer).getByRole("button", { name: "Status", exact: true }),
		);
		expect(within(drawer).queryByText("Never")).toBeNull();
		await input.click(
			within(drawer).getByRole("button", { name: "Status", exact: true }),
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
				name: "Previous runs",
				exact: true,
			}),
		);
		expect(within(drawer).queryByText("No previous runs")).toBeNull();
		await input.click(
			within(drawer).getByRole("button", {
				name: "Previous runs",
				exact: true,
			}),
		);
		expect(within(drawer).getByText("No previous runs")).not.toBeNull();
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
			expect(screen.queryByRole("dialog", { name: "Summary" })).toBeNull();
			expect(document.activeElement).toBe(
				screen.getByRole("textbox", { name: "Title" }),
			);
		});
	});
	it("shows compact history and loads a run only when expanded", async () => {
		const input = userEvent.setup();
		const latest = run("latest");
		const previous = run("previous", {
			resultText: "Earlier result details",
			startedAt: Date.UTC(2026, 10, 2, 6),
		});
		setResults([latest, previous], "CanLoadMore");
		const props = createProps();
		render(
			<AutomationsPage
				{...props}
				automations={[
					{ ...automation, projectId: "project-1" as Id<"projects"> },
				]}
				projects={[{ _id: "project-1" as Id<"projects">, name: "Documents" }]}
			/>,
		);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Summary",
		});
		const details = within(drawer).getByRole("region", { name: "Details" });
		expect(within(details).getByText("Documents")).not.toBeNull();
		expect(within(drawer).queryByText("Full result latest")).toBeNull();
		expect(useQueryMock).not.toHaveBeenCalled();
		const history = within(drawer).getByRole("region", {
			name: "Previous runs",
		});
		const runs = within(history).getAllByRole("button", {
			name: /^Run completed:/,
		});
		expect(runs).toHaveLength(2);
		await input.click(runs[0]);
		expect(
			await within(history).findByText("Full result latest"),
		).not.toBeNull();
		await input.click(
			within(history).getByRole("button", { name: "Load more" }),
		);
		expect(loadMoreMock).toHaveBeenCalledExactlyOnceWith(10);
		await input.click(runs[1]);
		expect(
			await within(history).findByText("Earlier result details"),
		).not.toBeNull();
		expect(within(drawer).queryByText("Full result latest")).toBeNull();
		expect(within(details).getByText("Documents")).not.toBeNull();
		await input.click(
			within(history).getByRole("button", { name: "Open chat" }),
		);
		expect(props.onOpenChat).toHaveBeenCalledExactlyOnceWith(previous.chatId);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(
			useQueryMock.mock.calls.some(
				([query]) => getFunctionName(query) === "automationRuns:getResult",
			),
		).toBe(true);
	});

	it("shows loading, execution failures, and unavailable chats honestly", async () => {
		const input = userEvent.setup();
		setResults([], "LoadingFirstPage");
		const props = createProps();
		const { rerender } = render(<AutomationsPage {...props} />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Summary",
		});
		expect(
			within(drawer).getAllByRole("status", {
				name: "Loading task results",
			})[0],
		).not.toBeNull();
		expect(within(drawer).queryByText("No previous runs")).toBeNull();
		setResults([
			run("failed", {
				status: "failed",
				resultText: null,
				resultSummary: null,
				error: "The connection expired.",
				chatAvailable: false,
			}),
		]);
		rerender(<AutomationsPage {...props} />);
		await input.click(
			within(drawer).getByRole("button", { name: /^Run failed:/ }),
		);
		expect(within(drawer).getByText("Run failed")).not.toBeNull();
		expect(within(drawer).getByText("The connection expired.")).not.toBeNull();
		expect(
			within(drawer).queryByRole("button", { name: "Open chat" }),
		).toBeNull();
		expect(props.onOpenChat).not.toHaveBeenCalled();
	});

	it("keeps editing available when result loading fails and retries in place", async () => {
		const input = userEvent.setup();
		usePaginatedQueryMock.mockImplementation(() => {
			throw new Error("Unavailable");
		});
		render(<AutomationsPage {...createProps()} />);
		await input.click(screen.getByRole("button", { name: /^Morning summary/ }));
		const drawer = await screen.findByRole("dialog", {
			name: "Summary",
		});
		expect(within(drawer).getByRole("alert")).not.toBeNull();
		expect(
			within(drawer).getByRole("button", { name: "Edit automation" }),
		).not.toBeNull();
		setResults([]);
		await input.click(
			within(drawer).getByRole("button", { name: "Try again" }),
		);
		expect(within(drawer).getByText("No previous runs")).not.toBeNull();
	});
});
