export type NoteDocument = {
	title: string;
	content: string;
	searchableText: string;
};

export type StoredNoteDocumentDraft = NoteDocument & {
	updatedAt: number;
};

export type RemoteNoteDocument<TNoteId> = NoteDocument & {
	id: TNoteId;
	updatedAt: number;
};

type NoteDocumentContext<TWorkspaceId, TNoteId> = {
	workspaceId: TWorkspaceId | null;
	noteId: TNoteId | null;
	remote: RemoteNoteDocument<TNoteId> | null | undefined;
};

type NoteDocumentSessionDependencies<TWorkspaceId, TNoteId, TCommitMetadata> = {
	emptyDocument: NoteDocument;
	readDocument: () => NoteDocument;
	applyDocument: (document: NoteDocument) => void;
	loadDraft: (input: {
		workspaceId: TWorkspaceId;
		noteId: TNoteId;
	}) => Promise<StoredNoteDocumentDraft | null>;
	saveDraft: (input: {
		workspaceId: TWorkspaceId;
		noteId: TNoteId;
		document: NoteDocument;
	}) => Promise<void>;
	removeDraft: (noteId: TNoteId) => Promise<void>;
	saveRemote: (input: {
		workspaceId: TWorkspaceId;
		noteId: TNoteId;
		document: NoteDocument;
		commitMetadata: TCommitMetadata | undefined;
	}) => Promise<void>;
	onSaveError: (error: unknown) => void;
	onDraftError: (error: unknown) => void;
	now?: () => number;
	setTimer?: (
		callback: () => void,
		delayMs: number,
	) => ReturnType<typeof setTimeout>;
	clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
	debounceMs?: number;
	maxDebounceMs?: number;
};

type SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata> = {
	workspaceId: TWorkspaceId;
	noteId: TNoteId;
	requestId: number;
	snapshot: string;
	document: NoteDocument;
	commitMetadata: TCommitMetadata | undefined;
};

type DocumentState<TWorkspaceId, TNoteId, TCommitMetadata> = {
	workspaceId: TWorkspaceId | null;
	noteId: TNoteId;
	hydrated: boolean;
	/** True while an external writer (version restore) replaces the remote document. */
	suspended: boolean;
	lastSavedSnapshot: string | null;
	lastSavedRequestId: number;
	firstUnsavedAt: number | null;
	latestRequestId: number;
	pending: SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata> | null;
	queued: SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata> | null;
	inFlight: Promise<void> | null;
	queuedDraft: SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata> | null;
	draftInFlight: Promise<void> | null;
	failedSaves: Map<number, unknown>;
	timer: ReturnType<typeof setTimeout> | null;
};

const snapshotDocument = (document: NoteDocument) =>
	JSON.stringify(cloneDocument(document));

const cloneDocument = (document: NoteDocument): NoteDocument => ({
	title: document.title,
	content: document.content,
	searchableText: document.searchableText,
});

export const createNoteDocumentSession = <
	TWorkspaceId,
	TNoteId,
	TCommitMetadata = never,
