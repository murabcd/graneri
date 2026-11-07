const systemAudioAttachRetryBackoffMs = [750, 1_500, 3_000];

// Attaches the `them` lane to a listening recording. Attachment is
// single-flight, bound to the lifecycle operation that requested it, and
// automatic attaches retry with bounded backoff while that operation keeps
// listening without system audio.
export function createDesktopSystemAudioAttachment({
	connectSpeaker,
	diagnostics,
	getPhase,
	getPolicy,
	isCurrentOperation,
	publishStatus,
	runtime,
}) {
	let retryTimeoutId = null;
	let pendingAttachPromise = null;

	const canAttachTo = (operationId) =>
		isCurrentOperation(operationId) &&
		getPhase() === "listening" &&
		!runtime.isActive("them");

	const cancelRetry = () => {
		if (retryTimeoutId != null) {
			clearTimeout(retryTimeoutId);
			retryTimeoutId = null;
		}
	};

	const scheduleRetry = ({ attempt, message, operationId }) => {
		if (attempt >= systemAudioAttachRetryBackoffMs.length) {
			return false;
		}

		if (!canAttachTo(operationId)) {
			return false;
		}

		const { systemAudioCapability } = getPolicy();
		if (
			!systemAudioCapability.shouldAutoBootstrap ||
			systemAudioCapability.sourceMode !== "desktop-native"
		) {
			return false;
		}

		cancelRetry();
		const nextAttempt = attempt + 1;
		const delay = systemAudioAttachRetryBackoffMs[attempt];

		diagnostics.logError({
			error: {
				attempt: nextAttempt,
				delay,
				message,
			},
			message: "[transcription] scheduling automatic system audio retry",
		});

		retryTimeoutId = setTimeout(() => {
			retryTimeoutId = null;
			if (!canAttachTo(operationId)) {
				return;
			}

			void attach({
				automatic: true,
				attempt: nextAttempt,
				operationId,
			});
		}, delay);

		return true;
	};

	const runAttach = async ({ automatic, attempt, operationId }) => {
		const policy = getPolicy();
		const { systemAudioCapability } = policy;

		if (
			!isCurrentOperation(operationId) ||
			!systemAudioCapability.isSupported ||
			systemAudioCapability.sourceMode !== "desktop-native" ||
			runtime.isActive("them")
		) {
			diagnostics.logTurnDebug("system_audio.attach_skipped", {
				automatic,
				attempt,
				isCurrentOperation: isCurrentOperation(operationId),
				isSupported: systemAudioCapability.isSupported,
				operationId,
				sourceMode: systemAudioCapability.sourceMode,
				themTransportActive: runtime.isActive("them"),
			});
			return false;
		}

		try {
			diagnostics.logTurnDebug("system_audio.attach_started", {
				automatic,
				attempt,
				operationId,
				sourceMode: systemAudioCapability.sourceMode,
			});
			const didConnect = await connectSpeaker({
				operationId,
				sourceMode: systemAudioCapability.sourceMode,
			});

			if (!didConnect || !isCurrentOperation(operationId)) {
				return false;
			}

			publishStatus(policy);
			cancelRetry();
			diagnostics.logTurnDebug("system_audio.attach_succeeded", {
				automatic,
				attempt,
				operationId,
				sourceMode: systemAudioCapability.sourceMode,
			});
			return true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			diagnostics.logError({
				error: {
					automatic,
					attempt,
					message,
				},
				message: "[transcription] system audio attach failed",
			});
			publishStatus(policy);

			if (automatic) {
				scheduleRetry({
					attempt,
					message,
					operationId,
				});
			}

			return false;
		}
	};

	const attach = async ({ automatic, attempt = 0, operationId }) => {
		if (pendingAttachPromise) {
			return await pendingAttachPromise;
		}

		const attachPromise = runAttach({ automatic, attempt, operationId });
		pendingAttachPromise = attachPromise;

		try {
			return await attachPromise;
		} finally {
			if (pendingAttachPromise === attachPromise) {
				pendingAttachPromise = null;
			}
		}
	};

	return {
		attach,
		cancelRetry,
		scheduleRetry,
	};
}
