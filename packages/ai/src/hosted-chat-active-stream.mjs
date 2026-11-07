import { createActiveStreamPartsUpdate } from "./active-stream-parts-delta.mjs";
import { createHostedChatStreamBroadcast } from "./hosted-chat-stream-broadcast.mjs";
import { createHostedTurnInputBuffer } from "./hosted-chat-turn-input-buffer.mjs";

export const HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS = 250;

export const createHostedActiveStreamKey = ({ workspaceId, chatId }) =>
	`${workspaceId}:${chatId}`;

// The session this process holds for exactly this run generation, or null when
// the chat's live session belongs to another run or generation.
export const getLiveHostedActiveStreamSession = ({
	activeStreamSessions,
	chatId,
	run,
	workspaceId,
}) => {
	const session = activeStreamSessions.get(
		createHostedActiveStreamKey({ workspaceId, chatId }),
	);
	return session?.persister.runId === run._id &&
		session.persister.messageId === run.assistantMessageId
		? session
		: null;
};

export class HostedActiveChatStreamPersister {
	#buffer = "";
	#chatId;
	#finishActiveStreamToolCall;
	#flushPromise = null;
	#flushTimer = null;
	#messageId;
	#latestParts = [];
	#parts = null;
	// `open` accepts output and flushes it; `closing` flushes what it holds but
	// accepts nothing new; `failed` lost a write, so it buffers nothing more and
	// every flush reports that error; `discarded` drops everything.
	#phase = { type: "open" };
	// Parts the server holds after the last successful flush; null forces a
	// full replacement on the next parts flush.
	#persistedParts = null;
	#runId;
	#startActiveStream;
	#startActiveStreamToolCall;
	#transitionActiveStreamGeneration;
	#updateActiveStream;
	#workspaceId;

	constructor({
		chatId,
		finishActiveStreamToolCall,
		messageId,
		runId,
		startActiveStream,
		startActiveStreamToolCall,
		transitionActiveStreamGeneration,
		updateActiveStream,
		workspaceId,
	}) {
		this.#chatId = chatId;
		this.#finishActiveStreamToolCall = finishActiveStreamToolCall;
		this.#messageId = messageId;
		this.#runId = runId;
		this.#startActiveStream = startActiveStream;
		this.#startActiveStreamToolCall = startActiveStreamToolCall;
		this.#transitionActiveStreamGeneration = transitionActiveStreamGeneration;
		this.#updateActiveStream = updateActiveStream;
		this.#workspaceId = workspaceId;
	}

	get messageId() {
		return this.#messageId;
	}

	get runId() {
		return this.#runId;
	}

	// The write this persister lost, or null while persistence holds.
	get failure() {
		return this.#phase.type === "failed" ? this.#phase.error : null;
	}

	get responseMessage() {
		return {
			id: this.#messageId,
			role: "assistant",
			parts: this.#latestParts,
		};
	}

