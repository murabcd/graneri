import { spawn as nodeSpawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createAudioDebugRecorder } from "./audio-debug-recorder.mjs";
import { createCombinedAudioCaptureController } from "./combined-audio-capture-session.mjs";
import { resolveDesktopRuntimeExecutablePath } from "./desktop-runtime-paths.mjs";
import { isHelperStderrError } from "./line-event-helper-session.mjs";
import { logError, logInfo } from "./logger.mjs";
import {
	NativeAudioCaptureSupersededError,
	stopNativeAudioHelperSession,
} from "./native-audio-helper-session.mjs";

const captureHealthTimeoutMs = 3_000;

// Every native capture start names the consumer that requested it. The owner
// that started a live capture is the only consumer allowed to stop it; other
// consumers tap the already-running stream. Transcription always takes over
// because it needs the paired combined helper, so a dictation or renderer
// consumer that owned the stream observes a `stopped` event instead.
export const nativeAudioCaptureOwners = Object.freeze({
	dictation: "dictation",
	permissionProbe: "permissionProbe",
	renderer: "renderer",
	transcription: "transcription",
});

export const isLikelySystemAudioPermissionError = (error) => {
	const message = error instanceof Error ? error.message : String(error);
	const normalizedMessage = message.toLowerCase();

	return (
		message.includes("system-audio tap") ||
		normalizedMessage.includes("permission") ||
		normalizedMessage.includes("not authorized") ||
		normalizedMessage.includes("not permitted")
	);
};

const clearCaptureHealthTimeout = (session) => {
	if (session?.healthTimeout) {
		clearTimeout(session.healthTimeout);
		session.healthTimeout = null;
	}
};

const logNativeAudioHelperStderr = ({ label, message }) => {
	if (isHelperStderrError(message)) {
		logError({
			error: message,
			message: `[${label}]`,
		});
		return;
	}

	logInfo({
		details: message,
		event: "native_audio.helper_stderr",
		message: `[${label}]`,
	});
};

export const resolveSystemAudioHelperPath = ({ runtimeDir }) => {
	return resolveDesktopRuntimeExecutablePath({
		envPath: process.env.GRANERI_SYSTEM_AUDIO_HELPER_PATH,
		executableName: "graneri-system-audio-helper",
		runtimeDir,
	});
};

export const resolveMicrophoneHelperPath = ({ runtimeDir }) => {
	return resolveDesktopRuntimeExecutablePath({
		envPath: process.env.GRANERI_MICROPHONE_HELPER_PATH,
		executableName: "graneri-microphone-helper",
		runtimeDir,
	});
};

export const resolveCombinedAudioHelperPath = ({ runtimeDir }) => {
	return resolveDesktopRuntimeExecutablePath({
		envPath: process.env.GRANERI_COMBINED_AUDIO_HELPER_PATH,
		executableName: "graneri-combined-audio-helper",
		runtimeDir,
	});
};

