import { createPcm16Resampler } from "@workspace/ai/pcm16-resampler";
import {
	AUDIO_TRANSCRIPTION_SAMPLE_RATE,
	normalizeTranscriptionLanguage,
} from "@workspace/ai/transcription";
import WebSocket from "ws";
import { createDesktopRealtimeAudioBatcher } from "./desktop-realtime-audio-batcher.mjs";
import { createDesktopRealtimeClientSecret } from "./desktop-realtime-client-secret.mjs";
import { parseDesktopRealtimeTransportEvent } from "./desktop-realtime-events.mjs";
import { logError, logInfo } from "./logger.mjs";

const desktopRealtimeConnectTimeoutMs = 10_000;
const desktopRealtimePendingAudioChunkLimit = 50;
const desktopRealtimeSpeechRmsThreshold = 0.001;
const desktopRealtimeSpeechPauseMs = 800;
const desktopRealtimeMaxTurnMs = 30_000;
const desktopRealtimeStopFlushTimeoutMs = 1_500;
const desktopRealtimeStopFlushSettleTimeoutMs = 750;

const getPcm16Rms = (base64Pcm16) => {
	const buffer = Buffer.from(base64Pcm16, "base64");

	if (buffer.byteLength < Int16Array.BYTES_PER_ELEMENT) {
		return 0;
	}

	const samples = new Int16Array(
		buffer.buffer,
		buffer.byteOffset,
		Math.floor(buffer.byteLength / Int16Array.BYTES_PER_ELEMENT),
	);
	let sumOfSquares = 0;

	for (const sample of samples) {
		const normalizedSample = sample / 32768;
		sumOfSquares += normalizedSample * normalizedSample;
	}

	return Math.sqrt(sumOfSquares / samples.length);
};

// A transport session moves `open` -> `flushing` (stop requested, final audio
// committed) -> `closing` (socket teardown), or `open` -> `failed` when the
// start never completed. Only an `open` session accepts capture audio or reports
// an interruption, so a stop can never be mistaken for a dropped connection.
const transportSessionStates = Object.freeze({
	closing: "closing",
	failed: "failed",
	flushing: "flushing",
	open: "open",
});

const canSendTransportAudio = (session) =>
	session.state === transportSessionStates.open ||
	session.state === transportSessionStates.flushing;

const createAudioDiagnostics = () => ({
	firstAcceptedLogged: false,
	lastRms: 0,
	maxRms: 0,
	nonSilentChunks: 0,
	queuedChunks: 0,
	receivedChunks: 0,
	sentChunks: 0,
});

