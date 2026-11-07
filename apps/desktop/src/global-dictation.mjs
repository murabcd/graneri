import { BrowserWindow, screen } from "electron";
import { resolveDesktopRuntimeExecutablePath } from "./desktop-runtime-paths.mjs";
import { createDictationAudioBuffer } from "./dictation-audio-buffer.mjs";
import { pasteTextToFocusedInput } from "./dictation-paste.mjs";
import { createGlobalDictationHotkeyMonitor } from "./global-dictation-hotkey-monitor.mjs";
import {
	shouldShowIdleDictationOverlay,
	shouldTranscribeStoppedDictation,
} from "./global-dictation-policy.mjs";
import { logError, logInfo } from "./logger.mjs";
import { isNativeAudioCaptureSupersededError } from "./native-audio-helper-session.mjs";

const idleOverlayStatus = {
	status: "idle",
};
const overlayBoundsByStatus = {
	default: {
		height: 84,
		width: 720,
	},
	error: {
		height: 84,
		width: 720,
	},
};

export const resolveGlobalDictationHotkeyHelperPath = ({ runtimeDir }) =>
	resolveDesktopRuntimeExecutablePath({
		envPath: process.env.GRANERI_GLOBAL_DICTATION_HOTKEY_HELPER_PATH,
		executableName: "graneri-global-dictation-hotkey-helper",
		runtimeDir,
	});

