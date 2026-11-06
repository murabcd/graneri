import type { LocalCapabilitySession } from "@workspace/ai/local-capability-session";
import type { ChatRequestBody } from "@/lib/chat-request-preparation";
import type { LocalToolCall } from "@/lib/desktop-local-tool-call";

export type PendingLocalCapabilityToolCall = Omit<LocalToolCall, "input"> & {
	inputJson: string;
};

export type RecoverableLocalCapabilityRun = {
	_id: string;
	localCapabilitySession: LocalCapabilitySession | null;
	pendingLocalCapabilityToolCalls?: PendingLocalCapabilityToolCall[];
};

export type LocalCapabilityToolOutputSubmission =
	| {
			output: unknown;
			options: { body: ChatRequestBody & { continueRunId: string } };
			tool: string;
			toolCallId: string;
	  }
	| {
			errorText: string;
			options: { body: ChatRequestBody & { continueRunId: string } };
			state: "output-error";
			tool: string;
			toolCallId: string;
	  };

const parsePersistedLocalToolInput = (inputJson: string): unknown =>
	JSON.parse(inputJson) as unknown;

const getRecoveryErrorMessage = (error: unknown) =>
	error instanceof Error ? error.message : "Local tool recovery failed.";

// Which part of this renderer resolves each pending desktop-local call. The
// live tool-call handler always takes a call over; recovery takes only calls
// nobody resolves and gives one up when it cannot hand its output to the run.
export const createLocalToolCallClaims = () => {
	const owners = new Map<string, symbol>();
	const keyOf = (runId: string, toolCallId: string) => `${runId}:${toolCallId}`;
	return {
		take(runId: string, toolCallId: string) {
			const key = keyOf(runId, toolCallId);
			if (owners.has(key)) return null;
			const owner = Symbol(key);
			owners.set(key, owner);
			return owner;
		},
		takeOver(runId: string, toolCallId: string) {
			const key = keyOf(runId, toolCallId);
			owners.set(key, Symbol(key));
		},
		holds(runId: string, toolCallId: string, owner: symbol) {
			return owners.get(keyOf(runId, toolCallId)) === owner;
		},
		release(runId: string, toolCallId: string, owner?: symbol) {
			const key = keyOf(runId, toolCallId);
			if (!owner || owners.get(key) === owner) owners.delete(key);
		},
	};
};

export type LocalToolCallClaims = ReturnType<typeof createLocalToolCallClaims>;

export const recoverPendingLocalCapabilityToolCalls = async ({
	buildRequestBody,
	claims,
	executeToolCall,
	onExecutionError,
	run,
	submitToolOutput,
}: {
	buildRequestBody: (
		session: LocalCapabilitySession,
	) => Promise<ChatRequestBody>;
	claims: LocalToolCallClaims;
	executeToolCall: (args: {
		localCapabilitySession: LocalCapabilitySession;
		toolCall: LocalToolCall;
	}) => Promise<unknown>;
	onExecutionError: (error: unknown) => void;
	run: RecoverableLocalCapabilityRun | null;
	// Resolves whether the output reached the run; a stale run declines it.
	submitToolOutput: (
		submission: LocalCapabilityToolOutputSubmission,
	) => Promise<boolean>;
}) => {
	const session = run?.localCapabilitySession;
	if (!run || !session) {
		return;
	}

	for (const pendingToolCall of run.pendingLocalCapabilityToolCalls ?? []) {
		const { toolCallId, toolName } = pendingToolCall;
		const owner = claims.take(run._id, toolCallId);
		if (!owner) {
			continue;
		}

		try {
			const requestBody = await buildRequestBody(session);
			const options = {
				body: { ...requestBody, continueRunId: run._id },
			};
			const toolCall = {
				input: parsePersistedLocalToolInput(pendingToolCall.inputJson),
				toolCallId,
				toolName,
			};

			let submission: LocalCapabilityToolOutputSubmission;
			try {
				const output = await executeToolCall({
					localCapabilitySession: session,
					toolCall,
				});
				submission = { options, output, tool: toolName, toolCallId };
			} catch (error) {
				onExecutionError(error);
				submission = {
					errorText: getRecoveryErrorMessage(error),
					options,
					state: "output-error",
					tool: toolName,
					toolCallId,
				};
			}
			// The live handler took the call over while it executed.
			if (!claims.holds(run._id, toolCallId, owner)) continue;
			if (!(await submitToolOutput(submission))) {
				claims.release(run._id, toolCallId, owner);
			}
		} catch (error) {
			claims.release(run._id, toolCallId, owner);
			throw error;
		}
	}
};
