import { projectUiMessagesForAssistantGeneration } from "./assistant-generation-context.mjs";
import { pipeHostedActiveStreamEvents } from "./hosted-chat-active-stream.mjs";
import {
	getHostedContinuedAssistantMessage,
	startHostedAssistantExecution,
} from "./hosted-chat-execution.mjs";
import { createHostedAssistantRunFinalizationQueue } from "./hosted-chat-run-finalization-queue.mjs";
import { hasUiMessageContent } from "./ui-message-codec.mjs";

const groupResponsePartsByStep = (parts) => {
	const steps = [];
	for (const part of parts) {
		if (part.type === "step-start" || steps.length === 0) {
			steps.push([]);
		}
		steps.at(-1).push(part);
	}
	return steps;
};

const buildHostedSteeredGenerationTranscript = ({
	consumed,
	pending,
	responseMessage,
}) => {
	const consumedByStep = new Map();
	for (const batch of consumed) {
		const inputs = consumedByStep.get(batch.stepNumber) ?? [];
		inputs.push(...batch.input);
		consumedByStep.set(batch.stepNumber, inputs);
	}

	const transcript = [];
	let assistantParts = [];
	let assistantSegmentIndex = 0;
	const flushAssistant = () => {
		if (assistantParts.length === 0) {
			return;
		}
		transcript.push({
			...responseMessage,
			id:
				assistantSegmentIndex === 0 && transcript.length === 0
					? responseMessage.id
					: `stream-${responseMessage.id}-${assistantSegmentIndex}`,
			parts: assistantParts,
		});
		assistantParts = [];
		assistantSegmentIndex += 1;
	};

	const responseSteps = groupResponsePartsByStep(responseMessage.parts);
	const lastStepNumber = Math.max(
		responseSteps.length - 1,
		...consumed.map((batch) => batch.stepNumber),
	);
	for (let stepNumber = 0; stepNumber <= lastStepNumber; stepNumber += 1) {
		const stepInput = consumedByStep.get(stepNumber) ?? [];
		if (stepInput.length > 0) {
			flushAssistant();
			transcript.push(...stepInput);
		}
		assistantParts.push(...(responseSteps[stepNumber] ?? []));
	}
	flushAssistant();
	transcript.push(...pending);

	return transcript;
};

// The one projection of a steered generation into durable rows, shared by the
// generation transition and the durable stop. The transcript interleaves steer
// input at the step it was consumed. Completed assistant segments without UI
// content are not persisted; the live segment a continuing generation keeps
// streaming into is always kept, because later chunks fill it.
export const projectHostedSteeredGenerationBoundary = ({
	consumed,
	continuesGeneration,
	pending,
	responseMessage,
}) => {
	const transcript = buildHostedSteeredGenerationTranscript({
		consumed,
		pending,
		responseMessage,
	});
	const liveAssistantMessage =
		continuesGeneration && pending.length === 0
			? (transcript.findLast((message) => message.role === "assistant") ?? null)
			: null;
	const completedAssistantMessages = [];
	const orderedMessageIds = [];
	for (const message of transcript) {
		if (message.role === "assistant" && message !== liveAssistantMessage) {
			if (!hasUiMessageContent(message)) {
				continue;
			}
			completedAssistantMessages.push(message);
		}
		orderedMessageIds.push(message.id);
	}
	return {
		completedAssistantMessages,
		liveAssistantMessage,
		orderedMessageIds,
		transcript,
	};
};

// Statuses at which a generation ends cleanly enough to settle accepted steer.
const hostedSteerSettlingStatuses = new Set([
	"completed",
	"waiting_for_local_tools",
	"waiting_for_user",
]);

// How a finished generation settles accepted steer input. A completed one
// commits all of it and continues pending input in a replacement generation. A
// parked one, waiting on desktop tools or a decision, commits only what its
// steps consumed; pending input stays durable for the continuation.
export const selectHostedSteerBoundaryCommit = ({ boundary, status }) => {
	const { consumed, pending, steerAcceptances } = boundary;
	const completes = status === "completed";
	const consumedIds = new Set(
		consumed.flatMap((batch) => batch.input.map((message) => message.id)),
	);
	const committedPending = completes ? pending : [];
	return {
		commits: consumedIds.size > 0 || committedPending.length > 0,
		consumed,
		pending: committedPending,
		startsReplacement: completes && pending.length > 0,
		steerAcceptances: completes
			? steerAcceptances
			: steerAcceptances.filter((acceptance) =>
					consumedIds.has(acceptance.messageId),
				),
	};
};