const createOverlayHtml = () => `<!doctype html>
<html>
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<style>
			* {
				box-sizing: border-box;
			}

			html,
			body {
				width: 100%;
				height: 100%;
				margin: 0;
				overflow: hidden;
				background: transparent;
				color: var(--overlay-foreground);
				font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
			}

			body {
				--overlay-foreground: #fafafa;
				--overlay-hint: hsl(0 0% 98% / 0.92);
				--overlay-kbd-border: hsl(0 0% 100% / 0.14);
				--overlay-kbd-background: oklch(0.274 0.006 286.033);
				--overlay-kbd-foreground: oklch(0.705 0.015 286.067);
				--overlay-dot: hsl(0 0% 98% / 0.9);
				--overlay-target-border: hsl(0 0% 100% / 0.14);
				--overlay-target-background: oklch(0.141 0.005 285.823 / 0.96);
				--overlay-mic: hsl(0 0% 98% / 0.82);
				--overlay-spinner-track: hsl(0 0% 98% / 0.24);
				--overlay-spinner-active: hsl(0 0% 98% / 0.9);
				--overlay-error-border: hsl(0 0% 100% / 0.12);
				--overlay-error-shadow: hsl(0 0% 0% / 0.24);
				--overlay-error-highlight: hsl(0 0% 100% / 0.03);
				--overlay-icon-button: hsl(0 0% 98% / 0.8);
				--overlay-icon-button-hover: hsl(0 0% 98% / 0.96);
				--overlay-icon-button-hover-background: hsl(0 0% 100% / 0.09);
				display: flex;
				align-items: flex-end;
				justify-content: center;
				position: relative;
				padding-bottom: 18px;
			}

			@media (prefers-color-scheme: light) {
				body {
					--overlay-foreground: oklch(0.21 0.006 285.885);
					--overlay-hint: oklch(0.21 0.006 285.885 / 0.92);
					--overlay-kbd-border: hsl(240 5.9% 10% / 0.14);
					--overlay-kbd-background: oklch(0.92 0.004 286.32);
					--overlay-kbd-foreground: oklch(0.552 0.016 285.938);
					--overlay-dot: oklch(0.21 0.006 285.885 / 0.9);
					--overlay-target-border: hsl(240 5.9% 10% / 0.14);
					--overlay-target-background: oklch(1 0 0 / 0.96);
					--overlay-mic: oklch(0.21 0.006 285.885 / 0.82);
					--overlay-spinner-track: hsl(240 5.9% 10% / 0.2);
					--overlay-spinner-active: oklch(0.21 0.006 285.885 / 0.9);
					--overlay-error-border: hsl(240 5.9% 10% / 0.12);
					--overlay-error-shadow: hsl(240 10% 3.9% / 0.16);
					--overlay-error-highlight: hsl(0 0% 100% / 0.5);
					--overlay-icon-button: oklch(0.21 0.006 285.885 / 0.8);
					--overlay-icon-button-hover: oklch(0.21 0.006 285.885 / 0.96);
					--overlay-icon-button-hover-background: hsl(240 5.9% 10% / 0.08);
				}
			}

			.dictation-target {
				display: flex;
				align-items: flex-end;
				justify-content: center;
				width: 120px;
				height: 30px;
			}

			.hint {
				position: absolute;
				left: 50%;
				bottom: 48px;
				display: inline-flex;
				align-items: center;
				justify-content: center;
				gap: 5px;
				min-width: 0;
				max-width: calc(100vw - 32px);
				height: auto;
				padding: 5px 10px;
				border: 1px solid var(--overlay-target-border);
				border-radius: 10px;
				background: var(--overlay-target-background);
				box-shadow: 0 4px 16px hsl(0 0% 0% / 0.24);
				opacity: 0;
				transform: translateX(-50%) translateY(5px) scale(0.98);
				transition:
					opacity 120ms ease,
					transform 120ms ease;
				color: var(--overlay-hint);
				font-size: 12px;
				font-weight: 500;
				line-height: 16px;
				letter-spacing: 0;
				white-space: nowrap;
				pointer-events: none;
			}

			body[data-target-hovered="true"] .hint {
				opacity: 1;
				transform: translateX(-50%) translateY(0) scale(1);
			}

			.kbd {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				gap: 4px;
				height: 18px;
				min-width: 28px;
				padding: 0 6px;
				border-radius: 5px;
				border: 1px solid var(--overlay-kbd-border);
				background: var(--overlay-kbd-background);
				color: var(--overlay-kbd-foreground);
				font-size: 11px;
				font-weight: 500;
				line-height: 16px;
			}

			.dots-pill,
			.loading-pill {
				position: relative;
				display: flex;
				align-items: center;
				justify-content: center;
				width: 40px;
				height: 8px;
				border: 1px solid var(--overlay-target-border);
				border-radius: 999px;
				background: var(--overlay-target-background);
				box-shadow: none;
				-webkit-backdrop-filter: blur(18px);
				backdrop-filter: blur(18px);
				transition:
					width 100ms cubic-bezier(0.77, 0, 0.175, 1),
					height 100ms cubic-bezier(0.77, 0, 0.175, 1),
					border-radius 100ms cubic-bezier(0.77, 0, 0.175, 1),
					border-color 100ms cubic-bezier(0.77, 0, 0.175, 1);
			}

			.dots-pill::before {
				position: absolute;
				width: 34px;
				height: 6px;
				border: 0;
				border-radius: 4px;
				background: transparent;
				content: "";
			}

			body[data-target-hovered="true"] .dots-pill,
			body[data-status="loading"] .loading-pill {
				width: 40px;
				height: 24px;
				border-color: var(--overlay-target-border);
				border-radius: 999px;
			}

			body[data-target-hovered="true"] .dots-pill::before,
			body[data-status="recording"] .dots-pill::before,
			body[data-status="loading"] .dots-pill::before,
			body[data-status="error"] .dots-pill::before {
				display: none;
			}

			.dots {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				gap: 5px;
				opacity: 0;
				transition: opacity 100ms cubic-bezier(0.77, 0, 0.175, 1);
			}

			.dot {
				width: 4px;
				height: 4px;
				flex: 0 0 auto;
				border-radius: 999px;
				background: var(--overlay-dot);
			}

			body[data-status="recording"] .dots {
				opacity: 1;
			}

			.mic-icon {
				position: absolute;
				width: 14px;
				height: 14px;
				color: var(--overlay-mic);
				opacity: 0;
				transform: scale(0.75);
				transition:
					opacity 100ms cubic-bezier(0.77, 0, 0.175, 1),
					transform 100ms cubic-bezier(0.77, 0, 0.175, 1);
			}

			body[data-target-hovered="true"] .mic-icon {
				opacity: 1;
				transform: scale(1);
			}

			body[data-status="recording"] .mic-icon,
			body[data-status="loading"] .mic-icon,
			body[data-status="error"] .mic-icon {
				display: none;
			}

			body[data-status="recording"] .dot {
				animation: voice-dot 820ms ease-in-out infinite;
			}

			body[data-status="recording"] .dot:nth-child(2) {
				animation-delay: 90ms;
			}

			body[data-status="recording"] .dot:nth-child(3) {
				animation-delay: 180ms;
			}

			body[data-status="recording"] .dot:nth-child(4) {
				animation-delay: 270ms;
			}

			.spinner {
				width: 12px;
				height: 12px;
				border: 2px solid var(--overlay-spinner-track);
				border-top-color: var(--overlay-spinner-active);
				border-radius: 999px;
				animation: spin 720ms linear infinite;
			}

			.error-pill {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				gap: 8px;
				max-width: 304px;
				height: auto;
				padding: 5px 10px;
				border-radius: 16px;
				border: 1px solid var(--overlay-error-border);
				background: var(--overlay-target-background);
				box-shadow:
					0 18px 40px var(--overlay-error-shadow),
					inset 0 1px 0 var(--overlay-error-highlight);
				-webkit-backdrop-filter: blur(18px);
				backdrop-filter: blur(18px);
			}

			.error-label {
				min-width: 0;
				color: hsl(0 84.2% 70.2%);
				font-size: 12px;
				font-weight: 500;
				line-height: 16px;
				letter-spacing: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}

			.error-actions {
				display: inline-flex;
				align-items: center;
				flex: 0 0 auto;
				gap: 8px;
			}

			.icon-button {
				display: inline-grid;
				place-items: center;
				width: 20px;
				height: 20px;
				padding: 0;
				border: 0;
				border-radius: 999px;
				background: transparent;
				color: var(--overlay-icon-button);
				cursor: default;
			}

			.icon-button:hover {
				background: var(--overlay-icon-button-hover-background);
				color: var(--overlay-icon-button-hover);
			}

			.icon-button svg {
				width: 14px;
				height: 14px;
			}

			.loading-pill,
			.error-pill {
				display: none;
			}

			body[data-status="loading"] .dots-pill,
			body[data-status="error"] .dots-pill {
				display: none;
			}

			body[data-status="loading"] .loading-pill {
				display: flex;
			}

			body[data-status="loading"] .hint,
			body[data-status="error"] .hint,
			body[data-status="error"] .loading-pill {
				display: none;
			}

			body[data-status="error"] .dictation-target {
				display: none;
			}

			body[data-status="error"] .error-pill {
				display: inline-flex;
			}

			@keyframes voice-dot {
				0%,
				100% {
					opacity: 0.42;
					transform: translateY(0) scale(0.86);
				}
				50% {
					opacity: 1;
					transform: translateY(-1px) scale(1.08);
				}
			}

			@keyframes spin {
				to {
					transform: rotate(360deg);
				}
			}
		</style>
	</head>
	<body data-status="idle">
		<div class="hint">
			<span>Hold</span>
			<span class="kbd"><span>⌃</span><span>⌥</span><span>M</span></span>
			<span>to dictate</span>
		</div>
		<div class="dictation-target">
			<div class="dots-pill" aria-hidden="true">
				<svg class="mic-icon" viewBox="0 0 24 24" fill="none">
					<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
					<path d="M19 10v2a7 7 0 0 1-14 0v-2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
					<path d="M12 19v3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
				</svg>
				<div class="dots">
					<span class="dot"></span>
					<span class="dot"></span>
					<span class="dot"></span>
					<span class="dot"></span>
				</div>
			</div>
			<div class="loading-pill" aria-hidden="true">
				<div class="spinner"></div>
			</div>
		</div>
		<div class="error-pill" role="alert">
			<span class="error-label">Unable to transcribe audio</span>
			<div class="error-actions">
				<button class="icon-button" type="button" data-action="retry" aria-label="Retry dictation">
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path d="M21 12a9 9 0 1 1-2.64-6.36" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
						<path d="M21 4v6h-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
					</svg>
				</button>
				<button class="icon-button" type="button" data-action="close" aria-label="Close dictation error">
					<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<path d="M18 6 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
						<path d="m6 6 12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
					</svg>
				</button>
			</div>
		</div>
		<script>
			document.addEventListener("click", (event) => {
				const button = event.target.closest("[data-action]");
				if (!button) return;
				window.location.href = "graneri-dictation://" + button.dataset.action;
			});

			const dictationTarget = document.querySelector(".dots-pill");
			dictationTarget?.addEventListener("mouseenter", () => {
				document.body.dataset.targetHovered = "true";
			});
			dictationTarget?.addEventListener("mouseleave", () => {
				document.body.dataset.targetHovered = "false";
			});
		</script>
	</body>
</html>`;

