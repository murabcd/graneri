export declare const HOSTED_TURN_INPUT_ACTIVITY_STEER = "steer";
export type HostedTurnInputActivity = typeof HOSTED_TURN_INPUT_ACTIVITY_STEER;

export type HostedConsumedSteerInput = {
	input: unknown[];
	stepNumber: number;
};

export type HostedTurnInputBuffer = {
	beginGeneration(priorStepCount: number): void;
	clear(): void;
	extendSteerInput(message: unknown): void;
	subscribeActivity(listener: (activity: HostedTurnInputActivity) => void): {
		pendingActivity: HostedTurnInputActivity | null;
		unsubscribe(): void;
	};
	takeForReplacement(): unknown[];
	takeSteerInput(stepNumber: number): unknown[];
	takeSteerGenerationBoundary(): {
		consumed: HostedConsumedSteerInput[];
		pending: unknown[];
	};
};

export declare const createHostedTurnInputBuffer: () => HostedTurnInputBuffer;
