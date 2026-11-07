// Every desktop recording start, stop, and interruption recovery claims a new
// lifecycle operation id synchronously. Timers, awaited steps, and transport
// interruptions act only while the operation they belong to is current.
export function createTranscriptionLifecycle() {
	let currentOperationId = 0;
	// The operation that connected each speaker's live transport. Interruptions
	// from a speaker whose operation was superseded are stale.
	const connectedSpeakerOperationIds = {
		them: null,
		you: null,
	};
	// At most one start runs at a time: { operationId, promise }.
	let pendingStart = null;
	let reconnectTimeoutId = null;

	// A teardown whose promise stays observable until it settles, so starts can
	// wait for it and concurrent stops can join it.
	const createPendingTeardown = () => {
		let pendingPromise = null;
		return {
			get: () => pendingPromise,
			run: (teardown) => {
				const promise = teardown().finally(() => {
					if (pendingPromise === promise) {
						pendingPromise = null;
					}
				});
				pendingPromise = promise;
				return promise;
			},
		};
	};
	const pendingStop = createPendingTeardown();
	// Resource teardown triggered by a transport interruption.
	const pendingRecoveryTeardown = createPendingTeardown();

	const isCurrent = (operationId) => currentOperationId === operationId;

	const clearReconnect = () => {
		if (reconnectTimeoutId == null) {
			return;
		}

		clearTimeout(reconnectTimeoutId);
		reconnectTimeoutId = null;
	};

	// The only place a reconnect timer is armed. Any earlier timer is cleared
	// first, and the timer only restarts while `operationId` is still current,
	// so a stop or newer recovery can never be overtaken by a stale timer.
	const scheduleReconnect = ({ delay, operationId, restart }) => {
		clearReconnect();
		reconnectTimeoutId = setTimeout(() => {
			reconnectTimeoutId = null;
			if (isCurrent(operationId)) {
				void restart();
			}
		}, delay);
	};

	// Serializes every start (manual, auto, and reconnect). A start that is
	// still current is joined; a superseded one is allowed to unwind first so
	// its rollback can never stop capture that the next start owns.
	const runStart = async (start) => {
		for (;;) {
			const pendingTeardowns = [
				pendingStop.get(),
				pendingRecoveryTeardown.get(),
			];
			if (pendingTeardowns.some(Boolean)) {
				await Promise.all(
					pendingTeardowns.map((promise) => promise?.catch(() => {})),
				);
				continue;
			}

			const inFlightStart = pendingStart;
			if (!inFlightStart) {
				break;
			}

			if (isCurrent(inFlightStart.operationId)) {
				return await inFlightStart.promise;
			}

			await inFlightStart.promise.catch(() => false);
		}

		const operationId = ++currentOperationId;
		const startEntry = { operationId, promise: start(operationId) };
		pendingStart = startEntry;

		try {
			return await startEntry.promise;
		} finally {
			if (pendingStart === startEntry) {
				pendingStart = null;
			}
		}
	};

	return {
		claim: () => ++currentOperationId,
		clearReconnect,
		current: () => currentOperationId,
		getPendingStop: pendingStop.get,
		isCurrent,
		isCurrentSpeaker: (speaker) =>
			connectedSpeakerOperationIds[speaker] === currentOperationId,
		markSpeakerConnected: (speaker, operationId) => {
			connectedSpeakerOperationIds[speaker] = operationId;
		},
		releaseSpeaker: (speaker) => {
			connectedSpeakerOperationIds[speaker] = null;
		},
		runRecoveryTeardown: pendingRecoveryTeardown.run,
		runStart,
		runStop: pendingStop.run,
		scheduleReconnect,
	};
}