export const createHostedChatRunResponseStream = async ({
	activeStreamSession,
	agent,
	assistantMessageId,
	assistantRunId,
	chatMessages,
	createUiStream,
	failAssistantRun,
	finalizeAssistantRun,
	finalizedToolSet,
	instructions,
	logLatency,
	onStreamCreateError,
	streamLatencyTracker,
}) => {
	logLatency("ai.agent_created", {
		hasEnabledTools: finalizedToolSet.hasTools,
		instructionsLength: instructions.length,
	});

	let currentAssistantMessageId = assistantMessageId;
	const startExecution = async (messages) => {
		try {
			const continuedMessage = getHostedContinuedAssistantMessage({
				assistantMessageId: currentAssistantMessageId,
				messages,
			});
			activeStreamSession.turnInput.beginGeneration(
				continuedMessage
					? groupResponsePartsByStep(continuedMessage.parts).length
					: 0,
			);
			return await startHostedAssistantExecution({
				agent,
				messages,
				abortSignal: activeStreamSession.abortSignal,
				assistantMessageId: currentAssistantMessageId,
				createUiStream,
				delivery: {
					mode: "stream",
					onMessage: (message) =>
						activeStreamSession.persister.replaceParts(message.parts),
				},
			});
		} catch (error) {
			await onStreamCreateError?.(error);
			let terminalizationError = null;
			try {
				await failAssistantRun({
					runId: assistantRunId,
					assistantMessageId: currentAssistantMessageId,
					errorText: error instanceof Error ? error.message : "Unknown error",
				});
			} catch (failError) {
				terminalizationError = failError;
			} finally {
				activeStreamSession.cleanup();
			}
			return {
				error,
				terminalizationError,
				ok: false,
			};
		}
	};
	const firstExecution = await startExecution(chatMessages);
	if (firstExecution.ok === false) {
		return firstExecution;
	}

	logLatency("ai.stream_created");
	const finalizationQueue = createHostedAssistantRunFinalizationQueue({
		finalizeAssistantRun,
		logLatency,
		runId: assistantRunId,
	});
	let resolveObservedExecution;
	let rejectObservedExecution;
	const observedExecution = new Promise((resolve, reject) => {
		resolveObservedExecution = resolve;
		rejectObservedExecution = reject;
	});
	void observedExecution.catch(() => undefined);
	const responseStream = new TransformStream();
	const responseWriter = responseStream.writable.getWriter();
	void (async () => {
		let execution = firstExecution;
		let messages = chatMessages;
		try {
			for (;;) {
				for await (const chunk of execution.stream) {
					await responseWriter.write(chunk);
				}
				const terminalization = await execution.completion;
				const generationResponseMessage =
					"responseMessage" in terminalization
						? terminalization.responseMessage
						: null;
				let responseMessage = generationResponseMessage;
				const settlesSteer = hostedSteerSettlingStatuses.has(
					terminalization.status,
				);
				if (settlesSteer) {
					activeStreamSession.closeSteeredUserMessageAcceptance();
					await activeStreamSession.waitForSteeredUserMessageReservations();
				}
				const steerCommit = selectHostedSteerBoundaryCommit({
					boundary: settlesSteer
						? activeStreamSession.takeSteeredUserMessageGenerationBoundary()
						: { consumed: [], pending: [], steerAcceptances: [] },
					status: terminalization.status,
				});
				const steeredGeneration = generationResponseMessage
					? projectHostedSteeredGenerationBoundary({
							consumed: steerCommit.consumed,
							continuesGeneration: true,
							pending: steerCommit.pending,
							responseMessage: generationResponseMessage,
						})
					: null;
				const shouldCommitSteeredGeneration =
					steeredGeneration && steerCommit.commits;
				if (shouldCommitSteeredGeneration) {
					const { liveAssistantMessage } = steeredGeneration;
					const nextAssistantMessageId =
						liveAssistantMessage?.id ?? `stream-${crypto.randomUUID()}`;
					await activeStreamSession.persister.transitionGeneration({
						activeAssistantMessage: liveAssistantMessage,
						completedAssistantMessages:
							steeredGeneration.completedAssistantMessages,
						nextAssistantMessageId,
						orderedMessageIds: steeredGeneration.orderedMessageIds,
						steerAcceptances: steerCommit.steerAcceptances,
					});
					currentAssistantMessageId = nextAssistantMessageId;
					if (liveAssistantMessage) {
						responseMessage = liveAssistantMessage;
					}
				}
				if (steeredGeneration && steerCommit.startsReplacement) {
					// A continued SDK response includes the earlier assistant steps.
					// Its transcript replaces that input message instead of appending
					// a second copy of the text, reasoning and tool receipts.
					const continuedMessage = getHostedContinuedAssistantMessage({
						assistantMessageId: generationResponseMessage.id,
						messages,
					});
					messages = projectUiMessagesForAssistantGeneration([
						...(continuedMessage ? messages.slice(0, -1) : messages),
						...steeredGeneration.transcript,
					]);
					execution = await startExecution(messages);
					if (execution.ok === false) {
						throw execution.error;
					}
					activeStreamSession.openSteeredUserMessageAcceptance();
					continue;
				}
				const finalTerminalization = responseMessage
					? { ...terminalization, responseMessage }
					: terminalization;
				activeStreamSession.closeSteeredUserMessageAcceptance();
				logLatency("stream.finish", streamLatencyTracker.getFinishDetails());
				if (finalTerminalization.status !== "aborted") {
					finalizationQueue.setTerminalization(finalTerminalization);
				}
				resolveObservedExecution({ ok: true });
				await responseWriter.close();
				return;
			}
		} catch (error) {
			rejectObservedExecution(error);
			finalizationQueue.setTerminalization({
				errorText:
					error instanceof Error
						? error.message
						: "Unknown active stream persistence error",
				status: "failed",
			});
			try {
				await finalizationQueue.flushAfterClientStream();
			} catch {
				// The client stream still receives the original execution failure.
			}
			await responseWriter.abort(error);
		}
	})();
	const requireObservedExecution = async () => {
		const result = await observedExecution;
		if (!result.ok) {
			throw result.error;
		}
	};
	const persistedStream = pipeHostedActiveStreamEvents({
		onError: async (error) => {
			try {
				await observedExecution;
			} catch {
				// The persistence error below is the terminal failure for this stream.
			}
			finalizationQueue.setTerminalization({
				errorText:
					error instanceof Error
						? error.message
						: "Unknown active stream persistence error",
				status: "failed",
			});
			await finalizationQueue.flushAfterClientStream();
		},
		onFlush: async () => {
			await requireObservedExecution();
			await finalizationQueue.flushAfterClientStream();
		},
		persister: activeStreamSession.persister,
		stream: streamLatencyTracker.wrapStream(responseStream.readable),
	});

	return {
		ok: true,
		responseStream: activeStreamSession.startBroadcast(persistedStream),
	};
};
