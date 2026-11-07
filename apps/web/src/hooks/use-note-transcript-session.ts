import * as React from "react";
import {
	createScopedTranscriptState,
	getGeneratedTranscriptSessionId,
	getQueuedTranscriptAutoStartKey,
	getScopedTranscriptionSnapshot,
	type ScopedTranscriptState,
	syncActiveTranscriptSessionId,
	type UseNoteTranscriptSessionArgs,
} from "@/hooks/note-transcript-session-state";
import { useNoteTranscriptScope } from "@/hooks/use-note-transcript-scope";
import { useTranscriptSessionStopController } from "@/hooks/use-transcript-session-stop-controller";
import { useTranscriptionAutoStop } from "@/hooks/use-transcription-auto-stop";
import { logError } from "@/lib/logger";
import {
	createVisibleTranscriptView,
	mergeTranscriptUtterances,
	resolveTranscriptSessionLanguage,
	resolveTranscriptSessionReady,
} from "@/lib/note-transcript-session-view";
import {
	createLiveTranscriptEntries,
	createSystemAudioCaptureStatus,
	createTranscriptRecoveryStatus,
	type TranscriptUtterance,
} from "@/lib/transcript";
import { createTranscriptText } from "@/lib/transcript-session";
import { transcriptionSessionManager } from "@/lib/transcription-session-manager";
import { getTranscriptionCaptureActivityForScope } from "@/lib/transcription-session-types";
import type { Id } from "../../../../convex/_generated/dataModel";