// One standalone (unpaired) macOS capture helper for a single source. Each
// start supersedes earlier ones, and only the latest request may publish the
// helper's ready payload or its failure.
const createStandaloneHelperCapture = ({
	audioFramesName,
	createReadyPayload,
	emitCaptureEvent,
	eventPrefix,
	isCombinedCaptureActive,
	logLabel,
	name,
	onReady,
	onStartFailure,
	releaseCombinedCapture,
	resolveHelperPath,
	spawnImpl,
	title,
}) => {
	let activeSession = null;
	let startRequestId = 0;

	const stop = async () => {
		if (!activeSession) {
			return { ok: true };
		}

		const session = activeSession;
		activeSession = null;
		await stopNativeAudioHelperSession({
			clearSessionTimeouts: clearCaptureHealthTimeout,
			notReadyMessage: `macOS ${name} capture stopped before it became ready.`,
			session,
		});

		emitCaptureEvent({ type: "stopped" });
		return { ok: true };
	};

	const start = async ({ owner, runtimeDir }) => {
		const helperPath = resolveHelperPath({ runtimeDir });
		if (!helperPath) {
			throw new Error(`The macOS ${logLabel} helper is missing.`);
		}

		logInfo({
			message: `[${logLabel}] starting macOS helper`,
			details: { helperPath, owner },
		});

		const requestId = ++startRequestId;
		// Only the transcription owner starts a standalone helper while the
		// paired helper runs, to replace it. A start that finds the paired
		// helper live after releasing it lost the race to a transcription start.
		await releaseCombinedCapture();
		await stop();
		if (requestId !== startRequestId || isCombinedCaptureActive()) {
			throw new NativeAudioCaptureSupersededError(name);
		}

		return await new Promise((resolvePromise, rejectPromise) => {
			const child = spawnImpl(helperPath, [], {
				stdio: ["ignore", "pipe", "pipe"],
			});
			const lineReader = createInterface({
				input: child.stdout,
				crlfDelay: Infinity,
			});
			let didResolve = false;
			let session;

			const settleSuperseded = (details) => {
				logInfo({
					message: `[${logLabel}] settling superseded helper start`,
					details: {
						...details,
						currentRequestId: startRequestId,
						didResolve,
						requestId,
					},
				});
				if (didResolve) {
					return;
				}

				didResolve = true;
				rejectPromise(new NativeAudioCaptureSupersededError(name));
			};

			const rejectStart = (error) => {
				if (requestId !== startRequestId) {
					settleSuperseded({
						message: error instanceof Error ? error.message : String(error),
					});
					return;
				}

				onStartFailure(error);
				logError({
					error: error instanceof Error ? error.message : error,
					message: `[${logLabel}] helper failed to start`,
				});
				if (didResolve) {
					emitCaptureEvent({
						type: "error",
						message: error instanceof Error ? error.message : String(error),
					});
					return;
				}

				didResolve = true;
				rejectPromise(error);
			};

			const resolveStart = (payload) => {
				if (requestId !== startRequestId) {
					settleSuperseded({ event: "ready" });
					return;
				}

				if (didResolve) {
					return;
				}

				logInfo({
					message: `[${logLabel}] helper reported ready`,
					details: payload,
				});
				session.hasStarted = true;
				onReady(payload);
				didResolve = true;
				resolvePromise(payload);
			};

			const cleanupTimeout = setTimeout(() => {
				if (requestId !== startRequestId) {
					settleSuperseded({ event: "startup_timeout" });
					return;
				}

				logError({
					event: `${eventPrefix}.helper_startup_timeout`,
					message: `[${logLabel}] helper startup timed out after 5000ms`,
					startup_timeout_ms: 5_000,
				});
				rejectStart(
					new Error(`Timed out while starting macOS ${name} capture.`),
				);
				child.kill("SIGKILL");
			}, 5_000);

			const resetHealthTimeout = () => {
				if (!session || session.isStopping) {
					return;
				}

				clearCaptureHealthTimeout(session);
				session.healthTimeout = setTimeout(() => {
					if (activeSession !== session || session.isStopping) {
						return;
					}

					const timeoutError = new Error(
						`Timed out while receiving macOS ${audioFramesName} frames.`,
					);
					logError({
						event: `${eventPrefix}.helper_audio_timeout`,
						message: `[${logLabel}] helper stopped producing audio frames`,
					});

					if (didResolve) {
						emitCaptureEvent({
							type: "error",
							message: timeoutError.message,
						});
					} else {
						rejectStart(timeoutError);
					}

					child.kill("SIGKILL");
				}, captureHealthTimeoutMs);
			};

			session = {
				isStopping: false,
				cleanupTimeout,
				healthTimeout: null,
				hasStarted: false,
				lineReader,
				owner,
				process: child,
				rejectStart,
				requestId,
				sampleRate: null,
			};
			activeSession = session;

			const clearSessionTimeouts = () => {
				clearTimeout(cleanupTimeout);
				session.cleanupTimeout = null;
				clearCaptureHealthTimeout(session);
			};

			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (chunk) => {
				const message = String(chunk).trim();
				if (message) {
					logNativeAudioHelperStderr({
						label: `${logLabel}-helper`,
						message,
					});
				}
			});

			lineReader.on("line", (line) => {
				let event;

				try {
					event = JSON.parse(line);
				} catch (error) {
					logError({
						error: error,
						message: `Failed to parse ${name} helper event`,
						details: line,
					});
					return;
				}

				if (event?.type !== "chunk") {
					logInfo({
						message: `[${logLabel}] helper event`,
						details: event?.type ?? "unknown",
					});
				}

				if (event?.type === "ready") {
					clearTimeout(cleanupTimeout);
					session.cleanupTimeout = null;
					session.sampleRate = Number(event.sampleRate) || 48_000;
					resetHealthTimeout();
					resolveStart(createReadyPayload(event, session.sampleRate));
					return;
				}

				if (event?.type === "error") {
					const nextError = new Error(
						typeof event.message === "string"
							? event.message
							: `${title} capture failed.`,
					);
					clearSessionTimeouts();
					rejectStart(nextError);
					return;
				}

				if (event?.type === "chunk") {
					resetHealthTimeout();
				}

				emitCaptureEvent(event);
			});

			child.on("error", (error) => {
				clearSessionTimeouts();
				if (activeSession === session) {
					activeSession = null;
				}
				logError({
					error: error,
					message: `[${logLabel}] helper process error`,
				});
				rejectStart(error);
			});

			child.on("exit", (code, signal) => {
				clearSessionTimeouts();
				if (activeSession === session) {
					activeSession = null;
				}

				logInfo({
					message: `[${logLabel}] helper exited`,
					details: {
						code,
						signal,
						didResolve,
						isStopping: session.isStopping,
					},
				});

				if (!session.isStopping && !didResolve) {
					rejectStart(
						new Error(
							`${title} capture exited before it became ready (code ${code ?? "null"}, signal ${signal ?? "null"}).`,
						),
					);
					return;
				}

				if (!session.isStopping) {
					emitCaptureEvent({ type: "stopped", code, signal });
				}
			});
		});
	};

	return {
		getSession: () => activeSession,
		logLabel,
		name,
		start,
		stop,
	};
};