const getOverlayBounds = (status) =>
	status === "error"
		? overlayBoundsByStatus.error
		: overlayBoundsByStatus.default;

const getOverlayWindowPosition = (bounds) => {
	const cursorPoint = screen.getCursorScreenPoint();
	const display = screen.getDisplayNearestPoint(cursorPoint);
	const workArea = display.workArea;

	return {
		x: Math.round(workArea.x + (workArea.width - bounds.width) / 2),
		y: Math.max(workArea.y, workArea.y + workArea.height - bounds.height - 16),
	};
};

const shouldOverlayAcceptMouseEvents = (status) => status === "error";

const createDictationOverlay = ({ onClose, onRetry } = {}) => {
	let overlayWindow = null;
	let isLoaded = false;
	let pendingStatus = null;
	let hideTimeoutId = null;

	const ensureWindow = async () => {
		if (overlayWindow && !overlayWindow.isDestroyed()) {
			return overlayWindow;
		}

		overlayWindow = new BrowserWindow({
			...overlayBoundsByStatus.default,
			...getOverlayWindowPosition(overlayBoundsByStatus.default),
			show: false,
			frame: false,
			hasShadow: false,
			transparent: true,
			backgroundColor: "#00000000",
			resizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			alwaysOnTop: true,
			focusable: false,
			acceptFirstMouse: false,
			title: "Graneri dictation",
			type: process.platform === "darwin" ? "panel" : undefined,
			webPreferences: {
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		});
		if (process.platform === "darwin") {
			overlayWindow.excludedFromShownWindowsMenu = true;
		}
		overlayWindow.setAlwaysOnTop(true, "floating");
		overlayWindow.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
		});
		overlayWindow.setIgnoreMouseEvents(true, { forward: true });
		overlayWindow.on("closed", () => {
			overlayWindow = null;
			isLoaded = false;
		});
		overlayWindow.webContents.on("will-navigate", (event, url) => {
			if (!url.startsWith("graneri-dictation://")) {
				return;
			}

			event.preventDefault();
			const action = new URL(url).hostname;
			if (action === "retry") {
				onRetry?.();
				return;
			}

			if (action === "close") {
				onClose?.();
			}
		});
		overlayWindow.webContents.setWindowOpenHandler(({ url }) => {
			if (url.startsWith("graneri-dictation://")) {
				return { action: "deny" };
			}

			return { action: "deny" };
		});
		overlayWindow.webContents.on("did-finish-load", () => {
			isLoaded = true;
			if (pendingStatus) {
				void updateStatus(pendingStatus);
			}
		});

		await overlayWindow.loadURL(
			`data:text/html;charset=utf-8,${encodeURIComponent(createOverlayHtml())}`,
		);
		return overlayWindow;
	};

	const updateMouseEvents = (window, status) => {
		if (shouldOverlayAcceptMouseEvents(status)) {
			window.setIgnoreMouseEvents(false);
			return;
		}

		window.setIgnoreMouseEvents(true, { forward: true });
	};

	const updateStatus = async ({ status }) => {
		const window = await ensureWindow();
		pendingStatus = { status };
		updateMouseEvents(window, status);

		if (!isLoaded) {
			return;
		}

		await window.webContents.executeJavaScript(
			`
				document.body.dataset.status = ${JSON.stringify(status)};
			`,
			true,
		);
	};

	const show = async (status) => {
		if (hideTimeoutId) {
			clearTimeout(hideTimeoutId);
			hideTimeoutId = null;
		}

		const window = await ensureWindow();
		const bounds = getOverlayBounds(status.status);
		window.setBounds({
			...bounds,
			...getOverlayWindowPosition(bounds),
		});
		await updateStatus(status);
		window.showInactive();
	};

	const hide = ({ delayMs = 0 } = {}) => {
		if (hideTimeoutId) {
			clearTimeout(hideTimeoutId);
		}

		hideTimeoutId = setTimeout(() => {
			hideTimeoutId = null;
			if (overlayWindow && !overlayWindow.isDestroyed()) {
				overlayWindow.hide();
			}
		}, delayMs);
	};

	const destroy = () => {
		if (hideTimeoutId) {
			clearTimeout(hideTimeoutId);
			hideTimeoutId = null;
		}

		if (overlayWindow && !overlayWindow.isDestroyed()) {
			overlayWindow.destroy();
		}
		overlayWindow = null;
		isLoaded = false;
	};

	return {
		destroy,
		hide,
		show,
	};
};

