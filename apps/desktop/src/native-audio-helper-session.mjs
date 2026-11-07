// A capture start that a newer request (or stop) replaced. Settling the
// superseded promise with this error keeps every awaiting caller from hanging;
// callers treat it as a cancellation rather than a capture failure.
export class NativeAudioCaptureSupersededError extends Error {
	constructor(label) {
		super(`The ${label} capture start was superseded by a newer request.`);
		this.name = "NativeAudioCaptureSupersededError";
	}
}

export const isNativeAudioCaptureSupersededError = (error) =>
	error instanceof NativeAudioCaptureSupersededError;

export const stopNativeAudioHelperSession = async ({
	clearSessionTimeouts,
	notReadyMessage,
	session,
}) => {
	session.isStopping = true;
	if (!session.hasStarted) {
		session.rejectStart?.(new Error(notReadyMessage));
	}
	clearTimeout(session.cleanupTimeout);
	session.cleanupTimeout = null;
	clearSessionTimeouts?.(session);

	await new Promise((resolvePromise) => {
		const finish = () => resolvePromise();
		session.process.once("exit", finish);
		session.process.once("error", finish);
		session.process.kill("SIGTERM");
		setTimeout(() => {
			if (!session.process.killed) {
				session.process.kill("SIGKILL");
			}
			resolvePromise();
		}, 1_000);
	});

	session.lineReader.close();
};
