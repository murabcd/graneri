import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CHAT_MODE, type ChatMode } from "@workspace/ai/chat-mode";
import type { HostedHumanDecisionRequest } from "@workspace/ai/hosted-human-decision";
import type { LocalCapabilitySession } from "@workspace/ai/local-capability-session";
import { TooltipProvider } from "@workspace/ui/components/tooltip";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerProjectOption } from "@/components/ai-elements/composer-project-picker";
import type { ChatAttachment } from "@/components/ai-elements/file-attachment-utils";
import {
	ChatComposer,
	type ChatComposerActivity,
} from "@/components/chat/chat-composer";
import type { QueuedFollowUpBarItem } from "@/components/chat/chat-queued-follow-up-bar";
import type { FollowUpBehavior } from "@/lib/follow-up-behavior";

const convexClient = new ConvexReactClient("https://test.convex.cloud");
const originalDesktopBridge = window.graneriDesktop;

afterEach(() => {
	cleanup();
	window.graneriDesktop = originalDesktopBridge;
});

function ActiveOptionComposer({
	draft = "",
	followUpBehavior = "queue",
	initialAttachedFiles = [],
	turn = "idle",
	humanDecision,
	isSettingsLoading = false,
	onQueuedFollowUpsResume = vi.fn(),
	onSubmit = vi.fn(),
	onStop = vi.fn(),
	queuedFollowUps = [],
}: {
	draft?: string;
	followUpBehavior?: FollowUpBehavior;
	initialAttachedFiles?: ChatAttachment[];
	turn?: ChatComposerActivity["turn"];
	humanDecision?: HostedHumanDecisionRequest;
	isSettingsLoading?: boolean;
	onQueuedFollowUpsResume?: () => void;
	onSubmit?: () => void;
	onStop?: () => void;
	queuedFollowUps?: Array<QueuedFollowUpBarItem>;
}) {
	const [attachedFiles, setAttachedFiles] =
		React.useState<ChatAttachment[]>(initialAttachedFiles);
	const [chatMode, setChatMode] = React.useState<ChatMode>(CHAT_MODE.DEFAULT);
	const [sourcesOpen, setSourcesOpen] = React.useState(false);
	const [webSearchEnabled, setWebSearchEnabled] = React.useState(false);
	const [localFolder, setLocalFolder] =
		React.useState<LocalCapabilitySession | null>(null);
	const projects = [
		{
			_id: "project-graneri",
			name: "Research activities",
			icon: "flask",
			color: "orange",
		},
		{
			_id: "project-ai-studio",
			name: "AI Studio",
			icon: "brain",
			color: "purple",
		},
	] satisfies ComposerProjectOption[];
	const [selectedProject, setSelectedProject] =
		React.useState<ComposerProjectOption | null>(null);

	return (
		<ConvexProvider client={convexClient}>
			<TooltipProvider>
				<ChatComposer
					followUpBehavior={followUpBehavior}
					activity={{
						humanDecision: "idle",
						queuedFollowUps: "idle",
						settings: isSettingsLoading ? "loading" : "ready",
						turn,
					}}
					useCompactLayout={false}
					draft={draft}
					placeholder={
						chatMode === CHAT_MODE.PLAN
							? "Describe your task to generate a plan..."
							: "Ask anything"
					}
					onDraftChange={vi.fn()}
					onDraftKeyDown={vi.fn()}
					mentions={[]}
					onSubmit={onSubmit}
					onStop={onStop}
					attachedFiles={attachedFiles}
					onAttachedFilesChange={setAttachedFiles}
					selectedModel={null}
					reasoningEffort="medium"
					serviceTier="auto"
					modelPopoverOpen={false}
					onModelPopoverOpenChange={vi.fn()}
					onSelectedModelChange={vi.fn()}
					onReasoningEffortChange={vi.fn()}
					onServiceTierChange={vi.fn()}
					noteMentions={{ items: [], status: "ready" }}
					recipeMentions={{ items: [], status: "ready" }}
					onMentionsChange={vi.fn()}
					sourcesOpen={sourcesOpen}
					onSourcesOpenChange={setSourcesOpen}
					webSearchEnabled={webSearchEnabled}
					onWebSearchEnabledChange={setWebSearchEnabled}
					chatMode={chatMode}
					onChatModeChange={setChatMode}
					localFolder={localFolder}
					onChooseLocalFolder={() =>
						setLocalFolder({
							id: "capability-graneri",
							label: "graneri",
						})
					}
					onClearLocalFolder={() => setLocalFolder(null)}
					projects={projects}
					projectsStatus="ready"
					selectedProject={selectedProject}
					onSelectedProjectChange={setSelectedProject}
					appSources={[]}
					onOpenConnectionsSettings={vi.fn()}
					humanDecision={humanDecision}
					onHumanDecisionResponse={vi.fn()}
					onQueuedFollowUpsResume={onQueuedFollowUpsResume}
					queuedFollowUps={queuedFollowUps}
				/>
			</TooltipProvider>
		</ConvexProvider>
	);
}

