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
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutomationListItem } from "@/components/automations/automation-types";
import {
	AutomationsPage,
	type AutomationsPageProps,
} from "@/components/automations/automations-page";
import type { Id } from "../../../convex/_generated/dataModel";

const automation: AutomationListItem = {
	id: "automation-1" as Id<"automations">,
	title: "Morning summary",
	prompt: "Summarize my upcoming meetings.",
	chatId: "result-chat-not-created-yet",
	projectId: null,
	model: "test-model",
	reasoningEffort: "medium",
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
	isDesktopMac: false,
	onCreateAutomation: vi.fn(),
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

		await input.click(row);

		const drawer = await screen.findByRole("dialog", {
			name: "Morning summary",
		});
		expect(within(drawer).getByText(automation.prompt)).not.toBeNull();
		expect(within(drawer).getByText("Hasn't run yet")).not.toBeNull();
		expect(within(drawer).getByText("Europe/Moscow")).not.toBeNull();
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
				screen.queryByRole("dialog", { name: "Morning summary" }),
			).toBeNull();
			expect(document.activeElement).toBe(
				screen.getByRole("textbox", { name: "Title" }),
			);
		});
	});
});