>({
	emptyDocument,
	readDocument,
	applyDocument,
	loadDraft,
	saveDraft,
	removeDraft,
	saveRemote,
	onSaveError,
	onDraftError,
	now = Date.now,
	setTimer = setTimeout,
	clearTimer = clearTimeout,
	debounceMs = 2_000,
	maxDebounceMs = 10_000,
}: NoteDocumentSessionDependencies<TWorkspaceId, TNoteId, TCommitMetadata>) => {
	const documents = new Map<
		TNoteId,
		DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>
	>();
	let currentNoteId: TNoteId | null = null;
	let latestContext: NoteDocumentContext<TWorkspaceId, TNoteId> | null = null;
	let contextVersion = 0;

	const getState = (noteId: TNoteId) => documents.get(noteId) ?? null;
	const removeDraftSafely = async (noteId: TNoteId) => {
		try {
			await removeDraft(noteId);
		} catch (error) {
			onDraftError(error);
		}
	};

	const clearSaveTimer = (
		state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>,
	) => {
		if (state.timer === null) {
			return;
		}

		clearTimer(state.timer);
		state.timer = null;
	};

	const ensureState = (noteId: TNoteId, workspaceId: TWorkspaceId | null) => {
		const existing = getState(noteId);
		if (existing) {
			existing.workspaceId = workspaceId;
			return existing;
		}

		const state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata> = {
			workspaceId,
			noteId,
			hydrated: false,
			suspended: false,
			lastSavedSnapshot: null,
			lastSavedRequestId: 0,
			firstUnsavedAt: null,
			latestRequestId: 0,
			pending: null,
			queued: null,
			inFlight: null,
			queuedDraft: null,
			draftInFlight: null,
			failedSaves: new Map(),
			timer: null,
		};
		documents.set(noteId, state);
		return state;
	};

	const persistDraft = (
		state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>,
		request: SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata>,
	): Promise<void> => {
		if (state.draftInFlight) {
			state.queuedDraft = request;
			return state.draftInFlight;
		}

		const persistence = saveDraft({
			workspaceId: request.workspaceId,
			noteId: request.noteId,
			document: request.document,
		})
			.catch(onDraftError)
			.finally(async () => {
				state.draftInFlight = null;
				const queuedDraft = state.queuedDraft;
				state.queuedDraft = null;
				if (queuedDraft && queuedDraft.requestId === state.latestRequestId) {
					await persistDraft(state, queuedDraft);
				}
			});

		state.draftInFlight = persistence;
		return persistence;
	};

	const flushRequest = async (
		state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>,
		request: SaveRequest<TWorkspaceId, TNoteId, TCommitMetadata>,
	): Promise<void> => {
		if (request.requestId !== state.latestRequestId) {
			return;
		}

		if (state.inFlight) {
			state.queued = request;
			return state.inFlight;
		}

		state.pending = null;
		clearSaveTimer(state);

		const save = (async () => {
			try {
				await saveRemote({
					workspaceId: request.workspaceId,
					noteId: request.noteId,
					document: request.document,
					commitMetadata: request.commitMetadata,
				});
				state.failedSaves.delete(request.requestId);
				state.lastSavedSnapshot = request.snapshot;
				state.lastSavedRequestId = Math.max(
					state.lastSavedRequestId,
					request.requestId,
				);
				if (request.requestId === state.latestRequestId) {
					state.firstUnsavedAt = null;
					state.queuedDraft = null;
					await state.draftInFlight;
					await removeDraftSafely(request.noteId);
				}
			} catch (error) {
				state.failedSaves.set(request.requestId, error);
				if (request.requestId === state.latestRequestId) {
					state.pending = request;
				}
				onSaveError(error);
			} finally {
				state.inFlight = null;
				const queued = state.queued;
				state.queued = null;

				if (
					queued &&
					queued.requestId === state.latestRequestId &&
					(queued.snapshot !== state.lastSavedSnapshot ||
						queued.commitMetadata !== undefined)
				) {
					await flushRequest(state, queued);
				}
			}
		})();

		state.inFlight = save;
		return save;
	};

	const createSaveRequest = (
		state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>,
		document: NoteDocument,
		commitMetadata?: TCommitMetadata,
	) => {
		if (state.workspaceId === null) {
			return null;
		}

		// A newer document supersedes unsaved requests; it must carry their commit
		// metadata (e.g. the applied template) or that metadata is silently lost.
		const inheritedCommitMetadata =
			commitMetadata ??
			state.queued?.commitMetadata ??
			state.pending?.commitMetadata;
		state.latestRequestId += 1;
		return {
			workspaceId: state.workspaceId,
			noteId: state.noteId,
			requestId: state.latestRequestId,
			snapshot: snapshotDocument(document),
			document: cloneDocument(document),
			commitMetadata: inheritedCommitMetadata,
		};
	};

	const scheduleSave = (
		state: DocumentState<TWorkspaceId, TNoteId, TCommitMetadata>,
		document: NoteDocument,
	) => {
		const snapshot = snapshotDocument(document);
		clearSaveTimer(state);

		if (snapshot === state.lastSavedSnapshot) {
			state.firstUnsavedAt = null;
			state.pending = null;
			return;
		}

		const request = createSaveRequest(state, document);
		if (!request) {
			return;
		}

		const currentTime = now();
		state.firstUnsavedAt ??= currentTime;
		state.pending = request;
		void persistDraft(state, request);

		const remainingMaxDebounceMs = Math.max(
			0,
			maxDebounceMs - (currentTime - state.firstUnsavedAt),
		);
		state.timer = setTimer(
			() => {
				state.timer = null;
				void flushRequest(state, request);
			},
			Math.min(debounceMs, remainingMaxDebounceMs),
		);
	};

	const synchronize = async (
		context: NoteDocumentContext<TWorkspaceId, TNoteId>,
	) => {
		const { workspaceId, noteId, remote } = context;
		latestContext = context;
		const version = ++contextVersion;
		const previousNoteId = currentNoteId;

		if (previousNoteId !== noteId) {
			if (previousNoteId !== null) {
				const previousState = getState(previousNoteId);
				if (previousState) {
					previousState.hydrated = false;
				}
				void flushDocument(previousNoteId).finally(() => {
					const settledState = getState(previousNoteId);
					if (
						currentNoteId !== previousNoteId &&
						settledState?.pending === null &&
						settledState.inFlight === null &&
						settledState.draftInFlight === null
					) {
						documents.delete(previousNoteId);
					}
				});
			}
			currentNoteId = noteId;
			applyDocument(emptyDocument);
		}

		if (noteId === null) {
			return;
		}

		const state = ensureState(noteId, workspaceId);
		if (remote === undefined || state.suspended) {
			return;
		}

		if (state.hydrated) {
			if (!remote) {
				return;
			}

			const remoteSnapshot = snapshotDocument(remote);
			const localSnapshot = snapshotDocument(readDocument());
			if (
				remoteSnapshot !== state.lastSavedSnapshot &&
				localSnapshot === state.lastSavedSnapshot &&
				state.pending === null &&
				state.inFlight === null
			) {
				state.lastSavedSnapshot = remoteSnapshot;
				await removeDraftSafely(noteId);
				if (version === contextVersion && currentNoteId === noteId) {
					applyDocument(cloneDocument(remote));
				}
			}
			return;
		}

		let localDraft: StoredNoteDocumentDraft | null = null;
		if (remote && workspaceId !== null) {
			localDraft = await loadDraft({ workspaceId, noteId });
		}

		if (version !== contextVersion || currentNoteId !== noteId) {
			return;
		}

		if (remote) {
			if (localDraft && localDraft.updatedAt <= remote.updatedAt) {
				void removeDraftSafely(noteId);
			}
			state.lastSavedSnapshot = snapshotDocument(remote);
			applyDocument(
				cloneDocument(
					localDraft && localDraft.updatedAt > remote.updatedAt
						? localDraft
						: remote,
				),
			);
		} else {
			state.lastSavedSnapshot = snapshotDocument(emptyDocument);
			applyDocument(emptyDocument);
		}

		state.hydrated = true;
	};

	const update = (document: NoteDocument) => {
		if (currentNoteId === null) {
			return;
		}

		const state = getState(currentNoteId);
		if (!state?.hydrated || state.suspended) {
			return;
		}

		scheduleSave(state, document);
	};

	async function flushDocument(noteId: TNoteId | null = currentNoteId) {
		if (noteId === null) {
			return;
		}

		const state = getState(noteId);
		if (!state) {
			return;
		}

		clearSaveTimer(state);
		const pending = state.pending;
		if (pending) {
			await flushRequest(state, pending);
		}

		await state.inFlight;
	}

	const saveNow = async (
		document: NoteDocument,
		commitMetadata?: TCommitMetadata,
		{ noteId: expectedNoteId }: { noteId?: TNoteId } = {},
	) => {
		if (currentNoteId === null) {
			throw new Error("Cannot save a note document without an active note.");
		}
		if (expectedNoteId !== undefined && expectedNoteId !== currentNoteId) {
			throw new Error("The note changed before the document could be saved.");
		}

		const state = getState(currentNoteId);
		if (!state?.hydrated || state.suspended) {
			throw new Error(
				"Cannot save a note document before hydration completes.",
			);
		}

		clearSaveTimer(state);
		const request = createSaveRequest(state, document, commitMetadata);
		if (!request) {
			throw new Error(
				"Cannot save a note document without an active workspace.",
			);
		}

		state.pending = request;
		await flushRequest(state, request);
		if (
			state.lastSavedRequestId < request.requestId &&
			!state.failedSaves.has(request.requestId)
		) {
			// A newer edit superseded this request before it reached the server; it
			// inherited the commit metadata, so wait for that newer save instead.
			await flushDocument(state.noteId);
		}
		const saveError =
			state.failedSaves.get(request.requestId) ??
			state.failedSaves.get(state.latestRequestId);
		state.failedSaves.delete(request.requestId);
		if (saveError) {
			throw saveError;
		}
		if (state.lastSavedRequestId < request.requestId) {
			throw new Error("The note document could not be saved.");
		}
	};

	/**
	 * Stops local persistence for a note while an external writer replaces its
	 * remote document (version restore). Pending saves and drafts are dropped and
	 * in-flight writes settle before this resolves, so nothing local can land
	 * after the replacement. `release(true)` rehydrates from the new remote
	 * document; `release(false)` resumes editing the local document.
	 */
	const suspendForRemoteReplace = async (noteId: TNoteId) => {
		const state = getState(noteId);
		if (!state) {
			return { release: (_replaced: boolean) => {} };
		}

		state.suspended = true;
		clearSaveTimer(state);
		state.latestRequestId += 1;
		state.pending = null;
		state.queued = null;
		state.queuedDraft = null;
		state.firstUnsavedAt = null;
		await state.inFlight;
		await state.draftInFlight;
		await removeDraftSafely(noteId);

		let released = false;
		return {
			release: (replaced: boolean) => {
				if (released) {
					return;
				}
				released = true;
				state.suspended = false;
				if (!replaced) {
					return;
				}
				state.hydrated = false;
				if (latestContext && latestContext.noteId === noteId) {
					void synchronize(latestContext);
				}
			},
		};
	};

	const dispose = () => {
		contextVersion += 1;
		for (const state of documents.values()) {
			clearSaveTimer(state);
			if (state.pending) {
				void flushRequest(state, state.pending);
			}
		}
	};

	return {
		dispose,
		flush: () => flushDocument(),
		saveNow,
		suspendForRemoteReplace,
		synchronize,
		update,
	};
};

export type NoteRemoteReplaceLease = {
	release: (replaced: boolean) => void;
};

type NoteRemoteReplaceParticipant = (
	noteId: string,
) => Promise<NoteRemoteReplaceLease | null>;

const remoteReplaceParticipants = new Set<NoteRemoteReplaceParticipant>();

/** Open note editors register so external writers can pause their persistence. */
export const registerNoteRemoteReplaceParticipant = (
	participant: NoteRemoteReplaceParticipant,
) => {
	remoteReplaceParticipants.add(participant);
	return () => {
		remoteReplaceParticipants.delete(participant);
	};
};

/**
 * Pauses every open editor of `noteId` before an external write replaces the
 * note, so a pending autosave or draft cannot overwrite the replacement.
 */
export const prepareNoteForRemoteReplace = async (
	noteId: string,
): Promise<NoteRemoteReplaceLease> => {
	const leases = (
		await Promise.all(
			[...remoteReplaceParticipants].map((participant) => participant(noteId)),
		)
	).filter((lease): lease is NoteRemoteReplaceLease => lease !== null);

	return {
		release: (replaced) => {
			for (const lease of leases) {
				lease.release(replaced);
			}
		},
	};
};
