import { describe, expect, it, vi } from "vitest";
import {
	createLocalToolCallClaims,
	recoverPendingLocalCapabilityToolCalls,
} from "@/lib/local-capability-run-recovery";

const requestBody = {
	chatMode: "default" as const,
	convexToken: "token",
	localCapabilitySession: { id: "capability-1", label: "graneri" },
	mentions: [],
	model: "gpt-6-sol",
	projectId: null,
	reasoningEffort: "medium" as const,
	recipeSlug: null,
	selectedSourceIds: [],
	serviceTier: "auto" as const,
	timezone: "UTC",
	webSearchEnabled: false,
	workspaceId: "workspace-1",
};

const run = {
	_id: "run-1",
	localCapabilitySession: requestBody.localCapabilitySession,
	pendingLocalCapabilityToolCalls: [
		{
			inputJson: JSON.stringify({ relativePath: ".", rootIndex: 0 }),
			toolCallId: "tool-call-1",
			toolName: "list_local_directory",
		},
	],
};

describe("local capability run recovery", () => {
	it("executes a pending call with its run-bound session and continues that run", async () => {
		const executeToolCall = vi.fn().mockResolvedValue({
			entries: [],
			path: ".",
			nextCursor: null,
			visitedEntries: 0,
			excludedEntries: 0,
		});
		const submitToolOutput = vi.fn().mockResolvedValue(true);

		await recoverPendingLocalCapabilityToolCalls({
			buildRequestBody: async () => requestBody,
			claims: createLocalToolCallClaims(),
			executeToolCall,
			onExecutionError: vi.fn(),
			run,
			submitToolOutput,
		});

		expect(executeToolCall).toHaveBeenCalledWith({
			localCapabilitySession: requestBody.localCapabilitySession,
			toolCall: {
				input: { relativePath: ".", rootIndex: 0 },
				toolCallId: "tool-call-1",
				toolName: "list_local_directory",
			},
		});
		expect(submitToolOutput).toHaveBeenCalledWith({
			options: { body: { ...requestBody, continueRunId: "run-1" } },
			output: {
				entries: [],
				path: ".",
				nextCursor: null,
				visitedEntries: 0,
				excludedEntries: 0,
			},
			tool: "list_local_directory",
			toolCallId: "tool-call-1",
		});
	});

	it("deduplicates handed-over recovery and releases an undelivered output for retry", async () => {
		const executeToolCall = vi.fn().mockResolvedValue({
			entries: [],
			path: ".",
			nextCursor: null,
			visitedEntries: 0,
			excludedEntries: 0,
		});
		const submitToolOutput = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(false)
			.mockResolvedValue(true);
		const args = {
			buildRequestBody: async () => requestBody,
			claims: createLocalToolCallClaims(),
			executeToolCall,
			onExecutionError: vi.fn(),
			run,
			submitToolOutput,
		};

		await expect(recoverPendingLocalCapabilityToolCalls(args)).rejects.toThrow(
			"offline",
		);
		// A stale run declines the output, so the call stays recoverable.
		await recoverPendingLocalCapabilityToolCalls(args);
		await recoverPendingLocalCapabilityToolCalls(args);
		await recoverPendingLocalCapabilityToolCalls(args);
		expect(executeToolCall).toHaveBeenCalledTimes(3);
		expect(submitToolOutput).toHaveBeenCalledTimes(3);
	});

	it("does not submit a call the live handler took over while it executed", async () => {
		const claims = createLocalToolCallClaims();
		const submitToolOutput = vi.fn().mockResolvedValue(true);
		await recoverPendingLocalCapabilityToolCalls({
			buildRequestBody: async () => requestBody,
			claims,
			executeToolCall: async () => {
				claims.takeOver("run-1", "tool-call-1");
				return { entries: [] };
			},
			onExecutionError: vi.fn(),
			run,
			submitToolOutput,
		});

		expect(submitToolOutput).not.toHaveBeenCalled();
		expect(claims.take("run-1", "tool-call-1")).toBeNull();
	});

	it("continues with an explicit error when local execution fails", async () => {
		const executionError = new Error("capability revoked");
		const onExecutionError = vi.fn();
		const submitToolOutput = vi.fn().mockResolvedValue(true);

		await recoverPendingLocalCapabilityToolCalls({
			buildRequestBody: async () => requestBody,
			claims: createLocalToolCallClaims(),
			executeToolCall: vi.fn().mockRejectedValue(executionError),
			onExecutionError,
			run,
			submitToolOutput,
		});

		expect(onExecutionError).toHaveBeenCalledWith(executionError);
		expect(submitToolOutput).toHaveBeenCalledWith(
			expect.objectContaining({
				errorText: "capability revoked",
				state: "output-error",
			}),
		);
	});
});
