import { describe, expect, it, vi } from "vitest";
import {
	createHostedActiveChatStreamSession,
	type HostedActiveStreamSession,
} from "../src/hosted-chat-active-stream.mjs";
import { stopHostedAssistantRun } from "../src/hosted-chat-run-stop.mjs";

const createPorts = () => {
	const calls: string[] = [];
	return {
		calls,
		finishStoppedAssistantRun: vi.fn(async () => {
			calls.push("finishStoppedAssistantRun");
		}),
		requestStopAssistantRun: vi.fn(async () => {
			calls.push("requestStopAssistantRun");
		}),
	};
};

describe("hosted assistant run stop", () => {
	it("stops a run without a live session and resumes after a failed step", async () => {
		const ports = createPorts();
		ports.finishStoppedAssistantRun.mockImplementationOnce(async () => {
			ports.calls.push("finishStoppedAssistantRun");
			throw new Error("active stream cleanup failed");
		});
		const stop = (status: "running" | "stopping") =>
			stopHostedAssistantRun({
				...ports,
				activeStreamSessions: new Map(),
				chatId: "chat-1",
				logLatency: vi.fn(),
				run: { _id: "run-1", assistantMessageId: "assistant-1", status },
				stopReason: "cleanup_failed",
				workspaceId: "workspace-1",
			});

		await expect(stop("running")).rejects.toThrow(
			"active stream cleanup failed",
		);
		expect(ports.calls).toEqual([
			"requestStopAssistantRun",
			"finishStoppedAssistantRun",
		]);
		await stop("stopping");

		expect(ports.calls.slice(2)).toEqual(["finishStoppedAssistantRun"]);
		expect(ports.requestStopAssistantRun).toHaveBeenCalledWith({
			runId: "run-1",
			assistantMessageId: "assistant-1",
			stopReason: "cleanup_failed",
		});
		expect(ports.finishStoppedAssistantRun).toHaveBeenLastCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "assistant-1",
		});
	});

	it("commits the stop of a live session whose stream persistence failed", async () => {
		const controllers = new Map<string, HostedActiveStreamSession>();
		const updateActiveStream = vi
			.fn()
			.mockRejectedValue(new Error("snapshot write failed"));
		const session = createHostedActiveChatStreamSession({
			callbacks: {
				finishActiveStreamToolCall: vi.fn().mockResolvedValue(null),
				startActiveStream: vi.fn().mockResolvedValue(null),
				startActiveStreamToolCall: vi.fn().mockResolvedValue(null),
				transitionActiveStreamGeneration: vi.fn().mockResolvedValue(null),
				updateActiveStream,
			},
			chatId: "chat-1",
			controllers,
			messageId: "assistant-a",
			runId: "run-1",
			workspaceId: "workspace-1",
		});
		await session.start();
		session.persister.append("Partial reply");
		await expect(session.persister.flush()).rejects.toThrow(
			"snapshot write failed",
		);
		const ports = createPorts();
		const logLatency = vi.fn();

		await stopHostedAssistantRun({
			...ports,
			activeStreamSessions: controllers,
			chatId: "chat-1",
			logLatency,
			run: {
				_id: "run-1",
				assistantMessageId: "assistant-a",
				status: "running",
			},
			stopReason: "user_requested",
			workspaceId: "workspace-1",
		});

		expect(ports.calls).toEqual([
			"requestStopAssistantRun",
			"finishStoppedAssistantRun",
		]);
		expect(ports.finishStoppedAssistantRun).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "assistant-a",
		});
		expect(logLatency).toHaveBeenCalledWith("stream.stop_persistence_failed", {
			errorText: "snapshot write failed",
			runId: "run-1",
		});
		expect(updateActiveStream).toHaveBeenCalledTimes(1);
		expect(controllers.has(session.streamKey)).toBe(false);
	});

	it("stops a live session with its consumed steer as one retryable durable boundary", async () => {
		const controllers = new Map<string, HostedActiveStreamSession>();
		const session = createHostedActiveChatStreamSession({
			callbacks: {
				finishActiveStreamToolCall: vi.fn().mockResolvedValue(null),
				startActiveStream: vi.fn().mockResolvedValue(null),
				startActiveStreamToolCall: vi.fn().mockResolvedValue(null),
				transitionActiveStreamGeneration: vi.fn().mockResolvedValue(null),
				updateActiveStream: vi.fn().mockResolvedValue(null),
			},
			chatId: "chat-1",
			controllers,
			messageId: "assistant-a",
			runId: "run-1",
			workspaceId: "workspace-1",
		});
		await session.start();
		const steerMessage = {
			id: "user-b",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "B" }],
		};
		session.acceptSteeredUserMessage(steerMessage, {
			queuedMessageId: "queue-b",
			claimVersion: 2,
			messageId: steerMessage.id,
		});
		expect(session.takePendingSteeredUserMessages(1)).toEqual([steerMessage]);
		session.persister.replaceParts([
			{ type: "step-start" },
			{ type: "text", text: "A response" },
			{ type: "step-start" },
			{ type: "text", text: "B response" },
		]);
		const ports = createPorts();
		ports.finishStoppedAssistantRun.mockRejectedValueOnce(
			new Error("durable stop unavailable"),
		);
		const stop = () =>
			stopHostedAssistantRun({
				...ports,
				activeStreamSessions: controllers,
				chatId: "chat-1",
				logLatency: vi.fn(),
				run: {
					_id: "run-1",
					assistantMessageId: "assistant-a",
					status: "stopping",
				},
				stopReason: "user_requested",
				workspaceId: "workspace-1",
			});

		await expect(stop()).rejects.toThrow("durable stop unavailable");
		expect(controllers.get(session.streamKey)).toBe(session);
		await stop();

		expect(session.abortSignal.aborted).toBe(true);
		expect(ports.requestStopAssistantRun).not.toHaveBeenCalled();
		expect(ports.finishStoppedAssistantRun).toHaveBeenCalledTimes(2);
		expect(ports.finishStoppedAssistantRun).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				steeredGenerationBoundary: {
					orderedMessageIds: [
						"assistant-a",
						"user-b",
						expect.stringMatching(/^stream-/),
					],
					steerAcceptances: [
						{
							queuedMessageId: "queue-b",
							claimVersion: 2,
							messageId: "user-b",
						},
					],
					assistantMessages: [
						expect.objectContaining({ id: "assistant-a", text: "A response" }),
						expect.objectContaining({
							id: expect.stringMatching(/^stream-/),
							text: "B response",
						}),
					],
				},
			}),
		);
		expect(ports.finishStoppedAssistantRun.mock.calls[1]).toEqual(
			ports.finishStoppedAssistantRun.mock.calls[0],
		);
		expect(controllers.has(session.streamKey)).toBe(false);
	});
});