describe("chat composer active options", () => {
	it.each([
		"queue",
		"steer",
	] as const)("uses the saved %s preference when clicking the follow-up action", async (followUpBehavior) => {
		const submit = vi.fn(
			(override?: FollowUpBehavior) => override ?? followUpBehavior,
		);
		render(
			<ActiveOptionComposer
				draft="Follow up while the response is running"
				followUpBehavior={followUpBehavior}
				onSubmit={submit}
				turn="active"
			/>,
		);
		await userEvent.click(
			screen.getByRole("button", {
				name: followUpBehavior === "steer" ? "Steer" : "Queue",
			}),
		);
		expect(submit).toHaveBeenCalledOnce();
		expect(submit).toHaveReturnedWith(followUpBehavior);
	});

	it("handles Escape inside the real editor before ProseMirror consumes it", () => {
		const onStop = vi.fn();
		const { container } = render(
			<ActiveOptionComposer turn="active" onStop={onStop} />,
		);
		const editor = container.querySelector('[data-chat-prompt="true"]');
		if (!editor) throw new Error("Chat editor did not mount");
		fireEvent.keyDown(editor, { key: "Escape", code: "Escape", keyCode: 27 });
		expect(onStop).toHaveBeenCalledOnce();
	});

	const uploadedFile: ChatAttachment = {
		id: "uploaded-notes",
		type: "file",
		filename: "notes.txt",
		mediaType: "text/plain",
		url: "https://storage.test/notes.txt",
		uploadStatus: "ready",
	};

	it("keeps the file picker available during an active turn", () => {
		render(<ActiveOptionComposer turn="active" />);
		expect(
			screen
				.getByRole("button", { name: "Attach files" })
				.hasAttribute("disabled"),
		).toBe(false);
		expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
	});

	it.each([
		"",
		"Use these notes",
	])("submits uploaded files during an active turn with draft %j", async (draft) => {
		const onSubmit = vi.fn();
		render(
			<ActiveOptionComposer
				turn="active"
				draft={draft}
				initialAttachedFiles={[uploadedFile]}
				onSubmit={onSubmit}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Queue" }));
		expect(onSubmit).toHaveBeenCalledOnce();
	});

	it("keeps Stop available until an attachment finishes uploading", () => {
		render(
			<ActiveOptionComposer
				turn="active"
				draft="Use these notes"
				initialAttachedFiles={[{ ...uploadedFile, uploadStatus: "uploading" }]}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
		expect(
			screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
		).toBe(false);
	});

	it("uses the primary action to resume an interrupted queue until a new draft is entered", async () => {
		const user = userEvent.setup();
		const onQueuedFollowUpsResume = vi.fn();
		const onSubmit = vi.fn();
		const queuedFollowUp: QueuedFollowUpBarItem = {
			actionLabel: null,
			id: "queued-1",
			isActionDisabled: true,
			isDeleting: false,
			isEditing: false,
			isSendingNow: false,
			onDelete: vi.fn(),
			onEdit: vi.fn(),
			onSendNow: vi.fn(),
			pauseReason: "interrupted",
			statusLabel: "Paused",
			text: "Continue with the queued follow-up",
		};
		const renderComposer = (draft: string) => (
			<ActiveOptionComposer
				draft={draft}
				onQueuedFollowUpsResume={onQueuedFollowUpsResume}
				onSubmit={onSubmit}
				queuedFollowUps={[queuedFollowUp]}
			/>
		);
		const { rerender } = render(renderComposer(""));

		expect(
			screen.queryByText("Queue paused because you interrupted"),
		).toBeNull();
		await user.click(screen.getByRole("button", { name: "Resume" }));
		expect(onQueuedFollowUpsResume).toHaveBeenCalledOnce();
		expect(onSubmit).not.toHaveBeenCalled();

		rerender(renderComposer("Send this as a new queued message"));

		expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
		await user.click(screen.getByRole("button", { name: "Send" }));
		expect(onSubmit).toHaveBeenCalledOnce();
		expect(onQueuedFollowUpsResume).toHaveBeenCalledOnce();
	});

	it("blocks sends and settings controls while stored settings load", () => {
		render(<ActiveOptionComposer draft="Prompt" isSettingsLoading />);

		expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
		expect(
			screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
		).toBe(true);
	});

	it("replaces the composer with a pending human decision", () => {
		const { container } = render(
			<ActiveOptionComposer
				humanDecision={{
					type: "user_question",
					assistantMessageId: "assistant-1",
					toolCallId: "question-1",
					questions: [
						{
							id: "scope",
							question: "Which scope?",
							options: [
								{
									label: "Current note (Recommended)",
									description: "Use only the open note.",
								},
								{
									label: "All notes",
									description: "Search the workspace.",
								},
							],
						},
					],
				}}
			/>,
		);

		expect(screen.getByRole("group", { name: "Which scope?" })).not.toBeNull();
		expect(container.querySelector('[contenteditable="true"]')).toBeNull();
		expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
		expect(screen.queryByText("Prompt")).toBeNull();
	});

	it("shows Plan in the footer and clears it directly from the hover control", async () => {
		const user = userEvent.setup();
		render(<ActiveOptionComposer />);

		await user.click(screen.getByRole("button", { name: "Chat options" }));
		await user.click(screen.getByRole("switch", { name: "Plan mode" }));
		await user.keyboard("{Escape}");

		const planControl = screen.getByRole("button", {
			name: "Turn off Plan mode",
		});
		expect(planControl.textContent).toContain("Plan");

		await user.click(planControl);

		expect(
			screen.queryByRole("button", { name: "Turn off Plan mode" }),
		).toBeNull();
	});

	it("shows Web in the footer and clears it directly from the hover control", async () => {
		const user = userEvent.setup();
		render(<ActiveOptionComposer />);

		await user.click(screen.getByRole("button", { name: "Chat options" }));
		await user.click(screen.getByRole("switch", { name: "Web search" }));
		await user.keyboard("{Escape}");

		const webControl = screen.getByRole("button", {
			name: "Turn off Web search",
		});
		expect(webControl.textContent).toContain("Web");

		await user.click(webControl);

		expect(
			screen.queryByRole("button", { name: "Turn off Web search" }),
		).toBeNull();
	});

	it("selects a project and clears it from the chip", async () => {
		const user = userEvent.setup();
		render(<ActiveOptionComposer />);

		await user.click(screen.getByRole("button", { name: "Chat options" }));
		const chooseProject = screen.getByRole("menuitem", {
			name: "Choose project",
		});
		await user.click(chooseProject);
		expect(screen.getByPlaceholderText("Search projects")).not.toBeNull();
		fireEvent.click(
			screen.getByRole("option", { name: "Research activities" }),
		);

		const projectChip = screen.getByRole("button", {
			name: "Remove project from this chat",
		});
		expect(projectChip.textContent).toContain("Research activities");

		await user.click(projectChip);
		expect(
			screen.queryByRole("button", { name: "Remove project from this chat" }),
		).toBeNull();
	});

	it("adds desktop local folders and removes their footer chips directly", async () => {
		const user = userEvent.setup();
		window.graneriDesktop = {
			platform: "darwin",
		} as Window["graneriDesktop"];
		render(<ActiveOptionComposer />);

		await user.click(screen.getByRole("button", { name: "Chat options" }));
		const addLocalFolder = screen.getByRole("menuitem", {
			name: "Add local folder",
		});
		await user.click(addLocalFolder);

		const folderControl = screen.getByRole("button", {
			name: "Remove graneri",
		});
		expect(folderControl.textContent).toContain("graneri");
		await user.click(screen.getByRole("button", { name: "Chat options" }));
		expect(
			screen.getByRole("menuitem", { name: "Change local folder" }),
		).toBeTruthy();
		await user.keyboard("{Escape}");

		await user.click(folderControl);
		expect(screen.queryByRole("button", { name: "Remove graneri" })).toBeNull();
	});

	it("does not offer local folder selection in the browser", async () => {
		const user = userEvent.setup();
		window.graneriDesktop = undefined;
		render(<ActiveOptionComposer />);

		await user.click(screen.getByRole("button", { name: "Chat options" }));
		expect(
			screen.queryByRole("menuitem", { name: "Add local folder" }),
		).toBeNull();
	});
});