export const createGlobalDictation = ({
	getDictationHotkeyMode,
	isKeepBarVisibleEnabled = () => true,
	registerCancelShortcut = () => null,
	runtimeDir,
	startMicrophoneCapture,
	stopMicrophoneCapture,
	subscribeToCaptureEvents,
	transcribeDictationAudio,
}) => {
	let hotkeyMonitor = null;
	// The single dictation lifecycle:
	// idle -> recording -> transcribing -> idle | failed, and failed -> idle
	// (close) or back into transcribing/recording (retry). A new recording can
	// only begin from idle or failed, so an earlier transcription never pastes
	// or repaints the overlay while a later recording is live, and Retry always
	// replays the action that produced the visible error.
	let dictationState = { phase: "idle" };
	let overlay = null;
	const showIdleOverlay = () => {
		if (
			shouldShowIdleDictationOverlay({
				hotkeyMode: getDictationHotkeyMode(),
				keepBarVisible: isKeepBarVisibleEnabled(),
			})
		) {
			void overlay?.show(idleOverlayStatus);
			return;
		}

		overlay?.hide();
	};
	const enterIdleState = () => {
		dictationState = { phase: "idle" };
		showIdleOverlay();
	};
	const enterFailedState = (retry) => {
		dictationState = { phase: "failed", retry };
		void overlay?.show({
			status: "error",
		});
	};
	overlay = createDictationOverlay({
		onClose: () => {
			if (dictationState.phase === "failed") {
				enterIdleState();
			}
		},
		onRetry: () => {
			if (dictationState.phase !== "failed") {
				return;
			}

			void dictationState.retry();
		},
	});

	const transcribeAndPasteWav = async ({ attemptDetails, wav }) => {
		dictationState = { phase: "transcribing" };
		try {
			await overlay.show({
				status: "loading",
			});
			const startedAt = Date.now();
			const result = await transcribeDictationAudio({
				audio: wav,
			});
			logInfo({
				details: {
					durationInSeconds: result.durationInSeconds,
					languages: result.languages,
					textLength: result.text.length,
					transcriptionDurationMs: Date.now() - startedAt,
					wavBytes: wav.byteLength,
				},
				event: "dictation.transcription_completed",
				message: "[dictation] transcription completed",
			});

			if (result.text) {
				await pasteTextToFocusedInput(result.text);
			}

			enterIdleState();
		} catch (error) {
			logError({
				error: error,
				details: attemptDetails,
				message: "[dictation] failed to transcribe or paste",
			});
			enterFailedState(() => transcribeAndPasteWav({ attemptDetails, wav }));
		}
	};

	const isRecordingSession = (session) =>
		dictationState.phase === "recording" && dictationState.session === session;

	const releaseRecordingSession = (session) => {
		session.disposeCaptureEvents?.();
		session.disposeCancelShortcut?.();
	};

	const stopCurrentRecording = async ({ reason = "complete" } = {}) => {
		if (dictationState.phase !== "recording") {
			return;
		}

		const { session } = dictationState;
		releaseRecordingSession(session);
		const shouldTranscribe =
			shouldTranscribeStoppedDictation(reason) && session.audio.hasSpeech();
		// Leave `recording` before awaiting so a hotkey press during the stop
		// cannot start a recording that this transcription would then overwrite.
		dictationState = shouldTranscribe
			? { phase: "transcribing" }
			: { phase: "idle" };
		await stopMicrophoneCapture().catch((error) => {
			logError({
				error: error,
				message: "[dictation] failed to stop microphone capture",
			});
		});

		if (!shouldTranscribe) {
			if (dictationState.phase === "idle") {
				showIdleOverlay();
			}
			return;
		}

		const pcmBytes = session.audio.getByteLength();
		const sampleRate = session.audio.getSampleRate();
		const wav = session.audio.createWav();
		const audioDurationMs = Math.round((pcmBytes / 2 / sampleRate) * 1000);
		const attemptDetails = {
			audioDurationMs,
			pcmBytes,
			sampleRate,
			wavBytes: wav.byteLength,
		};
		logInfo({
			details: attemptDetails,
			event: "dictation.recording_completed",
			message: "[dictation] recording completed",
		});

		await transcribeAndPasteWav({ attemptDetails, wav });
	};

	const startRecording = async () => {
		if (
			dictationState.phase === "recording" ||
			dictationState.phase === "transcribing"
		) {
			logInfo({
				details: { phase: dictationState.phase },
				event: "dictation.start_ignored",
				message: "[dictation] ignoring start while dictation is busy",
			});
			return;
		}

		const session = {
			audio: createDictationAudioBuffer(),
			disposeCancelShortcut: null,
			disposeCaptureEvents: null,
			isCaptureReady: false,
		};
		dictationState = { phase: "recording", session };
		session.disposeCancelShortcut = registerCancelShortcut(() => {
			if (!isRecordingSession(session)) {
				return;
			}

			void stopCurrentRecording({ reason: "cancel" });
		});
		void overlay.show({
			status: "recording",
		});

		session.disposeCaptureEvents = subscribeToCaptureEvents(
			"microphone",
			(event) => {
				if (!isRecordingSession(session)) {
					return;
				}

				if (event.type === "chunk" && typeof event.pcm16 === "string") {
					session.audio.appendBase64Pcm16(event.pcm16);
					return;
				}

				// The microphone can end underneath dictation when a shared stream
				// restarts or a meeting transcription takes the capture over; keep
				// what was dictated so far instead of recording silence.
				// Before the capture is ready, a failure rejects the start instead.
				if (
					session.isCaptureReady &&
					(event.type === "error" || event.type === "stopped")
				) {
					if (event.type === "error") {
						logError({
							error: event.message,
							message: "[dictation] microphone capture error",
						});
					}
					void stopCurrentRecording();
				}
			},
		);

		try {
			const capture = await startMicrophoneCapture();
			if (!isRecordingSession(session)) {
				// Stopped or cancelled while the microphone was starting; release
				// the capture that resolved after that stop already ran.
				await stopMicrophoneCapture().catch(() => {});
				return;
			}

			session.audio.setSampleRate(capture?.sampleRate);
			session.isCaptureReady = true;
		} catch (error) {
			if (!isRecordingSession(session)) {
				return;
			}

			releaseRecordingSession(session);
			if (isNativeAudioCaptureSupersededError(error)) {
				enterIdleState();
				return;
			}

			logError({
				error: error,
				message: "[dictation] failed to start microphone capture",
			});
			enterFailedState(startRecording);
		}
	};

	const handleHotkeyEvent = (event) => {
		if (event?.type === "toggle") {
			if (dictationState.phase === "recording") {
				void stopCurrentRecording({ reason: "complete" });
			} else {
				void startRecording();
			}
			return;
		}
		if (event?.type === "start") {
			void startRecording();
			return;
		}

		if (event?.type === "stop") {
			void stopCurrentRecording({ reason: "complete" });
			return;
		}

		if (event?.type === "error") {
			logError({
				error: event.message,
				message: "[dictation] hotkey helper error",
			});
			if (
				dictationState.phase === "idle" ||
				dictationState.phase === "failed"
			) {
				enterFailedState(startRecording);
			}
		}
	};

	const start = () => {
		if (process.platform !== "darwin") {
			return;
		}
		if (getDictationHotkeyMode() === "off") {
			return;
		}

		if (hotkeyMonitor) {
			return;
		}

		const helperPath = resolveGlobalDictationHotkeyHelperPath({ runtimeDir });
		if (!helperPath) {
			logError({
				event: "dictation.global_hotkey_helper_missing",
				message: "[dictation] global hotkey helper is missing",
			});
			return;
		}

		hotkeyMonitor = createGlobalDictationHotkeyMonitor({
			helperPath,
			mode: getDictationHotkeyMode(),
			onEvent: handleHotkeyEvent,
			onExit: ({ code, signal }) => {
				logInfo({
					message: "[dictation] hotkey helper exited",
					details: { code, signal },
				});
				hotkeyMonitor = null;
				void stopCurrentRecording({ reason: "cancel" });
			},
			onLog: (message) => {
				logError({
					error: message,
					message: "[dictation-hotkey-helper]",
				});
			},
		});
		showIdleOverlay();
	};

	const stop = async () => {
		const monitor = hotkeyMonitor;
		hotkeyMonitor = null;

		monitor?.close();

		await stopCurrentRecording({ reason: "cancel" });
		overlay.destroy();
	};
	const refreshHotkeyMode = async () => {
		const monitor = hotkeyMonitor;
		hotkeyMonitor = null;
		monitor?.close();
		await stopCurrentRecording({ reason: "cancel" });
		if (getDictationHotkeyMode() === "off") {
			overlay.hide();
			return;
		}
		start();
	};

	return {
		refreshHotkeyMode,
		refreshVisibility: showIdleOverlay,
		start,
		stop,
	};
};
