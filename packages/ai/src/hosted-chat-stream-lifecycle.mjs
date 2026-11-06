import { projectUiMessagesForAssistantGeneration } from "./assistant-generation-context.mjs";
import { pipeHostedActiveStreamEvents } from "./hosted-chat-active-stream.mjs";
import { startHostedAssistantExecution } from "./hosted-chat-execution.mjs";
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
				const canContinueFromSteer =
					terminalization.status === "completed" ||
					terminalization.status === "waiting_for_user";
				if (canContinueFromSteer) {
					activeStreamSession.closeSteeredUserMessageAcceptance();
					await activeStreamSession.waitForSteeredUserMessageReservations();
				}
				const steerBoundary = canContinueFromSteer
					? activeStreamSession.takeSteeredUserMessageGenerationBoundary()
					: { consumed: [], pending: [], steerAcceptances: [] };
				const steeredGeneration = generationResponseMessage
					? projectHostedSteeredGenerationBoundary({
							consumed: steerBoundary.consumed,
							continuesGeneration: true,
							pending: steerBoundary.pending,
							responseMessage: generationResponseMessage,
						})
					: null;
				const consumedSteerCount = steerBoundary.consumed.reduce(
					(count, batch) => count + batch.input.length,
					0,
				);
				const shouldCommitSteeredGeneration =
					steeredGeneration &&
					(consumedSteerCount > 0 || steerBoundary.pending.length > 0) &&
					(terminalization.status === "completed" ||
						steerBoundary.pending.length === 0);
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
						steerAcceptances: steerBoundary.steerAcceptances,
					});
					currentAssistantMessageId = nextAssistantMessageId;
					if (liveAssistantMessage) {
						responseMessage = liveAssistantMessage;
					}
				}
				if (
					terminalization.status === "completed" &&
					steeredGeneration &&
					steerBoundary.pending.length > 0
				) {
					messages = projectUiMessagesForAssistantGeneration([
						...messages,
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
