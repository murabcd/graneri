import { randomUUID } from "node:crypto";
import { createTranscriptionLifecycle } from "./desktop-transcription-lifecycle.mjs";
import {
	createEmptyLiveTranscriptState,
	createTranscriptRecoveryStatus,
} from "./desktop-transcription-runtime.mjs";
import { createDesktopSystemAudioAttachment } from "./desktop-transcription-system-audio.mjs";

const maxRecoveryAttempts = 3;
const recoveryBackoffMs = [750, 1_500, 3_000];
const realtimeSessionRolloverMs = 29 * 60 * 1000;

export function createDesktopTranscriptionSession({
	attribution,
	capture,
	diagnostics,
	environment,
	powerSaveBlocker,
	runtime,
	state,
	transport,
}) {
	let transcriptionConfig = {
		autoStartKey: null,
		lang: undefined,
		scopeKey: null,
	};
	let transcriptionPolicy = null;
	let transcriptionRecoveryAttempt = 0;
	let transcriptionRolloverTimeoutId = null;
	let transcriptionLastHandledAutoStartKey = null;
	const lifecycle = createTranscriptionLifecycle();
	let currentTranscriptionSessionCorrelationId = null;
	const getTranscriptionSessionState = state.get;
	const patchState = state.patch;
	const emitEvent = state.emit;

	const createSystemAudioStatusFromPolicy = (policy) => ({
		state: !policy.systemAudioCapability.isSupported ? "unsupported" : "ready",
		sourceMode: policy.systemAudioCapability.sourceMode,
	});

	const resolveCurrentSystemAudioStatus = (policy) => {
		if (!policy.systemAudioCapability.isSupported) {
			return createSystemAudioStatusFromPolicy(policy);
		}

		if (runtime.isActive("them")) {
			return {
				sourceMode: runtime.getSourceMode("them"),
				state: "connected",
			};
		}

		return createSystemAudioStatusFromPolicy(policy);
	};

	const normalizeTranscriptionError = (error) => {
		if (!(error instanceof Error)) {
			return {
				code: "unknown",
				message: "Failed to start live transcription.",
			};
		}

		const message = error.message;
		const normalizedMessage = message.toLowerCase();

		if (
			normalizedMessage.includes("blocked") ||
			normalizedMessage.includes("microphone access") ||
			normalizedMessage.includes("not configured") ||
			normalizedMessage.includes("permission") ||
			normalizedMessage.includes("system settings")
		) {
			return {
				code: "permission_denied",
				message,
			};
		}

		if (
			normalizedMessage.includes("unavailable") ||
			normalizedMessage.includes("missing")
		) {
			return {
				code: "device_unavailable",
				message,
			};
		}

		if (normalizedMessage.includes("connect")) {
			return {
				code: "connection_failed",
				message,
			};
		}

		return {
			code: "configuration_failed",
			message,
		};
	};

	const clearTranscriptionRolloverTimeout = () => {
		if (transcriptionRolloverTimeoutId == null) {
			return;
		}

		clearTimeout(transcriptionRolloverTimeoutId);
		transcriptionRolloverTimeoutId = null;
	};

	const scheduleTranscriptionRollover = () => {
		clearTranscriptionRolloverTimeout();

		transcriptionRolloverTimeoutId = setTimeout(() => {
			transcriptionRolloverTimeoutId = null;
			void handleDesktopTransportInterrupted({
				message: "Realtime transcription session reached the rollover window.",
				planned: true,
				speaker: "you",
			});
		}, realtimeSessionRolloverMs);
	};

	const refreshTranscriptionPolicy = () => {
		transcriptionPolicy = environment.createPolicy();

		patchState({
			isAvailable: environment.isAvailable(),
			systemAudioStatus: resolveCurrentSystemAudioStatus(transcriptionPolicy),
		});

		return transcriptionPolicy;
	};

	const getTranscriptionPolicy = () =>
		transcriptionPolicy ?? refreshTranscriptionPolicy();

	// The system-audio status to publish once speakers changed; before any
	// policy is resolved there is nothing newer than the published status.
	const resolveSessionSystemAudioStatus = () =>
		transcriptionPolicy
			? resolveCurrentSystemAudioStatus(transcriptionPolicy)
			: getTranscriptionSessionState().systemAudioStatus;

	const ensureDesktopMicrophonePermissionGranted = async () => {
		let microphonePermission = environment.getMicrophonePermission();

		if (microphonePermission.state === "granted") {
			return;
		}

		if (
			microphonePermission.state === "prompt" &&
			microphonePermission.canRequest
		) {
			await environment.requestMicrophonePermission();
			microphonePermission = environment.getMicrophonePermission();
		}

		if (microphonePermission.state === "granted") {
			return;
		}

		if (microphonePermission.state === "blocked") {
			throw new Error(
				"Microphone access is blocked. Enable it in system settings, then try again.",
			);
		}

		if (microphonePermission.state === "unsupported") {
			throw new Error("Microphone capture is not available on this platform.");
		}

		throw new Error(
			"Microphone access is required to start live transcription.",
		);
	};

	const requestTranscriptionAutoStart = (autoStartKey) => {
		if (
			autoStartKey == null ||
			transcriptionLastHandledAutoStartKey === autoStartKey ||
			["starting", "listening", "reconnecting"].includes(
				getTranscriptionSessionState().phase,
			)
		) {
			return;
		}

		void startDesktopTranscriptionSession().then((didStart) => {
			if (didStart) {
				transcriptionLastHandledAutoStartKey = autoStartKey;
			}
		});
	};

	const configureDesktopTranscriptionSession = ({
		autoStartKey = null,
		lang,
		scopeKey = null,
	}) => {
		const previousScopeKey = transcriptionConfig.scopeKey;
		transcriptionConfig = {
			autoStartKey,
			lang,
			scopeKey,
		};

		patchState({
			autoStartKey,
			isAvailable: environment.isAvailable(),
			scopeKey,
		});
		refreshTranscriptionPolicy();

		if (previousScopeKey !== scopeKey) {
			transcriptionLastHandledAutoStartKey = null;
			void stopDesktopTranscriptionSession({
				preserveUtterances: false,
				reason: "configure-scope-changed",
				resetError: true,
				resetRecovery: true,
			});
		}

		if (autoStartKey != null) {
			requestTranscriptionAutoStart(autoStartKey);
		}
	};

	const stopTranscriptionSpeakerTransport = async (speaker) => {
		await transport.stop(speaker, {
			getLiveItemId: (currentSpeaker) => runtime.getLiveItemId(currentSpeaker),
		});
		runtime.appendTail(speaker);
	};

	const speakerCaptures = {
		you: {
			source: "microphone",
			start: capture.startMicrophone,
			stop: capture.stopMicrophone,
		},
		them: {
			source: "systemAudio",
			start: capture.startSystemAudio,
			stop: capture.stopSystemAudio,
		},
	};

	const stopTranscriptionSpeakerCapture = async (speaker) => {
		lifecycle.releaseSpeaker(speaker);
		await speakerCaptures[speaker].stop();
		runtime.reset(speaker);
	};

	const stopTranscriptionSpeaker = async (speaker) => {
		await stopTranscriptionSpeakerTransport(speaker);
		await stopTranscriptionSpeakerCapture(speaker);
	};

	const cleanupDesktopTranscriptionSession = async () => {
		await Promise.all([
			stopTranscriptionSpeakerTransport("you"),
			stopTranscriptionSpeakerTransport("them"),
		]);
		await stopTranscriptionSpeakerCapture("you");
		await stopTranscriptionSpeakerCapture("them");
		await attribution.stop();
		clearTranscriptionRolloverTimeout();
	};

	// State shared by every lifecycle exit once speakers are torn down. Callers
	// add the resulting phase so no intermediate phase is ever published.
	const createReleasedSessionPatch = ({ preserveUtterances }) => ({
		isConnecting: false,
		isListening: false,
		liveTranscript: createEmptyLiveTranscriptState(),
		systemAudioStatus: resolveSessionSystemAudioStatus(),
		utterances: preserveUtterances
			? getTranscriptionSessionState().utterances
			: [],
	});

	const enterFailedTranscriptionState = ({
		error,
		powerSaveReason,
		preserveUtterances,
	}) => {
		currentTranscriptionSessionCorrelationId = null;
		patchState({
			...createReleasedSessionPatch({ preserveUtterances }),
			error,
			phase: "failed",
			recoveryStatus: createTranscriptRecoveryStatus({
				attempt: transcriptionRecoveryAttempt,
				maxAttempts: maxRecoveryAttempts,
				message: error.message,
				state: "failed",
			}),
		});
		powerSaveBlocker.stop({
			reason: powerSaveReason,
		});
	};

	const connectDesktopTranscriptionSpeaker = async ({
		lang,
		operationId,
		sourceMode,
		speaker,
	}) => {
		const speakerCapture = speakerCaptures[speaker];
		const { source } = speakerCapture;
		if (!capture.getSampleRate(source)) {
			await speakerCapture.start();
		}

		if (!lifecycle.isCurrent(operationId)) {
			await speakerCapture.stop().catch(() => {});
			return false;
		}

		try {
			await transport.start({
				lang,
				source,
				speaker,
			});
		} catch (error) {
			await speakerCapture.stop().catch(() => {});
			throw error;
		}

		if (!lifecycle.isCurrent(operationId)) {
			await transport.stop(speaker).catch(() => {});
			await speakerCapture.stop().catch(() => {});
			return false;
		}

		runtime.connect(speaker, sourceMode);
		lifecycle.markSpeakerConnected(speaker, operationId);
		return true;
	};

	const systemAudio = createDesktopSystemAudioAttachment({
		connectSpeaker: ({ operationId, sourceMode }) =>
			connectDesktopTranscriptionSpeaker({
				lang: transcriptionConfig.lang,
				operationId,
				sourceMode,
				speaker: "them",
			}),
		diagnostics,
		getPhase: () => getTranscriptionSessionState().phase,
		getPolicy: getTranscriptionPolicy,
		isCurrentOperation: lifecycle.isCurrent,
		publishStatus: (policy) =>
			patchState({
				systemAudioStatus: resolveCurrentSystemAudioStatus(policy),
			}),
		runtime,
	});

	// Every new lifecycle operation drops the timers the previous one armed.
	const cancelLifecycleTimers = () => {
		lifecycle.clearReconnect();
		clearTranscriptionRolloverTimeout();
		systemAudio.cancelRetry();
	};

	const enterReconnectingState = ({ attempt, message }) => {
		transcriptionRecoveryAttempt = attempt;
		patchState({
			...createReleasedSessionPatch({ preserveUtterances: true }),
			error: null,
			isConnecting: true,
			phase: "reconnecting",
			recoveryStatus: createTranscriptRecoveryStatus({
				attempt,
				maxAttempts: maxRecoveryAttempts,
				message,
				state: "reconnecting",
			}),
		});
	};

	const scheduleDesktopTranscriptionReconnect = ({ delay, operationId }) =>
		lifecycle.scheduleReconnect({
			delay,
			operationId,
			restart: () =>
				startTrackedDesktopTranscription({
					preserveUtterances: true,
					reason: "reconnect",
				}),
		});

	const getReconnectDelay = (attempt) =>
		recoveryBackoffMs[attempt - 1] ??
		recoveryBackoffMs[recoveryBackoffMs.length - 1];

	const runDesktopTranscriptionStart = async ({
		operationId,
		preserveUtterances,
		reason,
	}) => {
		cancelLifecycleTimers();
		const policy = getTranscriptionPolicy();
		currentTranscriptionSessionCorrelationId = randomUUID();
		capture.clearBufferedChunks();
		powerSaveBlocker.start({
			reason,
		});

		patchState({
			error: null,
			isConnecting: true,
			isListening: false,
			liveTranscript: createEmptyLiveTranscriptState(),
			phase: reason === "reconnect" ? "reconnecting" : "starting",
			recoveryStatus:
				reason === "reconnect"
					? getTranscriptionSessionState().recoveryStatus
					: createTranscriptRecoveryStatus(),
			systemAudioStatus: resolveCurrentSystemAudioStatus(policy),
			utterances: preserveUtterances
				? getTranscriptionSessionState().utterances
				: [],
		});

		try {
			await ensureDesktopMicrophonePermissionGranted();
			if (
				policy.systemAudioCapability.isSupported &&
				policy.systemAudioCapability.sourceMode === "desktop-native"
			) {
				await capture.startCombined();
			}
			await connectDesktopTranscriptionSpeaker({
				lang: transcriptionConfig.lang,
				operationId,
				sourceMode: "unsupported",
				speaker: "you",
			});

			if (!lifecycle.isCurrent(operationId)) {
				return false;
			}

			let didAutoAttachSystemAudio = false;
			if (policy.systemAudioCapability.shouldAutoBootstrap) {
				diagnostics.logTurnDebug("system_audio.auto_attach_before_listening", {
					operationId,
					sourceMode: policy.systemAudioCapability.sourceMode,
				});
				didAutoAttachSystemAudio = await systemAudio.attach({
					automatic: true,
					operationId,
				});
			}

			if (!lifecycle.isCurrent(operationId)) {
				return false;
			}

			transcriptionRecoveryAttempt = 0;
			patchState({
				error: null,
				isConnecting: false,
				isListening: true,
				phase: "listening",
				recoveryStatus: createTranscriptRecoveryStatus(),
			});
			scheduleTranscriptionRollover();
			void attribution.start();

			if (
				policy.systemAudioCapability.shouldAutoBootstrap &&
				!didAutoAttachSystemAudio
			) {
				systemAudio.scheduleRetry({
					attempt: 0,
					message: "Automatic system audio did not attach before listening.",
					operationId,
				});
			}

			return true;
		} catch (error) {
			if (!lifecycle.isCurrent(operationId)) {
				return false;
			}

			const normalizedError = normalizeTranscriptionError(error);
			await cleanupDesktopTranscriptionSession();

			if (!lifecycle.isCurrent(operationId)) {
				return false;
			}

			if (normalizedError.code === "connection_failed") {
				const nextAttempt = transcriptionRecoveryAttempt + 1;
				if (nextAttempt <= maxRecoveryAttempts) {
					enterReconnectingState({
						attempt: nextAttempt,
						message: normalizedError.message,
					});
					scheduleDesktopTranscriptionReconnect({
						delay: getReconnectDelay(nextAttempt),
						operationId,
					});
					return false;
				}
			}

			enterFailedTranscriptionState({
				error: normalizedError,
				powerSaveReason: "start_failed",
				preserveUtterances,
			});

			if (normalizedError.code === "permission_denied") {
				emitEvent({
					type: "session.permission_failure",
					error: normalizedError,
				});
			}

			return false;
		}
	};

	async function handleDesktopTransportInterrupted({
		message,
		planned = false,
		speaker,
	}) {
		const operationId = lifecycle.current();
		const isCurrentSpeaker = lifecycle.isCurrentSpeaker(speaker);
		diagnostics.logError({
			error: {
				isCurrentSpeaker,
				message,
				operationId,
				phase: getTranscriptionSessionState().phase,
				speaker,
				themActive: runtime.isActive("them"),
				youActive: runtime.isActive("you"),
			},
			message: "[transcription] transport interrupted",
		});

		// Stops, restarts, and an earlier interruption all claim a new operation
		// before tearing speakers down, so anything reported afterwards by the
		// superseded transports is already handled.
		if (!isCurrentSpeaker) {
			return;
		}

		if (speaker === "them") {
			await stopTranscriptionSpeaker("them");
			if (!lifecycle.isCurrent(operationId)) {
				return;
			}

			systemAudio.cancelRetry();
			patchState({
				systemAudioStatus: resolveSessionSystemAudioStatus(),
			});

			if (transcriptionPolicy?.systemAudioCapability.shouldAutoBootstrap) {
				systemAudio.scheduleRetry({
					attempt: 0,
					message,
					operationId,
				});
			}

			return;
		}

		const recoveryOperationId = lifecycle.claim();
		cancelLifecycleTimers();

		const nextAttempt = planned ? 0 : transcriptionRecoveryAttempt + 1;
		const canRecover = nextAttempt <= maxRecoveryAttempts;
		if (canRecover) {
			enterReconnectingState({
				attempt: nextAttempt,
				message,
			});
		}

		await lifecycle.runRecoveryTeardown(cleanupDesktopTranscriptionSession);

		if (!lifecycle.isCurrent(recoveryOperationId)) {
			return;
		}

		if (!canRecover) {
			enterFailedTranscriptionState({
				error: {
					code: "connection_failed",
					message,
				},
				powerSaveReason: "reconnect_failed",
				preserveUtterances: true,
			});
			return;
		}

		scheduleDesktopTranscriptionReconnect({
			delay: planned ? 0 : getReconnectDelay(nextAttempt),
			operationId: recoveryOperationId,
		});
	}

	const startTrackedDesktopTranscription = ({ preserveUtterances, reason }) =>
		lifecycle.runStart((operationId) =>
			runDesktopTranscriptionStart({
				operationId,
				preserveUtterances,
				reason,
			}),
		);

	const startDesktopTranscriptionSession = async () =>
		await startTrackedDesktopTranscription({
			preserveUtterances: false,
			reason: "manual",
		});

	const isDesktopTranscriptionSessionIdle = () =>
		getTranscriptionSessionState().phase === "idle" &&
		!getTranscriptionSessionState().isConnecting &&
		!getTranscriptionSessionState().isListening &&
		!runtime.isActive("them") &&
		!runtime.isActive("you");

	const resetIdleDesktopTranscriptionSession = ({
		resetError,
		resetRecovery,
	}) => {
		transcriptionRecoveryAttempt = 0;
		if (resetError || resetRecovery) {
			patchState({
				error: resetError ? null : getTranscriptionSessionState().error,
				recoveryStatus: resetRecovery
					? createTranscriptRecoveryStatus()
					: getTranscriptionSessionState().recoveryStatus,
			});
		}
	};

	const stopDesktopTranscriptionSession = async ({
		preserveUtterances = true,
		reason = "unspecified",
		resetError = false,
		resetRecovery = true,
	} = {}) => {
		const startedAt = Date.now();
		const stopEvent = {
			event: "transcription.stop",
			action: "stop",
			correlation_id: currentTranscriptionSessionCorrelationId,
			is_connecting_before_stop: getTranscriptionSessionState().isConnecting,
			is_listening_before_stop: getTranscriptionSessionState().isListening,
			phase_before_stop: getTranscriptionSessionState().phase,
			preserve_utterances: preserveUtterances,
			reason,
			reset_error: resetError,
			reset_recovery: resetRecovery,
			scope_key: getTranscriptionSessionState().scopeKey,
			speaker_them_active_before_stop: runtime.isActive("them"),
			speaker_you_active_before_stop: runtime.isActive("you"),
			timestamp: new Date().toISOString(),
			workspace_id: environment.getWorkspaceId(),
		};

		try {
			if (isDesktopTranscriptionSessionIdle()) {
				resetIdleDesktopTranscriptionSession({
					resetError,
					resetRecovery,
				});
				powerSaveBlocker.stop({
					reason: "idle_reset",
				});
				stopEvent.outcome = "idle_reset";
				return;
			}

			const pendingStop = lifecycle.getPendingStop();
			if (pendingStop) {
				stopEvent.outcome = "deduplicated";
				return await pendingStop;
			}

			const phaseBeforeStop = getTranscriptionSessionState().phase;
			const operationId = lifecycle.claim();
			stopEvent.operation_id = operationId;
			cancelLifecycleTimers();
			patchState({
				isConnecting: false,
				isListening: false,
				phase: "stopping",
			});

			await lifecycle.runStop(() =>
				cleanupDesktopTranscriptionSession().then(() => {
					if (!lifecycle.isCurrent(operationId)) {
						return;
					}

					transcriptionRecoveryAttempt = 0;
					currentTranscriptionSessionCorrelationId = null;
					powerSaveBlocker.stop({
						reason,
					});
					patchState({
						...createReleasedSessionPatch({ preserveUtterances }),
						error: resetError ? null : getTranscriptionSessionState().error,
						// Stopping a failed session keeps its failure visible until the
						// caller explicitly clears the error.
						phase:
							phaseBeforeStop === "failed" && !resetError ? "failed" : "idle",
						recoveryStatus: resetRecovery
							? createTranscriptRecoveryStatus()
							: getTranscriptionSessionState().recoveryStatus,
					});
				}),
			);
			stopEvent.outcome = "stopped";
		} catch (error) {
			stopEvent.outcome = "error";
			stopEvent.error = diagnostics.serializeError(error);
			throw error;
		} finally {
			stopEvent.phase_after_stop = getTranscriptionSessionState().phase;
			stopEvent.is_connecting_after_stop =
				getTranscriptionSessionState().isConnecting;
			stopEvent.is_listening_after_stop =
				getTranscriptionSessionState().isListening;
			stopEvent.speaker_them_active_after_stop = runtime.isActive("them");
			stopEvent.speaker_you_active_after_stop = runtime.isActive("you");

			diagnostics.appendDebugEvent("transcription.stop", stopEvent);
			diagnostics.emitWideEvent({
				event: stopEvent,
				level: stopEvent.outcome === "error" ? "error" : "info",
				startedAt,
			});
		}
	};

	const requestDesktopTranscriptionSystemAudio = async () => {
		if (getTranscriptionSessionState().phase !== "listening") {
			return false;
		}

		systemAudio.cancelRetry();
		return await systemAudio.attach({
			automatic: false,
			operationId: lifecycle.current(),
		});
	};

	const detachDesktopTranscriptionSystemAudio = async () => {
		systemAudio.cancelRetry();
		await stopTranscriptionSpeaker("them");

		patchState({
			systemAudioStatus: resolveSessionSystemAudioStatus(),
		});
	};
	return {
		configure: configureDesktopTranscriptionSession,
		detachSystemAudio: detachDesktopTranscriptionSystemAudio,
		getSessionId: () => currentTranscriptionSessionCorrelationId,
		handleTransportInterrupted: handleDesktopTransportInterrupted,
		refreshPolicy: refreshTranscriptionPolicy,
		requestSystemAudio: requestDesktopTranscriptionSystemAudio,
		start: startDesktopTranscriptionSession,
		stop: stopDesktopTranscriptionSession,
	};
}
