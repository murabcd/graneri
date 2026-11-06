export const HOSTED_TURN_INPUT_ACTIVITY_STEER = "steer";

export const createHostedTurnInputBuffer = () => {
	const pendingSteerInput = [];
	const consumedSteerInput = [];
	const activitySubscribers = new Set();
	let priorStepCount = 0;

	return {
		beginGeneration(stepCount) {
			priorStepCount = stepCount;
		},
		clear() {
			pendingSteerInput.length = 0;
			consumedSteerInput.length = 0;
		},
		extendSteerInput(message) {
			pendingSteerInput.push(message);
			for (const subscriber of activitySubscribers) {
				subscriber(HOSTED_TURN_INPUT_ACTIVITY_STEER);
			}
		},
		subscribeActivity(listener) {
			activitySubscribers.add(listener);
			return {
				pendingActivity:
					pendingSteerInput.length > 0
						? HOSTED_TURN_INPUT_ACTIVITY_STEER
						: null,
				unsubscribe: () => {
					activitySubscribers.delete(listener);
				},
			};
		},
		takeForReplacement() {
			return pendingSteerInput.splice(0);
		},
		takeSteerInput(stepNumber) {
			const input = pendingSteerInput.splice(0);
			if (input.length > 0) {
				consumedSteerInput.push({
					input,
					stepNumber: stepNumber + priorStepCount,
				});
			}
			return input;
		},
		takeSteerGenerationBoundary() {
			return {
				consumed: consumedSteerInput.splice(0),
				pending: pendingSteerInput.splice(0),
			};
		},
	};
};
