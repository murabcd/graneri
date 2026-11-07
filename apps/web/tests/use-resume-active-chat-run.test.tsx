import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ResumableActiveRun,
	useResumeActiveChatRun,
} from "@/hooks/use-resume-active-chat-run";
import type { Id } from "../../../convex/_generated/dataModel";

const createActiveRun = (
	status: "running" | "waiting_for_user",
	producer: "convex" | "web" = "web",
) =>
	({
		_id: "run_1" as Id<"assistantRuns">,
		localCapabilitySession: null,
		producer,
		status,
	}) satisfies ResumableActiveRun;

afterEach(() => {
	vi.restoreAllMocks();
});

describe("useResumeActiveChatRun", () => {
	it("does not reconnect while a run is waiting for user input", async () => {
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		const { rerender } = renderHook(
			({ activeRun }: { activeRun: ResumableActiveRun }) =>
				useResumeActiveChatRun({
					activeRun,
					chatId: "chat_1",
					isRequestActive: () => false,
					resumeStream,
					workspaceId: "workspace_1" as Id<"workspaces">,
				}),
			{ initialProps: { activeRun: createActiveRun("waiting_for_user") } },
		);

		expect(resumeStream).not.toHaveBeenCalled();

		rerender({ activeRun: createActiveRun("running") });
		await waitFor(() => expect(resumeStream).toHaveBeenCalledOnce());
	});

	it("allows the same run to reconnect again after waiting for user input", async () => {
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		const { rerender } = renderHook(
			({ activeRun }: { activeRun: ResumableActiveRun }) =>
				useResumeActiveChatRun({
					activeRun,
					chatId: "chat_1",
					isRequestActive: () => false,
					resumeStream,
					workspaceId: "workspace_1" as Id<"workspaces">,
				}),
			{ initialProps: { activeRun: createActiveRun("running") } },
		);

		await waitFor(() => expect(resumeStream).toHaveBeenCalledOnce());
		rerender({ activeRun: createActiveRun("waiting_for_user") });
		rerender({ activeRun: createActiveRun("running") });

		await waitFor(() => expect(resumeStream).toHaveBeenCalledTimes(2));
	});

	it("does not reconnect Convex-owned producers through the web stream", () => {
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		renderHook(() =>
			useResumeActiveChatRun({
				activeRun: createActiveRun("running", "convex"),
				chatId: "chat_1",
				isRequestActive: () => false,
				resumeStream,
				workspaceId: "workspace_1" as Id<"workspaces">,
			}),
		);

		expect(resumeStream).not.toHaveBeenCalled();
	});

	it("does not reconnect until a pending local capability call is recovered", async () => {
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		const pendingRun = {
			...createActiveRun("running"),
			localCapabilitySession: { id: "capability_1", label: "Project" },
			pendingLocalCapabilityToolCalls: [
				{
					inputJson: "{}",
					toolCallId: "tool-call-1",
					toolName: "list_local_directory",
				},
			],
		} satisfies ResumableActiveRun;
		const { rerender } = renderHook(
			({ activeRun }: { activeRun: ResumableActiveRun }) =>
				useResumeActiveChatRun({
					activeRun,
					chatId: "chat_1",
					isRequestActive: () => false,
					resumeStream,
					workspaceId: "workspace_1" as Id<"workspaces">,
				}),
			{ initialProps: { activeRun: pendingRun } },
		);

		expect(resumeStream).not.toHaveBeenCalled();
		rerender({
			activeRun: {
				...pendingRun,
				pendingLocalCapabilityToolCalls: [],
			},
		});
		await waitFor(() => expect(resumeStream).toHaveBeenCalledOnce());
	});

	it("reconnects a run whose pending local calls have no desktop owner", async () => {
		// The reconnect route reconciles such a run instead of leaving it to a
		// desktop recovery that can never resolve its calls.
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		renderHook(() =>
			useResumeActiveChatRun({
				activeRun: {
					...createActiveRun("running"),
					pendingLocalCapabilityToolCalls: [
						{
							inputJson: "{}",
							toolCallId: "tool-call-1",
							toolName: "list_local_directory",
						},
					],
				},
				chatId: "chat_1",
				isRequestActive: () => false,
				resumeStream,
				workspaceId: "workspace_1" as Id<"workspaces">,
			}),
		);
		await waitFor(() => expect(resumeStream).toHaveBeenCalledOnce());
	});

	it("waits for a request the chat started after the enabling render", async () => {
		const resumeStream = vi.fn().mockResolvedValue(undefined);
		let requestActive = true;
		const { rerender } = renderHook(
			({ enabled }: { enabled: boolean }) =>
				useResumeActiveChatRun({
					activeRun: createActiveRun("running"),
					chatId: "chat_1",
					enabled,
					isRequestActive: () => requestActive,
					resumeStream,
					workspaceId: "workspace_1" as Id<"workspaces">,
				}),
			{ initialProps: { enabled: true } },
		);

		expect(resumeStream).not.toHaveBeenCalled();
		requestActive = false;
		rerender({ enabled: false });
		rerender({ enabled: true });
		await waitFor(() => expect(resumeStream).toHaveBeenCalledOnce());
	});
});