	async start() {
		await this.#startActiveStream({
			workspaceId: this.#workspaceId,
			chatId: this.#chatId,
			runId: this.#runId,
		});
	}

	append(delta) {
		if (this.#phase.type !== "open" || !delta) {
			return;
		}

		this.#buffer += delta;
		this.#scheduleFlush();
	}

	// `parts` must be an immutable snapshot (as `readUIMessageStream` yields):
	// it becomes the diff baseline for the next flush.
	replaceParts(parts) {
		if (this.#phase.type === "failed") {
			// The live response still advances; only its persistence stopped.
			this.#latestParts = parts;
			return;
		}
		if (this.#phase.type !== "open") {
			return;
		}

		this.#latestParts = parts;
		this.#parts = parts;
		this.#scheduleFlush();
	}

	get #isDiscarded() {
		return this.#phase.type === "discarded";
	}

	#scheduleFlush() {
		if (
			this.#flushTimer ||
			this.#flushPromise ||
			this.#phase.type === "failed" ||
			this.#isDiscarded
		) {
			return;
		}

		this.#flushTimer = setTimeout(() => {
			this.#flushTimer = null;
			// flush retains failures for the terminal caller; scheduled work is observed.
			void this.flush().catch(() => undefined);
		}, HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS);
	}

	async startToolCall({ input, toolCallId, toolName }) {
		await this.#startActiveStreamToolCall({
			workspaceId: this.#workspaceId,
			chatId: this.#chatId,
			runId: this.#runId,
			assistantMessageId: this.#messageId,
			toolCallId,
			toolName,
			inputJson: stringifyToolPayload(input),
		});
	}

	async finishToolCall({ errorText, output, status, toolCallId }) {
		await this.#finishActiveStreamToolCall({
			workspaceId: this.#workspaceId,
			chatId: this.#chatId,
			runId: this.#runId,
			assistantMessageId: this.#messageId,
			toolCallId,
			status,
			outputJson: stringifyToolPayload(output),
			errorText,
		});
	}

	async transitionGeneration(args) {
		await this.flush();
		await this.#transitionActiveStreamGeneration({
			...args,
			assistantMessageId: this.#messageId,
			runId: this.#runId,
			workspaceId: this.#workspaceId,
			chatId: this.#chatId,
		});
		this.#messageId = args.nextAssistantMessageId;
		this.#latestParts = args.activeAssistantMessage?.parts ?? [];
		this.#buffer = "";
		this.#parts = null;
		this.#persistedParts = null;
	}

	async flush() {
		if (this.#isDiscarded) return;
		if (this.#phase.type === "failed") throw this.#phase.error;
		this.#clearFlushTimer();
		do {
			if (!this.#flushPromise) {
				this.#flushPromise = this.#drain()
					.catch((error) => {
						throw this.#fail(error);
					})
					.finally(() => {
						this.#flushPromise = null;
						if (this.#buffer || this.#parts !== null) this.#scheduleFlush();
					});
			}
			await this.#flushPromise;
		} while (
			!this.#isDiscarded &&
			(this.#flushPromise || this.#buffer || this.#parts !== null)
		);
	}

	// A lost write leaves the server behind what this process holds, so nothing
	// later can be persisted in order: the rest is dropped, not buffered.
	#fail(error) {
		if (this.#phase.type === "failed") return this.#phase.error;
		const failure =
			error instanceof Error
				? error
				: new Error("Active stream persistence failed.", { cause: error });
		if (!this.#isDiscarded) this.#phase = { type: "failed", error: failure };
		this.#buffer = "";
		this.#parts = null;
		this.#clearFlushTimer();
		return failure;
	}

	#clearFlushTimer() {
		if (this.#flushTimer) {
			clearTimeout(this.#flushTimer);
			this.#flushTimer = null;
		}
	}

	async #drain() {
		while (!this.#isDiscarded && (this.#buffer || this.#parts !== null)) {
			const delta = this.#buffer;
			const parts = this.#parts;
			this.#buffer = "";
			this.#parts = null;
			const partsUpdate =
				parts === null
					? null
					: createActiveStreamPartsUpdate(this.#persistedParts, parts);
			if (!delta && !partsUpdate) {
				continue;
			}
			await this.#updateActiveStream({
				workspaceId: this.#workspaceId,
				chatId: this.#chatId,
				runId: this.#runId,
				assistantMessageId: this.#messageId,
				...(delta && { delta }),
				...partsUpdate,
			});
			if (parts !== null) {
				this.#persistedParts = parts;
			}
		}
	}

	async closePersistence() {
		if (this.#phase.type === "open") this.#phase = { type: "closing" };
		await this.flush();
		this.discardPending();
	}

	discardPending() {
		this.#phase = { type: "discarded" };
		this.#buffer = "";
		this.#parts = null;
		this.#clearFlushTimer();
	}
}

export const createHostedActiveStreamSession = ({
	controllers,
	persister,
	streamKey,
	turnInput,
}) => {
	const abortController = new AbortController();
	const broadcast = createHostedChatStreamBroadcast();
	const steerAcceptancesByMessageId = new Map();
	const steerReservationWaiters = new Set();
	let outstandingSteerReservations = 0;
	// `live` until a durable stop begins; only a live session accepts steered
	// input, and only while its generation is open to it. `stopping` retains the
	// session for that stop: its attempt is `sealing` while a stop operation runs
	// and `failed` after one failed, so a repeated stop resumes from the same
	// prepared boundary. `disposed` is terminal.
	let lifecycle = { phase: "live", acceptsSteering: true };
	const acceptsSteering = () =>
		lifecycle.phase === "live" && lifecycle.acceptsSteering;
	const setLiveSteering = (acceptsSteering) => {
		if (lifecycle.phase === "live")
			lifecycle = { phase: "live", acceptsSteering };
	};
	const requireStopping = (message) => {
		if (lifecycle.phase !== "stopping") throw new Error(message);
		return lifecycle;
	};
	const attachSteeredUserMessage = (message, acceptance) => {
		const existing = steerAcceptancesByMessageId.get(message.id);
		if (existing) {
			if (
				existing.queuedMessageId !== acceptance?.queuedMessageId ||
				existing.claimVersion !== acceptance?.claimVersion
			) {
				throw new Error("Steered message has conflicting durable acceptances.");
			}
			return true;
		}
		turnInput.extendSteerInput(message);
		if (acceptance) {
			steerAcceptancesByMessageId.set(message.id, acceptance);
		}
		return true;
	};

	// A steer boundary carries the durable acceptance of every steered message it
	// contains; messages attached without one have no queue row to settle.
	const collectSteerAcceptances = (boundary) =>
		[...boundary.consumed.flatMap((batch) => batch.input), ...boundary.pending]
			.map((message) => steerAcceptancesByMessageId.get(message.id))
			.filter((acceptance) => acceptance !== undefined);
	const forgetSteerAcceptances = (acceptances) => {
		for (const acceptance of acceptances) {
			steerAcceptancesByMessageId.delete(acceptance.messageId);
		}
	};

	const releaseSteerReservation = () => {
		outstandingSteerReservations -= 1;
		if (outstandingSteerReservations === 0) {
			for (const resolve of steerReservationWaiters) {
				resolve();
			}
			steerReservationWaiters.clear();
		}
	};
	const disposeSession = () => {
		lifecycle = { phase: "disposed" };
		turnInput.clear();
		steerAcceptancesByMessageId.clear();
		persister.discardPending();
		broadcast.close();
		if (controllers.get(streamKey) === session) {
			controllers.delete(streamKey);
		}
	};

	const session = {
		abort(reason) {
			abortController.abort(reason);
		},
		abortSignal: abortController.signal,
		acceptSteeredUserMessage(message, acceptance = null) {
			if (!acceptsSteering()) {
				return false;
			}
			return attachSteeredUserMessage(message, acceptance);
		},
		closeSteeredUserMessageAcceptance() {
			setLiveSteering(false);
		},
		openSteeredUserMessageAcceptance() {
			if (!abortController.signal.aborted) setLiveSteering(true);
		},
		reserveSteeredUserMessageAcceptance() {
			if (!acceptsSteering()) {
				return null;
			}
			outstandingSteerReservations += 1;
			let released = false;
			let attached = false;
			return {
				accept(message, acceptance = null) {
					// A reservation taken before a durable stop lands until the stop
					// seals its boundary, which waits for every reservation.
					if (
						released ||
						attached ||
						lifecycle.phase === "disposed" ||
						(lifecycle.phase === "stopping" && lifecycle.boundary)
					) {
						return false;
					}
					attached = true;
					return attachSteeredUserMessage(message, acceptance);
				},
				release() {
					if (released) {
						return;
					}
					released = true;
					releaseSteerReservation();
				},
			};
		},
		persister,
		streamKey,
		turnInput,
		async start() {
			await persister.start();
			const existingSession = controllers.get(streamKey);
			if (existingSession && existingSession !== session) {
				existingSession.supersede(session);
			}
			controllers.set(streamKey, session);
		},
		isBroadcastClosed() {
			return broadcast.isClosed();
		},
		cleanup() {
			if (lifecycle.phase === "stopping") {
				return;
			}
			disposeSession();
		},
		// A newer session for the same chat replaces this one. A live session
		// still streaming hands it the input it holds; one whose broadcast closed
		// is finishing, and its finalizer owns that input and disposes it. A
		// durable stop that already failed can no longer be resumed from this
		// process, so its retained session is disposed; a stop still sealing
		// commits and disposes it itself.
		supersede(targetSession) {
			if (lifecycle.phase === "live") {
				if (broadcast.isClosed()) return;
				session.transferPendingInputTo(targetSession);
				session.abort("superseded");
				disposeSession();
				return;
			}
			if (lifecycle.phase === "stopping" && lifecycle.attempt === "failed") {
				session.abort("superseded");
				disposeSession();
			}
		},
		beginDurableStop() {
			if (lifecycle.phase === "disposed") {
				throw new Error("Durable stop cannot begin on a disposed session.");
			}
			lifecycle =
				lifecycle.phase === "stopping"
					? { ...lifecycle, attempt: "sealing" }
					: { phase: "stopping", attempt: "sealing", boundary: null };
		},
		failDurableStop() {
			if (lifecycle.phase === "stopping") {
				lifecycle = { ...lifecycle, attempt: "failed" };
			}
		},
		commitDurableStop() {
			const stopping = requireStopping("Durable stop was not prepared.");
			forgetSteerAcceptances(stopping.boundary?.steerAcceptances ?? []);
			disposeSession();
		},
		prepareDurableStopBoundary() {
			const stopping = requireStopping("Durable stop was not started.");
			if (stopping.boundary) {
				return stopping.boundary;
			}
			const boundary = turnInput.takeSteerGenerationBoundary();
			const preparedBoundary = Object.freeze({
				consumed: Object.freeze(
					boundary.consumed.map((batch) =>
						Object.freeze({
							input: Object.freeze([...batch.input]),
							stepNumber: batch.stepNumber,
						}),
					),
				),
				pending: Object.freeze([...boundary.pending]),
				preparedAt: Date.now(),
				steerAcceptances: Object.freeze(collectSteerAcceptances(boundary)),
			});
			lifecycle = { ...stopping, boundary: preparedBoundary };
			return preparedBoundary;
		},
		takePendingSteeredUserMessages(stepNumber) {
			return turnInput.takeSteerInput(stepNumber);
		},
		takeSteeredUserMessageGenerationBoundary() {
			const boundary = turnInput.takeSteerGenerationBoundary();
			const steerAcceptances = collectSteerAcceptances(boundary);
			forgetSteerAcceptances(steerAcceptances);
			return {
				...boundary,
				steerAcceptances,
			};
		},
		transferPendingInputTo(targetSession) {
			for (const message of turnInput.takeForReplacement()) {
				targetSession.acceptSteeredUserMessage(
					message,
					steerAcceptancesByMessageId.get(message.id),
				);
			}
			steerAcceptancesByMessageId.clear();
		},
		waitForSteeredUserMessageReservations() {
			if (outstandingSteerReservations === 0) {
				return Promise.resolve();
			}
			return new Promise((resolve) => {
				steerReservationWaiters.add(resolve);
			});
		},
		streamId: broadcast.streamId,
		subscribe(position) {
			return broadcast.subscribe(position);
		},
		startBroadcast(stream) {
			return broadcast.start(stream);
		},
	};

	return session;
};

export const createHostedActiveChatStreamSession = ({
	callbacks,
	chatId,
	controllers,
	messageId = `stream-${crypto.randomUUID()}`,
	runId,
	workspaceId,
}) =>
	createHostedActiveStreamSession({
		controllers,
		streamKey: createHostedActiveStreamKey({
			workspaceId,
			chatId,
		}),
		turnInput: createHostedTurnInputBuffer(),
		persister: new HostedActiveChatStreamPersister({
			workspaceId,
			chatId,
			messageId,
			runId,
			...callbacks,
		}),
	});

const stringifyToolPayload = (payload) => {
	if (payload === undefined) {
		return undefined;
	}

	try {
		return JSON.stringify(payload);
	} catch (error) {
		throw new TypeError("Failed to serialize active stream tool payload.", {
			cause: error,
		});
	}
};

const persistHostedActiveStreamToolChunk = async ({ chunk, persister }) => {
	if (chunk.type === "tool-input-available") {
		await persister.startToolCall({
			toolCallId: chunk.toolCallId,
			toolName: chunk.toolName,
			input: chunk.input,
		});
		return;
	}

	if (chunk.type === "tool-input-error") {
		await persister.startToolCall({
			toolCallId: chunk.toolCallId,
			toolName: chunk.toolName,
			input: chunk.input,
		});
		await persister.finishToolCall({
			toolCallId: chunk.toolCallId,
			status: "failed",
			errorText: chunk.errorText,
		});
		return;
	}

	if (chunk.type === "tool-output-available") {
		await persister.finishToolCall({
			toolCallId: chunk.toolCallId,
			status: "completed",
			output: chunk.output,
		});
		return;
	}

	if (chunk.type === "tool-output-error") {
		await persister.finishToolCall({
			toolCallId: chunk.toolCallId,
			status: "failed",
			errorText: chunk.errorText,
		});
		return;
	}

	if (chunk.type === "tool-output-denied") {
		await persister.finishToolCall({
			toolCallId: chunk.toolCallId,
			status: "denied",
			errorText: chunk.errorText,
		});
	}
};

export const pipeHostedActiveStreamEvents = ({
	onError,
	onFlush,
	persister,
	stream,
}) =>
	stream.pipeThrough(
		new TransformStream({
			async transform(chunk, controller) {
				try {
					if (chunk.type === "text-delta") {
						persister.append(chunk.delta);
					}

					await persistHostedActiveStreamToolChunk({ chunk, persister });
					controller.enqueue(chunk);
				} catch (error) {
					await onError(error);
					throw error;
				}
			},
			async flush() {
				try {
					await onFlush();
				} catch (error) {
					await onError(error);
					throw error;
				}
			},
		}),
	);
