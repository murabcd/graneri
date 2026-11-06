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

// Which part of this renderer resolves each pending desktop-local call, keyed
// by the call's unique tool call id. The live tool-call handler takes a call
// over from recovery once and keeps its output: a resumed stream replays the
// call, and the replay reuses that output instead of running the tool again.
// Recovery takes only calls nobody resolves and gives one up when it cannot
// hand its output to the run. An output handed to a continuation request stays
// handed off even when that request fails: the failure remains the chat's
// error until an explicit Retry.
export const createLocalToolCallClaims = <Output>() => {
	type Claim = {
		handedOff: boolean;
		live: boolean;
		output: Promise<Output | null>;
		owner: symbol;
		settle: (output: Output | null) => void;
	};
	const claims = new Map<string, Claim>();
	const create = (toolCallId: string, live: boolean) => {
		let settle!: Claim["settle"];
		const output = new Promise<Output | null>((resolve) => {
			settle = resolve;
		});
		const claim = {
			handedOff: false,
			live,
			output,
			owner: Symbol(toolCallId),
			settle,
		};
		claims.set(toolCallId, claim);
		return claim;
	};
	return {
		take(toolCallId: string) {
			return claims.has(toolCallId) ? null : create(toolCallId, false).owner;
		},
		claimLive(toolCallId: string) {
			const existing = claims.get(toolCallId);
			// A replay of a call this renderer resolved, live or by a recovery
			// whose output already went to a continuation, reuses that output.
			if (existing?.live || existing?.handedOff)
				return { output: existing.output, owned: false };
			existing?.settle(null);
			create(toolCallId, true);
			return { owned: true };
		},
		recordOutput(toolCallId: string, output: Output) {
			claims.get(toolCallId)?.settle(output);
		},
		handOff(toolCallId: string) {
			const claim = claims.get(toolCallId);
			if (claim) claim.handedOff = true;
		},
		isHandedOff(toolCallId: string) {
			return claims.get(toolCallId)?.handedOff === true;
		},
		holds(toolCallId: string, owner: symbol) {
			return claims.get(toolCallId)?.owner === owner;
		},
		// Gives up calls this renderer no longer continues, but keeps any that a
		// concurrent check already reserved for its continuation request.
		releaseUnreserved(toolCallIds: readonly string[]) {
			for (const toolCallId of toolCallIds) {
				const claim = claims.get(toolCallId);
				if (claim && !claim.handedOff) {
					claim.settle(null);
					claims.delete(toolCallId);
				}
			}
		},
		release(toolCallId: string, owner?: symbol) {
			const claim = claims.get(toolCallId);
			if (!claim || (owner && claim.owner !== owner)) return;
			claim.settle(null);
			claims.delete(toolCallId);
		},
	};
};

export type LocalToolCallClaims<Output> = ReturnType<
	typeof createLocalToolCallClaims<Output>
>;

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
	claims: Pick<LocalToolCallClaims<unknown>, "holds" | "release" | "take">;
	executeToolCall: (args: {
		localCapabilitySession: LocalCapabilitySession;
		toolCall: LocalToolCall;
	}) => Promise<unknown>;
	onExecutionError: (error: unknown) => void;
	run: RecoverableLocalCapabilityRun | null;
	// Resolves whether the output reached the run; a stale run declines it.
	// `isOwned` stays current across the submission's awaits: the live handler
	// can take the call over before the output is handed to the chat.
	submitToolOutput: (
		submission: LocalCapabilityToolOutputSubmission,
		isOwned: () => boolean,
	) => Promise<boolean>;
}) => {
	const session = run?.localCapabilitySession;
	if (!run || !session) {
		return;
	}

	for (const pendingToolCall of run.pendingLocalCapabilityToolCalls ?? []) {
		const { toolCallId, toolName } = pendingToolCall;
		const owner = claims.take(toolCallId);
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
			if (!claims.holds(toolCallId, owner)) continue;
			if (
				!(await submitToolOutput(submission, () =>
					claims.holds(toolCallId, owner),
				))
			) {
				claims.release(toolCallId, owner);
			}
		} catch (error) {
			claims.release(toolCallId, owner);
			throw error;
		}
	}
};