export const createDesktopRealtimeTransport = ({
	fetchImpl = fetch,
	getCaptureSampleRate,
	getConvexToken,
	getHostedSiteUrl,
	handleTransportEvent,
	logDesktopTurnDebug,
	subscribeToCaptureEvents,
	WebSocketImpl = WebSocket,
}) => {
	const sessions = new Map();

	const resolveStopFlush = (session) => {
		const stopFlush = session.stopFlush;

		if (!stopFlush) {
			return;
		}

		clearTimeout(stopFlush.timeoutId);
		clearTimeout(stopFlush.settleTimeoutId);
		session.stopFlush = null;
		stopFlush.resolve();
	};

	const settleStopFlush = (session) => {
		const stopFlush = session.stopFlush;

		if (!stopFlush) {
			return;
		}

		clearTimeout(stopFlush.settleTimeoutId);
		stopFlush.settleTimeoutId = setTimeout(() => {
			resolveStopFlush(session);
		}, desktopRealtimeStopFlushSettleTimeoutMs);
	};

	const clearTurnCommitTimers = (session) => {
		clearTimeout(session.speechPauseTimeoutId);
		clearTimeout(session.maxTurnTimeoutId);
		session.speechPauseTimeoutId = null;
		session.maxTurnTimeoutId = null;
	};

	const commitAudioBuffer = (session) => {
		if (
			session.state === transportSessionStates.open &&
			session.socket.readyState === WebSocketImpl.OPEN &&
			session.audioBatcher.hasBufferedAudio()
		) {
			flushAudioBatch(session, { force: true });
		}

		if (
			session.state !== transportSessionStates.open ||
			session.socket.readyState !== WebSocketImpl.OPEN ||
			!session.hasPendingAudioCommit
		) {
			return false;
		}

		session.socket.send(
			JSON.stringify({
				type: "input_audio_buffer.commit",
			}),
		);
		session.inFlightCommitIntervals.push(
			session.audioBatcher.takePendingCommitInterval(),
		);
		session.hasPendingAudioCommit = false;
		clearTurnCommitTimers(session);

		return true;
	};

	const scheduleTurnCommit = (session, rms) => {
		if (
			session.state !== transportSessionStates.open ||
			session.socket.readyState !== WebSocketImpl.OPEN ||
			(!session.hasPendingAudioCommit &&
				!session.audioBatcher.hasBufferedAudio())
		) {
			return;
		}

		session.maxTurnTimeoutId ??= setTimeout(() => {
			commitAudioBuffer(session);
		}, desktopRealtimeMaxTurnMs);

		if (rms < desktopRealtimeSpeechRmsThreshold) {
			return;
		}

		clearTimeout(session.speechPauseTimeoutId);
		session.speechPauseTimeoutId = setTimeout(() => {
			commitAudioBuffer(session);
		}, desktopRealtimeSpeechPauseMs);
	};

	const notifyStopFlushEvent = (session, transportEvent) => {
		const stopFlush = session?.stopFlush;

		if (!stopFlush || !transportEvent) {
			return;
		}

		if (transportEvent.type === "committed") {
			stopFlush.targetItemId ??= transportEvent.itemId;
			settleStopFlush(session);
			return;
		}

		if (
			(transportEvent.type === "final" ||
				transportEvent.type === "turn_failed") &&
			(!stopFlush.targetItemId ||
				transportEvent.itemId === stopFlush.targetItemId)
		) {
			resolveStopFlush(session);
		}
	};

	const flushOnStop = async (session, getLiveItemId) => {
		if (session.socket.readyState !== WebSocketImpl.OPEN || session.stopFlush) {
			return;
		}

		const targetItemId = getLiveItemId(session.speaker);
		if (
			!session.hasPendingAudioCommit &&
			!session.audioBatcher.hasBufferedAudio()
		) {
			return;
		}

		logInfo({
			message: "[desktop-realtime] flushing transport before stop",
			details: {
				source: session.source,
				speaker: session.speaker,
				targetItemId,
			},
		});

		await new Promise((resolvePromise) => {
			session.stopFlush = {
				resolve: resolvePromise,
				settleTimeoutId: null,
				targetItemId: null,
				timeoutId: setTimeout(() => {
					resolveStopFlush(session);
				}, desktopRealtimeStopFlushTimeoutMs),
			};

			try {
				flushAudioBatch(session, { force: true });
				session.socket.send(
					JSON.stringify({
						type: "input_audio_buffer.commit",
					}),
				);
				session.inFlightCommitIntervals.push(
					session.audioBatcher.takePendingCommitInterval(),
				);
				session.hasPendingAudioCommit = false;
				clearTurnCommitTimers(session);
				settleStopFlush(session);
			} catch (error) {
				logError({
					error: {
						message: error instanceof Error ? error.message : String(error),
						source: session.source,
						speaker: session.speaker,
					},
					message: "[desktop-realtime] failed to flush transport on stop",
				});
				resolveStopFlush(session);
			}
		});
	};

	const stop = async (speaker, { getLiveItemId = () => null } = {}) => {
		const session = sessions.get(speaker);

		if (!session) {
			return { ok: true };
		}

		sessions.delete(speaker);
		// Leave `open` synchronously: capture stop/error events and socket
		// closes that land while the final audio flushes are part of this stop.
		session.state = transportSessionStates.flushing;
		session.unsubscribeCapture?.();
		session.unsubscribeCapture = null;
		clearTurnCommitTimers(session);
		clearTimeout(session.openTimeout);
		await flushOnStop(session, getLiveItemId);
		session.state = transportSessionStates.closing;

		await new Promise((resolvePromise) => {
			const finalize = () => {
				resolvePromise();
			};

			session.socket.once("close", finalize);
			session.socket.close();

			setTimeout(() => {
				if (session.socket.readyState !== WebSocketImpl.CLOSED) {
					session.socket.terminate();
				}
				finalize();
			}, 1_000);
		});

		return { ok: true };
	};

	const flushAudioBatch = (session, { force = false } = {}) => {
		if (
			!canSendTransportAudio(session) ||
			session.socket.readyState !== WebSocketImpl.OPEN
		) {
			return 0;
		}

		const sentChunks = session.audioBatcher.flush({ force });
		if (sentChunks === 0) {
			return 0;
		}

		session.audioDiagnostics.sentChunks += sentChunks;
		session.hasPendingAudioCommit = true;
		return sentChunks;
	};

	const appendAudioToBatch = (session, { audio, capturedAt }) => {
		const sentChunks = session.audioBatcher.append({ audio, capturedAt });
		session.audioDiagnostics.sentChunks += sentChunks;
		if (sentChunks > 0) {
			session.hasPendingAudioCommit = true;
		}
		return sentChunks;
	};

	const start = async ({ lang, source, speaker }) => {
		if (process.platform !== "darwin") {
			throw new Error(
				"Desktop realtime transcription transport is only available on macOS.",
			);
		}
		const language = normalizeTranscriptionLanguage(lang);

		const captureSampleRate = getCaptureSampleRate(source);

		if (!captureSampleRate) {
			throw new Error("Desktop audio capture is not active.");
		}

		await stop(speaker);
		const clientSecret = await createDesktopRealtimeClientSecret({
			fetchImpl,
			getConvexToken,
			getHostedSiteUrl,
			lang,
			source,
			speaker,
		});
		return await new Promise((resolvePromise, rejectPromise) => {
			let didResolve = false;
			const resampleChunk = createPcm16Resampler(
				captureSampleRate,
				AUDIO_TRANSCRIPTION_SAMPLE_RATE,
			);
			const socket = new WebSocketImpl(
				"wss://api.openai.com/v1/realtime?intent=transcription",
				{
					headers: {
						Authorization: `Bearer ${clientSecret}`,
					},
				},
			);
			const session = {
				audioBatcher: createDesktopRealtimeAudioBatcher({
					logStats: (details) => {
						logInfo({
							message: "[desktop-realtime] audio batch stats",
							details: {
								...details,
								source,
								speaker,
							},
						});
					},
					sendAudio: (audio) => {
						socket.send(
							JSON.stringify({
								type: "input_audio_buffer.append",
								audio,
							}),
						);
					},
				}),
				audioDiagnostics: createAudioDiagnostics(),
				hasPendingAudioCommit: false,
				inFlightCommitIntervals: [],
				maxTurnTimeoutId: null,
				speechPauseTimeoutId: null,
				openTimeout: setTimeout(() => {
					if (didResolve) {
						return;
					}

					rejectPromise(
						new Error(
							"Timed out while connecting desktop realtime transcription.",
						),
					);
					socket.terminate();
				}, desktopRealtimeConnectTimeoutMs),
				pendingAudio: [],
				socket,
				source,
				speaker,
				language,
				state: transportSessionStates.open,
				unsubscribeCapture: null,
			};

			logDesktopTurnDebug("transport.session_started", {
				language,
				source,
				speaker,
			});

			logInfo({
				message: "[desktop-realtime] starting transport",
				details: {
					language,
					source,
					speaker,
				},
			});

			const flushPendingAudio = () => {
				if (socket.readyState !== WebSocketImpl.OPEN) {
					return;
				}

				for (const pendingAudio of session.pendingAudio) {
					appendAudioToBatch(session, pendingAudio);
					scheduleTurnCommit(session, pendingAudio.rms);
				}
				session.pendingAudio = [];
			};

			const finalizeStartError = (error) => {
				if (session.state === transportSessionStates.open) {
					session.state = transportSessionStates.failed;
				}
				logError({
					error: {
						didResolve,
						message: error instanceof Error ? error.message : String(error),
						source,
						speaker,
					},
					message: "[desktop-realtime] transport start failed",
				});

				if (didResolve) {
					return;
				}

				didResolve = true;
				rejectPromise(error);
			};

			session.unsubscribeCapture = subscribeToCaptureEvents(
				source,
				(event) => {
					if (session.state !== transportSessionStates.open) {
						return;
					}

					if (event.type === "chunk" && event.pcm16) {
						const audio = resampleChunk(event.pcm16);
						const capturedAt =
							typeof event.capturedAt === "number"
								? event.capturedAt
								: Date.now();

						if (!audio) {
							return;
						}

						const rms = getPcm16Rms(audio);
						session.audioDiagnostics.receivedChunks += 1;
						session.audioDiagnostics.lastRms = rms;
						session.audioDiagnostics.maxRms = Math.max(
							session.audioDiagnostics.maxRms,
							rms,
						);
						if (rms >= 0.0001) {
							session.audioDiagnostics.nonSilentChunks += 1;
						}

						if (socket.readyState !== WebSocketImpl.OPEN) {
							session.pendingAudio.push({ audio, capturedAt, rms });
							session.audioDiagnostics.queuedChunks += 1;
							if (
								session.pendingAudio.length >
								desktopRealtimePendingAudioChunkLimit
							) {
								session.pendingAudio.shift();
							}
							return;
						}

						const sentChunks = appendAudioToBatch(session, {
							audio,
							capturedAt,
						});
						if (
							sentChunks > 0 &&
							!session.audioDiagnostics.firstAcceptedLogged
						) {
							session.audioDiagnostics.firstAcceptedLogged = true;
							logDesktopTurnDebug("transport.audio_accepted", {
								rms,
								source,
								speaker,
							});
						}
						scheduleTurnCommit(session, rms);
						return;
					}

					if (event.type === "error" || event.type === "stopped") {
						void handleTransportEvent({
							speaker,
							type: "interrupted",
							message:
								event.message ?? "Desktop audio capture was interrupted.",
						});
						if (sessions.get(speaker) === session) {
							void stop(speaker);
						}
					}
				},
				{ replayBufferedChunks: true },
			);

			sessions.set(speaker, session);

			socket.on("open", () => {
				logDesktopTurnDebug("transport.session_open", {
					language,
					source,
					speaker,
				});
				logInfo({
					message: "[desktop-realtime] transport open",
					details: {
						language,
						source,
						speaker,
					},
				});
				clearTimeout(session.openTimeout);
				flushPendingAudio();

				if (!didResolve) {
					didResolve = true;
					resolvePromise({
						ok: true,
					});
				}
			});

			socket.on("message", (rawValue) => {
				try {
					const payload = JSON.parse(String(rawValue));

					if (payload?.type === "error" && !didResolve) {
						finalizeStartError(
							new Error(
								payload.error?.message ??
									"Realtime transcription failed during session initialization.",
							),
						);
						return;
					}

					const transportEvent = parseDesktopRealtimeTransportEvent({
						event: payload,
						speaker,
					});

					if (transportEvent) {
						if (transportEvent.type === "committed") {
							const commitInterval =
								session.inFlightCommitIntervals.shift() ?? null;
							if (commitInterval) {
								transportEvent.startedAt = commitInterval.startedAt;
								transportEvent.endedAt = commitInterval.endedAt;
							}
						}
						notifyStopFlushEvent(session, transportEvent);
						void handleTransportEvent(transportEvent);
					}
				} catch (error) {
					logError({
						error: error,
						message: "[desktop-realtime] failed to parse websocket event",
					});
				}
			});

			socket.on("error", (error) => {
				clearTimeout(session.openTimeout);
				logError({
					error: {
						didResolve,
						message: error instanceof Error ? error.message : String(error),
						sessionState: session.state,
						socketState: socket.readyState,
						source,
						speaker,
					},
					message: "[desktop-realtime] socket error",
				});
				finalizeStartError(error);
			});

			socket.on("close", (code, reasonBuffer) => {
				clearTimeout(session.openTimeout);
				session.unsubscribeCapture?.();
				session.unsubscribeCapture = null;
				clearTurnCommitTimers(session);

				const reason = Buffer.isBuffer(reasonBuffer)
					? reasonBuffer.toString("utf8")
					: String(reasonBuffer ?? "");

				const closeDetails = {
					audioDiagnostics: session.audioDiagnostics,
					code,
					didResolve,
					reason,
					sessionState: session.state,
					socketState: socket.readyState,
					source,
					speaker,
				};

				if (session.state !== transportSessionStates.open) {
					logInfo({
						details: closeDetails,
						event: "socket_close",
						message: "[desktop-realtime] socket close",
					});
				} else {
					logError({
						error: closeDetails,
						message: "[desktop-realtime] socket close",
					});
				}

				if (sessions.get(speaker) === session) {
					sessions.delete(speaker);
				}

				if (!didResolve) {
					finalizeStartError(
						new Error(
							reason || "Realtime transcription connection closed before open.",
						),
					);
					return;
				}

				if (session.state === transportSessionStates.open) {
					session.state = transportSessionStates.closing;
					void handleTransportEvent({
						speaker,
						type: "interrupted",
						message: "Realtime transcription connection was interrupted.",
					});
				}
			});
		});
	};

	return {
		start,
		stop,
	};
};