const createMicrophoneReadyPayload = (event, sampleRate) => ({
	channels: Number(event.channels) || 1,
	route: event?.route && typeof event.route === "object" ? event.route : null,
	sampleRate,
	voiceProcessingDuckingEnabled: event?.voiceProcessingDuckingEnabled === true,
	voiceProcessingDuckingLevel:
		typeof event?.voiceProcessingDuckingLevel === "string"
			? event.voiceProcessingDuckingLevel
			: null,
	voiceProcessingEnabled: event?.voiceProcessingEnabled === true,
	voiceProcessingMode:
		typeof event?.route?.voiceProcessingMode === "string"
			? event.route.voiceProcessingMode
			: null,
	voiceProcessingOutputEnabled: event?.voiceProcessingOutputEnabled === true,
	voiceProcessingRouteAllowed:
		event?.route?.voiceProcessingRouteAllowed === true,
});

export const createNativeAudioCapture = ({
	audioDebugBaseDir,
	runtimeDir,
	emitMicrophoneCaptureEvent,
	emitSystemAudioCaptureEvent,
	getSystemAudioPermissionState,
	logDesktopTurnDebug,
	markSystemAudioPermissionBlocked,
	markSystemAudioPermissionGranted,
	markSystemAudioPermissionPrompt,
	spawnImpl = nodeSpawn,
}) => {
	let combinedAudioCaptureController;
	const audioDebugRecorder = createAudioDebugRecorder({
		baseDir: audioDebugBaseDir,
	});
	// The paired controller is created below; standalone helpers only reach it
	// once a start runs.
	const combinedCaptureAccess = {
		isCombinedCaptureActive: () => combinedAudioCaptureController.isActive(),
		releaseCombinedCapture: () => combinedAudioCaptureController.stop(),
	};
	const standaloneCaptures = {
		microphone: createStandaloneHelperCapture({
			audioFramesName: "microphone audio",
			createReadyPayload: createMicrophoneReadyPayload,
			emitCaptureEvent: emitMicrophoneCaptureEvent,
			eventPrefix: "microphone",
			logLabel: "microphone",
			name: "microphone",
			onReady: ({
				channels,
				route,
				sampleRate,
				voiceProcessingDuckingEnabled,
				voiceProcessingDuckingLevel,
				voiceProcessingEnabled,
				voiceProcessingOutputEnabled,
			}) => {
				logDesktopTurnDebug("microphone.helper_ready", {
					channels,
					route,
					sampleRate,
					voiceProcessingDuckingEnabled,
					voiceProcessingDuckingLevel,
					voiceProcessingEnabled,
					voiceProcessingOutputEnabled,
				});
			},
			onStartFailure: () => {},
			resolveHelperPath: resolveMicrophoneHelperPath,
			...combinedCaptureAccess,
			spawnImpl,
			title: "Microphone",
		}),
		systemAudio: createStandaloneHelperCapture({
			audioFramesName: "system audio",
			createReadyPayload: (event, sampleRate) => ({
				channels: Number(event.channels) || 1,
				sampleRate,
			}),
			emitCaptureEvent: emitSystemAudioCaptureEvent,
			eventPrefix: "system_audio",
			logLabel: "system-audio",
			name: "system audio",
			onReady: markSystemAudioPermissionGranted,
			onStartFailure: (error) => {
				if (isLikelySystemAudioPermissionError(error)) {
					markSystemAudioPermissionBlocked();
				} else if (getSystemAudioPermissionState() !== "granted") {
					markSystemAudioPermissionPrompt();
				}
			},
			resolveHelperPath: resolveSystemAudioHelperPath,
			...combinedCaptureAccess,
			spawnImpl,
			title: "System audio",
		}),
	};

	const stopCombinedAudioCapture = async () =>
		await combinedAudioCaptureController.stop();

	// Omitting `owner` force-stops the source; this is reserved for app
	// shutdown. Every other caller only stops a capture it started.
	const stopSourceCapture = async (source, { owner } = {}) => {
		if (combinedAudioCaptureController.isActive()) {
			if (!owner) {
				return await stopCombinedAudioCapture();
			}

			// Only transcription starts the paired helper, so it alone owns it.
			if (owner !== nativeAudioCaptureOwners.transcription) {
				return { ok: true };
			}

			if (source === "microphone") {
				return await stopCombinedAudioCapture();
			}

			// The combined helper also feeds the owner's microphone lane, so
			// releasing system audio only detaches that stream.
			combinedAudioCaptureController.detachSystemAudio();
			return { ok: true };
		}

		const standaloneCapture = standaloneCaptures[source];
		if (owner && owner !== standaloneCapture.getSession()?.owner) {
			return { ok: true };
		}

		return await standaloneCapture.stop();
	};

	// Returns the ready payload of a live capture that `owner` should share
	// instead of starting its own helper, or null when `owner` must start one.
	// Throws while a paired helper is still starting, because starting a
	// standalone helper then would tear down the transcription's capture.
	const resolveSharedCapture = (source, owner) => {
		if (combinedAudioCaptureController.isActive()) {
			if (
				source === "microphone" &&
				owner === nativeAudioCaptureOwners.transcription
			) {
				return null;
			}

			if (source === "systemAudio") {
				// Re-attaching is the only way to (re)start system audio while the
				// paired helper runs; restarting it would drop the microphone lane.
				combinedAudioCaptureController.attachSystemAudio();
			}

			const sampleRate = combinedAudioCaptureController.getSampleRate(source);
			if (!sampleRate) {
				throw new Error("Combined audio capture is still starting.");
			}

			return { channels: 1, sampleRate };
		}

		const standaloneSession = standaloneCaptures[source].getSession();
		if (
			owner === nativeAudioCaptureOwners.transcription ||
			!standaloneSession?.hasStarted ||
			standaloneSession.isStopping ||
			standaloneSession.owner === owner
		) {
			return null;
		}

		return { channels: 1, sampleRate: standaloneSession.sampleRate };
	};

	combinedAudioCaptureController = createCombinedAudioCaptureController({
		emitMicrophoneCaptureEvent,
		emitSystemAudioCaptureEvent,
		getSystemAudioPermissionState,
		isLikelySystemAudioPermissionError,
		logDesktopTurnDebug,
		logNativeAudioHelperStderr,
		markSystemAudioPermissionBlocked,
		markSystemAudioPermissionGranted,
		markSystemAudioPermissionPrompt,
		audioDebugRecorder,
		resolveHelperPath: () => resolveCombinedAudioHelperPath({ runtimeDir }),
		spawnImpl,
		stopExistingCapture: async () => {
			await Promise.all([
				standaloneCaptures.microphone.stop(),
				standaloneCaptures.systemAudio.stop(),
			]);
		},
	});

	// The paired helper always belongs to transcription.
	const startCombinedAudioCapture = async () =>
		await combinedAudioCaptureController.start();

	const startSourceCapture = async (source, { owner }) => {
		const standaloneCapture = standaloneCaptures[source];
		const { logLabel, name } = standaloneCapture;
		if (process.platform !== "darwin") {
			throw new Error(`Native ${name} capture is only available on macOS.`);
		}

		const sharedCapture = resolveSharedCapture(source, owner);
		if (sharedCapture) {
			logInfo({
				message: `[${logLabel}] sharing live capture`,
				details: { owner },
			});
			return sharedCapture;
		}

		return await standaloneCapture.start({ owner, runtimeDir });
	};

	return {
		getCaptureSampleRate: (source) => {
			const combinedSampleRate =
				combinedAudioCaptureController.getSampleRate(source);
			if (combinedSampleRate) {
				return combinedSampleRate;
			}

			return standaloneCaptures[source].getSession()?.sampleRate ?? null;
		},
		resolveCombinedAudioHelperPath: () =>
			resolveCombinedAudioHelperPath({ runtimeDir }),
		resolveMicrophoneHelperPath: () =>
			resolveMicrophoneHelperPath({ runtimeDir }),
		resolveSystemAudioHelperPath: () =>
			resolveSystemAudioHelperPath({ runtimeDir }),
		startCombinedAudioCapture,
		startMicrophoneCapture: (options) =>
			startSourceCapture("microphone", options),
		startSystemAudioCapture: (options) =>
			startSourceCapture("systemAudio", options),
		stopCombinedAudioCapture,
		stopMicrophoneCapture: (options) =>
			stopSourceCapture("microphone", options),
		stopSystemAudioCapture: (options) =>
			stopSourceCapture("systemAudio", options),
	};
};
