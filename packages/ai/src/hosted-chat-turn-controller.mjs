import { isRunNoLongerSteerable } from "./convex-error.mjs";

// The run stopped accepting input before the steer claimed its queue row. A
// failed claim is atomic, so the row stays queued and drains as the next turn.
const steerRunEnded = { ok: false, phase: "steer_run_ended" };

export const createHostedChatTurnController = ({
	attachableRun,
	queuedInput,
	validateInput,
}) => {
	const releaseClaimedQueuedMessage = queuedInput.releaseClaimed;

	// Releases any claimed queue row before reporting the failure; a failed
	// release replaces the failure because the row would otherwise stay claimed.
	const releaseThenFail = async (failure, releaseLogMessage) => {
		const releaseResult = await releaseClaimedQueuedMessage();
		if (!releaseResult.ok) {
			return {
				ok: false,
				releaseError: releaseResult.error,
				logMessage: releaseLogMessage,
				phase: "steer_queue_release_failed",
				error: "Failed to release claimed steered message.",
				statusCode: 500,
			};
		}
		return { ok: false, ...failure };
	};

	const claimSteer = async (turnIntent) => {
		try {
			return await queuedInput.claimSteer({
				runId: turnIntent.continueRunId,
				queuedMessageId: turnIntent.queuedMessageId,
			});
		} catch (error) {
			if (isRunNoLongerSteerable(error)) {
				return null;
			}
			throw error;
		}
	};

	const prepareInput = async ({ message, turnIntent }) => {
		let replayedUserMessage = null;
		let steeredUserMessage = null;

		if (turnIntent.type === "steer") {
			if (attachableRun?._id !== turnIntent.continueRunId) {
				return steerRunEnded;
			}
			const claimedSteer = await claimSteer(turnIntent);
			if (!claimedSteer) {
				return steerRunEnded;
			}
			steeredUserMessage = claimedSteer.userMessage;
		}

		if (turnIntent.type === "replay") {
			const replayClaim = await queuedInput.claimReplay({
				expectedStatus: turnIntent.expectedStatus,
				queuedMessageId: turnIntent.queuedMessageId,
			});
			if (replayClaim.status !== "claimed") {
				return replayClaim.status === "active_run"
					? {
							ok: false,
							phase: "replay_claim_conflict",
							error: "Chat already has an active assistant run.",
							errorCode: "ASSISTANT_RUN_ACTIVE",
							statusCode: 409,
						}
					: {
							ok: false,
							phase: "replay_claim_conflict",
							error: "Queued message is no longer available.",
							errorCode: "QUEUED_MESSAGE_NOT_FOUND",
							statusCode: 409,
						};
			}
			replayedUserMessage = replayClaim.userMessage;
		}

		const effectiveMessage =
			steeredUserMessage ?? replayedUserMessage ?? message;
		if (!effectiveMessage) {
			return await releaseThenFail(
				{
					phase: "message_missing",
					error: "message is required.",
					statusCode: 400,
				},
				"Failed to release steered queue message after missing input",
			);
		}

		const inputValidation = validateInput(effectiveMessage);
		if (!inputValidation.ok) {
			return await releaseThenFail(
				{
					phase: "input_invalid",
					error: inputValidation.error,
					errorCode: inputValidation.errorCode,
					statusCode: 400,
				},
				"Failed to release steered queue message after input size validation",
			);
		}

		return {
			ok: true,
			releaseClaimedQueuedMessage,
			effectiveMessage,
			replayedUserMessage,
			steeredUserMessage,
		};
	};

	const requireSameActiveRun = async ({ continueRunId }) => {
		if (!continueRunId || attachableRun?._id === continueRunId) {
			return { ok: true };
		}

		return await releaseThenFail(
			{
				phase: "active_run_mismatch",
				error:
					"The active response changed before this request could continue. Please try again.",
				statusCode: 409,
			},
			"Failed to release steered queue message after active run mismatch",
		);
	};

	return {
		releaseClaimedQueuedMessage,
		prepareInput,
		requireSameActiveRun,
	};
};