export const useNoteTranscriptSession = ({
	autoStartTranscription,
	autoStartTranscriptionRequestId,
	calendarEventEndAt,
	noteId,
	onAutoStartTranscriptionHandled,
	onEnhanceTranscript,
	shouldLoadStoredTranscriptHistory = false,
	transcriptionLanguage,
}: UseNoteTranscriptSessionArgs) => {
	const [isGeneratingNotes, setIsGeneratingNotes] = React.useState(false);
	const [generatedTranscriptSession, setGeneratedTranscriptSession] =
		React.useState<{
			draftKey: string;
			sessionId: Id<"transcriptSessions">;
		} | null>(null);
	const [pendingAutoStartKey, setPendingAutoStartKey] = React.useState<
		string | null
	>(null);
	const lastQueuedAutoStartKeyRef = React.useRef<string | null>(null);
	const hasHandledAutoStartRef = React.useRef(false);
	const {
		captureActivity,
		captureScopeKey,
		captureScopeNoteId,
		captureTranscriptDraftKey,
		captureTranscriptSessionRepository,
		currentNoteScopeKey,
		effectiveCurrentNoteTranscriptSessionRepository,
		isCurrentNoteSpeechListening,
		isScopedTranscriptionSession,
		isSpeechListening,
		isViewingCaptureScope,
		resolvedCaptureScopeKey,
		setCaptureScopeKey,
		transcriptionSession,
	} = useNoteTranscriptScope({
		// Transcript scope follows the active note route/context.
		noteId,
		// Stored history loading is an input to transcript scope hydration.
		shouldLoadStoredTranscriptHistory,
	});
	const completeCaptureTranscriptSession =
		captureTranscriptSessionRepository.completeSession;
	const [scopedTranscriptState, setScopedTranscriptState] =
		React.useState<ScopedTranscriptState>(() =>
			createScopedTranscriptState({
				completeSession: completeCaptureTranscriptSession,
				isSpeechListening,
				scopeKey: captureTranscriptDraftKey,
			}),
		);
	if (scopedTranscriptState.scopeKey !== captureTranscriptDraftKey) {
		setScopedTranscriptState(
			createScopedTranscriptState({
				completeSession: completeCaptureTranscriptSession,
				isSpeechListening,
				retiredScope: {
					captureSession: scopedTranscriptState.captureSession,
					completeSession: scopedTranscriptState.completeSession,
				},
				scopeKey: captureTranscriptDraftKey,
			}),
		);
	}
	const {
		activeTranscriptSessionId,
		captureSession,
		isTranscriptDraftReady,
		pendingGenerateTranscript,
		transcriptUtterances,
	} = scopedTranscriptState;
	const retiredTranscriptScope = scopedTranscriptState.retiredScope;
	const updateScopedTranscriptState = React.useCallback(
		(update: (state: ScopedTranscriptState) => ScopedTranscriptState) => {
			setScopedTranscriptState((currentState) =>
				currentState.scopeKey === captureTranscriptDraftKey
					? update(currentState)
					: currentState,
			);
		},
		[captureTranscriptDraftKey],
	);
	const generatedTranscriptSessionId = getGeneratedTranscriptSessionId(
		generatedTranscriptSession,
		captureTranscriptDraftKey,
	);
	const scopedTranscriptionSnapshot = getScopedTranscriptionSnapshot({
		isScoped: isScopedTranscriptionSession,
		transcriptionSession,
	});
	const {
		liveTranscript,
		recoveryStatus,
		snapshotUtterances: scopedSnapshotUtterances,
		systemAudioStatus,
	} = scopedTranscriptionSnapshot;
	const transcriptSessionStopController = useTranscriptSessionStopController({
		isSpeechListening,
		repository: captureTranscriptSessionRepository,
		stopCapture: transcriptionSessionManager.controller.stop,
	});

	const orderedTranscriptUtterances = React.useMemo(
		() =>
			mergeTranscriptUtterances(transcriptUtterances, scopedSnapshotUtterances),
		[scopedSnapshotUtterances, transcriptUtterances],
	);

	const liveTranscriptEntries = React.useMemo(
		() => createLiveTranscriptEntries(liveTranscript),
		[liveTranscript],
	);
	const transcriptActivityKey = React.useMemo(() => {
		const latestUtterance = orderedTranscriptUtterances.at(-1);
		const committedActivity = latestUtterance
			? `${latestUtterance.id}:${latestUtterance.endedAt}`
			: "";
		const liveActivity = liveTranscriptEntries
			.map((entry) => `${entry.speaker}:${entry.startedAt}:${entry.text}`)
			.join("|");
		return `${committedActivity}|${liveActivity}`;
	}, [liveTranscriptEntries, orderedTranscriptUtterances]);

	useTranscriptionAutoStop({
		activeSessionId: captureSession.activeTranscriptSessionId,
		calendarEventEndAt,
		captureKey: captureTranscriptDraftKey,
		captureStartedAt: captureSession.listeningStartedAt,
		hasPendingStart: captureSession.hasPendingStart,
		isSpeechListening,
		stopCaptureAfterRequest:
			transcriptSessionStopController.stopCaptureAfterRequest,
		transcriptActivityKey,
		utterances: orderedTranscriptUtterances,
	});

	const hasPendingGenerateTranscript = Boolean(
		pendingGenerateTranscript.trim(),
	);
	const captureLatestTranscriptSession =
		captureTranscriptSessionRepository.latestTranscriptSession;
	const captureLatestTranscriptSessionSummary =
		captureTranscriptSessionRepository.latestTranscriptSessionSummary;
	const currentNoteLatestTranscriptSession =
		effectiveCurrentNoteTranscriptSessionRepository.latestTranscriptSession;
	const currentNoteLatestTranscriptSessionSummary =
		effectiveCurrentNoteTranscriptSessionRepository.latestTranscriptSessionSummary;
	const latestTranscriptSessionSummary = isViewingCaptureScope
		? captureLatestTranscriptSessionSummary
		: currentNoteLatestTranscriptSessionSummary;
	const {
		visibleExportTranscript,
		visibleFullTranscript,
		visibleLiveTranscript,
		visibleLiveTranscriptEntries,
		visibleOrderedTranscriptUtterances,
		visibleTranscriptStartedAt,
	} = React.useMemo(
		() =>
			createVisibleTranscriptView({
				currentNoteLatestTranscriptSession,
				isViewingCaptureScope,
				listeningStartedAt: captureSession.listeningStartedAt,
				liveTranscript,
				orderedTranscriptUtterances,
			}),
		[
			currentNoteLatestTranscriptSession,
			captureSession.listeningStartedAt,
			isViewingCaptureScope,
			liveTranscript,
			orderedTranscriptUtterances,
		],
	);
	const isStoredTranscriptLoading = isViewingCaptureScope
		? captureTranscriptSessionRepository.isLatestTranscriptSessionLoading
		: effectiveCurrentNoteTranscriptSessionRepository.isLatestTranscriptSessionLoading;
	const visibleTranscriptSessionRepository = isViewingCaptureScope
		? captureTranscriptSessionRepository
		: effectiveCurrentNoteTranscriptSessionRepository;
	const hasGeneratedLatestTranscript = Boolean(
		latestTranscriptSessionSummary?.generatedNoteAt ||
			(latestTranscriptSessionSummary &&
				latestTranscriptSessionSummary.sessionId ===
					generatedTranscriptSessionId),
	);
	const captureStoredTranscript = captureLatestTranscriptSession
		? createTranscriptText(captureLatestTranscriptSession.utterances)
		: "";
	const hasLocalCaptureTranscript = Boolean(
		pendingGenerateTranscript.trim() ||
			orderedTranscriptUtterances.length > 0 ||
			captureStoredTranscript,
	);
	const isTranscriptSessionReady = resolveTranscriptSessionReady({
		hasLocalCaptureTranscript,
		isDraftReady: isTranscriptDraftReady,
		isSummaryLoading:
			captureTranscriptSessionRepository.isLatestTranscriptSessionSummaryLoading,
		isViewingCaptureScope,
	});
	const visibleHasPendingGenerateTranscript = isViewingCaptureScope
		? hasPendingGenerateTranscript || hasLocalCaptureTranscript
		: Boolean(currentNoteLatestTranscriptSessionSummary?.hasTranscript);
	const queuedAutoStartKey = getQueuedTranscriptAutoStartKey({
		autoStartTranscription,
		autoStartTranscriptionRequestId,
		noteId,
		transcriptionLanguage,
	});
	const currentPendingAutoStartKey =
		pendingAutoStartKey === queuedAutoStartKey ? pendingAutoStartKey : null;

	const isCaptureScopeOwned = captureActivity !== "inactive";
	React.useEffect(() => {
		if (isCaptureScopeOwned) {
			return;
		}

		// Capture scope follows route state only when no live recording owns the scope.
		setCaptureScopeKey((currentScopeKey) =>
			currentScopeKey === resolvedCaptureScopeKey
				? currentScopeKey
				: resolvedCaptureScopeKey,
		);
	}, [isCaptureScopeOwned, resolvedCaptureScopeKey, setCaptureScopeKey]);

	React.useEffect(() => {
		if (!queuedAutoStartKey) {
			lastQueuedAutoStartKeyRef.current = null;
			return;
		}

		if (lastQueuedAutoStartKeyRef.current === queuedAutoStartKey) {
			return;
		}

		lastQueuedAutoStartKeyRef.current = queuedAutoStartKey;
		// Auto-start is a one-shot route request latch, not render-derived state.
		setPendingAutoStartKey(queuedAutoStartKey);
	}, [queuedAutoStartKey]);

	React.useEffect(() => {
		if (!currentPendingAutoStartKey) {
			return;
		}

		const timeoutId = window.setTimeout(() => {
			setPendingAutoStartKey((currentValue) =>
				currentValue === currentPendingAutoStartKey ? null : currentValue,
			);
		}, 0);

		return () => {
			window.clearTimeout(timeoutId);
		};
	}, [currentPendingAutoStartKey]);

	const restoreTranscriptDraft = React.useCallback(
		(draft: {
			pendingGenerateTranscript: string;
			updatedAt: number;
			utterances: TranscriptUtterance[];
		}) => {
			const restoredDraft = captureSession.restoreDraft(draft);
			updateScopedTranscriptState((currentState) => ({
				...currentState,
				pendingGenerateTranscript: restoredDraft.pendingGenerateTranscript,
				transcriptUtterances: restoredDraft.utterances,
			}));
		},
		[captureSession, updateScopedTranscriptState],
	);

	const hydrateStoredTranscriptSession = React.useCallback(
		({
			generatedSessionId,
			latestServerTranscript,
			latestSession,
		}: {
			generatedSessionId: Id<"transcriptSessions"> | null;
			latestServerTranscript: string;
			latestSession: {
				generatedNoteAt: number | null;
				sessionId: Id<"transcriptSessions">;
				utterances: TranscriptUtterance[];
			};
		}) => {
			const hydration = captureSession.hydrateStoredSession({
				generatedSessionId,
				latestServerTranscript,
				latestSession,
			});
			updateScopedTranscriptState((currentState) => ({
				...currentState,
				pendingGenerateTranscript: hydration.pendingGenerateTranscript,
				transcriptUtterances: hydration.utterances,
			}));
		},
		[captureSession, updateScopedTranscriptState],
	);

	const markSpeechListeningStarted = React.useCallback(() => {
		const now = Date.now();
		captureSession.markListeningStarted(now);
		updateScopedTranscriptState((currentState) => ({
			...currentState,
			pendingGenerateTranscript: "",
		}));
	}, [captureSession, updateScopedTranscriptState]);

	const markSpeechListeningStopped = React.useCallback(() => {
		const { completedSessionId, completedTranscript } =
			captureSession.markListeningStopped();
		if (completedTranscript) {
			updateScopedTranscriptState((currentState) => ({
				...currentState,
				pendingGenerateTranscript: completedTranscript,
			}));
		}

		updateScopedTranscriptState((currentState) => ({
			...currentState,
			activeTranscriptSessionId: null,
		}));
		return completedSessionId;
	}, [captureSession, updateScopedTranscriptState]);

	const ensureTranscriptSession = React.useCallback(async () => {
		try {
			const sessionId = await captureSession.ensureSession({
				noteId: captureScopeNoteId,
				repository: captureTranscriptSessionRepository,
				resetStartingStopRequest:
					transcriptSessionStopController.resetStartingStopRequest,
				systemAudioSourceMode:
					systemAudioStatus.state === "connected"
						? systemAudioStatus.sourceMode
						: undefined,
				transcriptionLanguage: transcriptionLanguage ?? null,
				terminalizeIfStopWonStartRace:
					transcriptSessionStopController.terminalizeIfStopWonStartRace,
			});
			const activeSessionId = captureSession.activeTranscriptSessionId;
			updateScopedTranscriptState((currentState) =>
				syncActiveTranscriptSessionId(currentState, activeSessionId),
			);
			return sessionId;
		} catch (error) {
			logError({
				event: "client.error",
				error,
				message: "Failed to start transcript session",
			});
			return null;
		}
	}, [
		captureSession,
		captureScopeNoteId,
		systemAudioStatus.sourceMode,
		systemAudioStatus.state,
		transcriptionLanguage,
		captureTranscriptSessionRepository,
		transcriptSessionStopController,
		updateScopedTranscriptState,
	]);

	React.useEffect(() => {
		if (!retiredTranscriptScope) {
			return;
		}

		const activeSessionId =
			retiredTranscriptScope.captureSession.activeTranscriptSessionId;
		retiredTranscriptScope.captureSession.reset();
		if (!activeSessionId) {
			return;
		}

		void retiredTranscriptScope
			.completeSession({
				sessionId: activeSessionId,
			})
			.catch((error) => {
				logError({
					event: "client.error",
					error: error,
					message:
						"Failed to complete transcript session while switching notes",
				});
			});
	}, [retiredTranscriptScope]);

	React.useEffect(() => {
		let isCancelled = false;
		captureSession.beginDraftRestore();
		updateScopedTranscriptState((currentState) => ({
			...currentState,
			isTranscriptDraftReady: false,
		}));
		void captureTranscriptSessionRepository
			.loadDraft(captureTranscriptDraftKey)
			.then((draft) => {
				if (isCancelled || !draft) {
					return;
				}

				restoreTranscriptDraft(draft);
			})
			.finally(() => {
				if (!isCancelled) {
					captureSession.finishDraftRestore();
					updateScopedTranscriptState((currentState) => ({
						...currentState,
						isTranscriptDraftReady: true,
					}));
				}
			});

		return () => {
			isCancelled = true;
		};
	}, [
		captureSession,
		captureTranscriptDraftKey,
		captureTranscriptSessionRepository.loadDraft,
		restoreTranscriptDraft,
		updateScopedTranscriptState,
	]);

	React.useEffect(() => {
		const latestSession = captureLatestTranscriptSession;
		const latestSessionSummary = captureLatestTranscriptSessionSummary;
		const latestServerTranscript = latestSession
			? createTranscriptText(latestSession.utterances)
			: "";
		const latestSessionUpdatedAt =
			latestSessionSummary?.updatedAt ?? latestSession?.updatedAt ?? null;
		const shouldHydrateFromServer = captureSession.shouldHydrateStoredSession({
			isDraftReady: isTranscriptDraftReady,
			isSpeechListening: captureSession.isSpeechListening || isSpeechListening,
			latestServerTranscript,
			latestSession: latestSession ?? null,
			latestSessionUpdatedAt,
			pendingGenerateTranscript,
			utteranceCount: transcriptUtterances.length,
		});

		if (
			!shouldHydrateFromServer ||
			!latestSession ||
			captureTranscriptSessionRepository.hasMoreLatestTranscriptUtterances
		) {
			return;
		}

		hydrateStoredTranscriptSession({
			generatedSessionId: generatedTranscriptSessionId,
			latestServerTranscript,
			latestSession,
		});
		if (captureSession.clearLoadedDraft()) {
			void captureTranscriptSessionRepository.clearDraft(
				captureTranscriptDraftKey,
			);
		}
	}, [
		captureSession,
		captureLatestTranscriptSession,
		captureLatestTranscriptSessionSummary,
		captureTranscriptDraftKey,
		captureTranscriptSessionRepository,
		generatedTranscriptSessionId,
		hydrateStoredTranscriptSession,
		isSpeechListening,
		isTranscriptDraftReady,
		pendingGenerateTranscript,
		transcriptUtterances.length,
	]);

	React.useEffect(() => {
		if (!captureSession.isDraftRestored || !isTranscriptDraftReady) {
			return;
		}

		void captureTranscriptSessionRepository.saveDraft({
			noteKey: captureTranscriptDraftKey,
			utterances: transcriptUtterances,
			liveTranscript,
			pendingGenerateTranscript,
		});
	}, [
		captureSession,
		isTranscriptDraftReady,
		liveTranscript,
		pendingGenerateTranscript,
		captureTranscriptDraftKey,
		transcriptUtterances,
		captureTranscriptSessionRepository,
	]);

	React.useEffect(() => {
		if (!isSpeechListening) {
			return;
		}

		void ensureTranscriptSession();
	}, [ensureTranscriptSession, isSpeechListening]);

	React.useEffect(() => {
		if (systemAudioStatus.state !== "connected") {
			return;
		}

		const sessionId = captureSession.claimSystemAudioModePersistence();
		if (!sessionId) {
			return;
		}

		void captureTranscriptSessionRepository
			.setSystemAudioSourceMode({
				sessionId,
				systemAudioSourceMode: systemAudioStatus.sourceMode,
			})
			.catch((error) => {
				captureSession.releaseSystemAudioModePersistence(sessionId);
				logError({
					event: "client.error",
					error: error,
					message: "Failed to persist transcript session system audio",
				});
			});
	}, [
		captureSession,
		captureTranscriptSessionRepository,
		systemAudioStatus.sourceMode,
		systemAudioStatus.state,
	]);

	React.useEffect(() => {
		if (!autoStartTranscription) {
			hasHandledAutoStartRef.current = false;
			return;
		}

		if (!isSpeechListening || hasHandledAutoStartRef.current) {
			return;
		}

		hasHandledAutoStartRef.current = true;
		onAutoStartTranscriptionHandled?.();
	}, [
		autoStartTranscription,
		isSpeechListening,
		onAutoStartTranscriptionHandled,
	]);

	const handleGenerateNotes = React.useCallback(() => {
		const localTranscript = isViewingCaptureScope
			? pendingGenerateTranscript.trim() ||
				createTranscriptText(captureSession.currentUtterances) ||
				captureStoredTranscript
			: "";
		const targetTranscriptSessionRepository = isViewingCaptureScope
			? captureTranscriptSessionRepository
			: effectiveCurrentNoteTranscriptSessionRepository;
		const targetTranscriptSessionSummary = isViewingCaptureScope
			? captureLatestTranscriptSessionSummary
			: currentNoteLatestTranscriptSessionSummary;

		if (
			(!localTranscript && !targetTranscriptSessionSummary?.hasTranscript) ||
			isGeneratingNotes ||
			!onEnhanceTranscript
		) {
			return;
		}

		const targetTranscriptDraftKey = isViewingCaptureScope
			? captureTranscriptDraftKey
			: currentNoteScopeKey;
		const targetSessionId = isViewingCaptureScope
			? (captureSession.completedTranscriptSessionId ??
				captureSession.activeTranscriptSessionId)
			: (currentNoteLatestTranscriptSessionSummary?.sessionId ??
				currentNoteLatestTranscriptSession?.sessionId ??
				null);
		const targetTranscriptionLanguage = isViewingCaptureScope
			? resolveTranscriptSessionLanguage({
					fallbackLanguage: transcriptionLanguage,
					session: captureLatestTranscriptSession,
					summary: captureLatestTranscriptSessionSummary,
				})
			: resolveTranscriptSessionLanguage({
					session: currentNoteLatestTranscriptSession,
					summary: currentNoteLatestTranscriptSessionSummary,
				});

		setIsGeneratingNotes(true);
		void (async () => {
			try {
				const storedTranscript =
					targetTranscriptSessionSummary?.hasTranscript && !isSpeechListening
						? await targetTranscriptSessionRepository.getLatestTranscriptText()
						: null;
				const transcript = storedTranscript?.text.trim() || localTranscript;
				if (!transcript) {
					return;
				}

				await onEnhanceTranscript(
					transcript,
					storedTranscript
						? storedTranscript.transcriptionLanguage
						: targetTranscriptionLanguage,
				);

				const resolvedTargetSessionId =
					storedTranscript?.sessionId ?? targetSessionId;
				if (resolvedTargetSessionId) {
					await targetTranscriptSessionRepository.markGenerated({
						sessionId: resolvedTargetSessionId,
					});
					if (isViewingCaptureScope) {
						setGeneratedTranscriptSession({
							draftKey: captureTranscriptDraftKey,
							sessionId: resolvedTargetSessionId,
						});
						captureSession.markGenerated(resolvedTargetSessionId);
					}
				}

				await targetTranscriptSessionRepository.clearDraft(
					targetTranscriptDraftKey,
				);
				if (isViewingCaptureScope && captureSession.clearAfterGeneration()) {
					updateScopedTranscriptState((currentState) => ({
						...currentState,
						activeTranscriptSessionId: null,
						pendingGenerateTranscript: "",
					}));
				}
			} catch (error) {
				logError({
					event: "client.error",
					error: error,
					message: "Failed to generate notes from transcript",
				});
			} finally {
				setIsGeneratingNotes(false);
			}
		})();
	}, [
		captureSession,
		captureLatestTranscriptSession,
		captureLatestTranscriptSessionSummary,
		captureTranscriptDraftKey,
		captureTranscriptSessionRepository,
		captureStoredTranscript,
		currentNoteLatestTranscriptSession,
		currentNoteLatestTranscriptSessionSummary,
		currentNoteScopeKey,
		effectiveCurrentNoteTranscriptSessionRepository,
		isSpeechListening,
		isViewingCaptureScope,
		isGeneratingNotes,
		onEnhanceTranscript,
		pendingGenerateTranscript,
		transcriptionLanguage,
		updateScopedTranscriptState,
	]);

	const handleTranscriptUtterance = React.useCallback(
		(utterance: TranscriptUtterance) => {
			const recordedUtterance = captureSession.recordUtterance(utterance);
			updateScopedTranscriptState((currentState) => ({
				...currentState,
				pendingGenerateTranscript: recordedUtterance.transcript,
				transcriptUtterances: recordedUtterance.utterances,
			}));

			const activeSessionId = recordedUtterance.activeSessionId;
			if (activeSessionId) {
				void captureSession
					.persistUtterance(
						activeSessionId,
						utterance,
						captureTranscriptSessionRepository,
					)
					.catch((error) => {
						logError({
							event: "client.error",
							error: error,
							message: "Failed to persist transcript utterance",
						});
					});
				return;
			}
		},
		[
			captureSession,
			captureTranscriptSessionRepository,
			updateScopedTranscriptState,
		],
	);

	React.useEffect(() => {
		const { store } = transcriptionSessionManager;
		// Capture start/stop is derived from session state so the browser
		// controller and the desktop proxy (which only replaces state) share one
		// source of truth, and transport reconnects never end the capture.
		const observeCaptureState = () => {
			const activity = getTranscriptionCaptureActivityForScope(
				store.getSnapshot(),
				captureScopeKey,
			);
			// A settling stop keeps the Convex session open so utterances the
			// runtime commits while stopping are persisted before completion.
			if (activity === "settling") {
				return;
			}

			const listeningTransition = captureSession.observeSpeechListening(
				activity === "active",
			);
			if (listeningTransition === "started") {
				markSpeechListeningStarted();
				return;
			}

			if (listeningTransition !== "stopped") {
				return;
			}

			const completedSessionId = markSpeechListeningStopped();
			if (!completedSessionId) {
				return;
			}

			void completeCaptureTranscriptSession({
				sessionId: completedSessionId,
			}).catch((error) => {
				logError({
					event: "client.error",
					error: error,
					message: "Failed to complete transcript session",
				});
			});
		};
		const unsubscribeState = store.subscribe(observeCaptureState);
		const unsubscribeEvents = store.subscribeToEvents((event) => {
			if (
				event.type === "session.utterance_committed" &&
				store.getSnapshot().scopeKey === captureScopeKey
			) {
				handleTranscriptUtterance(event.utterance);
			}
		});
		observeCaptureState();

		return () => {
			unsubscribeState();
			unsubscribeEvents();
		};
	}, [
		captureScopeKey,
		captureSession,
		completeCaptureTranscriptSession,
		handleTranscriptUtterance,
		markSpeechListeningStarted,
		markSpeechListeningStopped,
	]);

	return {
		activeTranscriptSessionId,
		autoStartKey: currentPendingAutoStartKey,
		captureScopeKey,
		currentNoteScopeKey: resolvedCaptureScopeKey,
		exportTranscript: visibleExportTranscript,
		fullTranscript: visibleFullTranscript,
		handleGenerateNotes,
		hasGeneratedLatestTranscript,
		hasMoreStoredTranscriptUtterances:
			visibleTranscriptSessionRepository.hasMoreLatestTranscriptUtterances,
		hasPendingGenerateTranscript: visibleHasPendingGenerateTranscript,
		isCurrentNoteSpeechListening,
		isStoredTranscriptLoading,
		isTranscriptSessionReady,
		isGeneratingNotes,
		isLoadingMoreStoredTranscriptUtterances:
			visibleTranscriptSessionRepository.isLoadingMoreLatestTranscriptUtterances,
		isSpeechListening,
		loadMoreStoredTranscriptUtterances:
			visibleTranscriptSessionRepository.loadMoreLatestTranscriptUtterances,
		liveTranscript: visibleLiveTranscript,
		liveTranscriptEntries: visibleLiveTranscriptEntries,
		orderedTranscriptUtterances: visibleOrderedTranscriptUtterances,
		recoveryStatus: isViewingCaptureScope
			? recoveryStatus
			: createTranscriptRecoveryStatus(),
		systemAudioStatus: isViewingCaptureScope
			? systemAudioStatus
			: createSystemAudioCaptureStatus(),
		transcriptStartedAt: visibleTranscriptStartedAt,
	};
};
