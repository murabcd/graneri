import { describe, expect, it, vi } from "vitest";
import {
	createHostedTurnInputBuffer,
	HOSTED_TURN_INPUT_ACTIVITY_STEER,
} from "../src/hosted-chat-turn-input-buffer.mjs";

describe("hosted chat turn input buffer", () => {
	it("drains pending steer input for replacement", () => {
		const buffer = createHostedTurnInputBuffer();

		buffer.extendSteerInput({ id: "steer-1" });
		buffer.extendSteerInput({ id: "steer-2" });

		expect(buffer.takeForReplacement()).toEqual([
			{ id: "steer-1" },
			{ id: "steer-2" },
		]);
		expect(buffer.takeForReplacement()).toEqual([]);
	});

	it("owns consumed and pending steer input in one generation ledger", () => {
		const buffer = createHostedTurnInputBuffer();

		buffer.extendSteerInput({ id: "steer-b" });
		expect(buffer.takeSteerInput(1)).toEqual([{ id: "steer-b" }]);
		buffer.extendSteerInput({ id: "steer-c" });

		expect(buffer.takeSteerGenerationBoundary()).toEqual({
			consumed: [{ input: [{ id: "steer-b" }], stepNumber: 1 }],
			pending: [{ id: "steer-c" }],
		});
		expect(buffer.takeSteerGenerationBoundary()).toEqual({
			consumed: [],
			pending: [],
		});
	});

	it("notifies subscribers with pending activity snapshots", () => {
		const buffer = createHostedTurnInputBuffer();
		const listener = vi.fn();

		const subscription = buffer.subscribeActivity(listener);
		expect(subscription.pendingActivity).toBeNull();

		buffer.extendSteerInput({ id: "steer-1" });

		expect(listener).toHaveBeenCalledWith(HOSTED_TURN_INPUT_ACTIVITY_STEER);

		const lateSubscription = buffer.subscribeActivity(vi.fn());
		expect(lateSubscription.pendingActivity).toBe(
			HOSTED_TURN_INPUT_ACTIVITY_STEER,
		);

		subscription.unsubscribe();
		lateSubscription.unsubscribe();
	});

	it("stops notifying unsubscribed activity listeners", () => {
		const buffer = createHostedTurnInputBuffer();
		const listener = vi.fn();

		const subscription = buffer.subscribeActivity(listener);

		buffer.extendSteerInput({ id: "steer-1" });
		subscription.unsubscribe();
		buffer.extendSteerInput({ id: "steer-2" });

		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("clears pending and consumed input", () => {
		const buffer = createHostedTurnInputBuffer();

		buffer.extendSteerInput({ id: "steer-1" });
		buffer.takeSteerInput(1);
		buffer.extendSteerInput({ id: "steer-2" });
		buffer.clear();

		expect(buffer.takeSteerGenerationBoundary()).toEqual({
			consumed: [],
			pending: [],
		});
	});
});
