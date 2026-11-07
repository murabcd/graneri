import { getLiveHostedActiveStreamSession } from "./hosted-chat-active-stream.mjs";
import { toHostedStoredMessage } from "./hosted-chat-runtime.mjs";
import { projectHostedSteeredGenerationBoundary } from "./hosted-chat-stream-lifecycle.mjs";

// Seals the live session's generation and projects the accepted steer input it
// already holds into the durable stop boundary. Steered messages without a
// durable acceptance have no queue row for the stop to settle, so they are not
// persisted. A persister that lost a write stays failed, so its flush can never
// succeed: the stop still commits, keeping the last persisted snapshot as the
// live reply, instead of leaving the run stopping until it expires.
const sealLiveSessionForStop = async (session, onPersistenceFailure) => {
	session.beginDurableStop();
	await session.waitForSteeredUserMessageReservations();
	session.abort("stopped");
	try {
		await session.persister.flush();
	} catch (error) {
		if (session.persister.failure === null) throw error;
		onPersistenceFailure(session.persister.failure);
	}
	const boundary = session.prepareDurableStopBoundary();
	const { steerAcceptances } = boundary;
	if (steerAcceptances.length === 0) {
		return null;
	}
	const acceptedMessageIds = new Set(
		steerAcceptances.map((acceptance) => acceptance.messageId),
	);
	const isAccepted = (message) => acceptedMessageIds.has(message.id);
	const { completedAssistantMessages, orderedMessageIds } =
		projectHostedSteeredGenerationBoundary({
			consumed: boundary.consumed
				.map((batch) => ({ ...batch, input: batch.input.filter(isAccepted) }))
				.filter((batch) => batch.input.length > 0),
			continuesGeneration: false,
			pending: boundary.pending.filter(isAccepted),
			responseMessage: session.persister.responseMessage,
		});
	return {
		assistantMessages: completedAssistantMessages.map((message) => ({
			...toHostedStoredMessage(message),
			createdAt: boundary.preparedAt,
		})),
		orderedMessageIds,
		steerAcceptances,
	};
};

// The one stop operation for web-produced runs, whether or not this process
// still holds the run's live session. Convex commits the sealed boundary and
// finishes the stop in one transaction; a failed step leaves the session
// retained and the run stopping, so repeating the stop resumes from the same
// boundary.
export const stopHostedAssistantRun = async ({
	activeStreamSessions,
	chatId,
	finishStoppedAssistantRun,
	logLatency,
	requestStopAssistantRun,
	run,
	stopReason,
	workspaceId,
}) => {
	const { _id: runId, assistantMessageId } = run;
	logLatency("stream.stop_start", { runId, stopReason });
	if (run.status !== "stopping") {
		await requestStopAssistantRun({ runId, assistantMessageId, stopReason });
	}
	const liveSession = getLiveHostedActiveStreamSession({
		activeStreamSessions,
		chatId,
		run,
		workspaceId,
	});
	try {
		const steeredGenerationBoundary = liveSession
			? await sealLiveSessionForStop(liveSession, (error) =>
					logLatency("stream.stop_persistence_failed", {
						errorText: error.message,
						runId,
					}),
				)
			: null;
		await finishStoppedAssistantRun({
			workspaceId,
			chatId,
			runId,
			assistantMessageId,
			...(steeredGenerationBoundary && { steeredGenerationBoundary }),
		});
	} catch (error) {
		liveSession?.failDurableStop();
		throw error;
	}
	liveSession?.commitDurableStop();
	logLatency("stream.stop_done", { runId });
};
