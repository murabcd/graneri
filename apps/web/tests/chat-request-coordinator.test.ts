import { describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import {
	ChatStopFence,
	createChatRequestCoordinator,
} from "../src/lib/chat-request-coordinator";

const run1 = "run_1" as Id<"assistantRuns">;
const run2 = "run_2" as Id<"assistantRuns">;

const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, reject, resolve };
};

const setup = () => {
	const stopRun = vi.fn(async (_runId: Id<"assistantRuns">) => undefined);
	return { coordinator: createChatRequestCoordinator({ stopRun }), stopRun };
};

describe("createChatRequestCoordinator", () => {
	it("keeps the newer accepted run when an older response arrives late", async () => {
		const { coordinator, stopRun } = setup();
		const first = deferred<string>();
		const firstSend = coordinator.trackSend(
			() => first.promise,
			() => run1,
		);
		await coordinator.trackSend(
			async () => "new stream",
			() => run2,
		);
		first.resolve("old stream");
		await firstSend;
		await coordinator.stopRequests(null);
		expect(stopRun).toHaveBeenCalledExactlyOnceWith(run2);
	});

	it("stops a dispatched send's run once the server accepts it, not before", async () => {
		const { coordinator, stopRun } = setup();
		const response = deferred<string>();
		const send = coordinator.trackSend(
			() => response.promise,
			() => run1,
		);

		const stopped = coordinator.stopRequests(null);
		await Promise.resolve();
		expect(stopRun).not.toHaveBeenCalled();

		response.resolve("stream");
		await send;
		await stopped;
		expect(stopRun).toHaveBeenCalledExactlyOnceWith(run1);
	});

	it("leaves a send dispatched after the stop untouched", async () => {
		const { coordinator, stopRun } = setup();
		const first = deferred<string>();
		const firstSend = coordinator.trackSend(
			() => first.promise,
			() => run1,
		);
		const stopped = coordinator.stopRequests(null);

		const secondSend = coordinator.trackSend(
			async () => "stream",
			() => run2,
		);
		first.resolve("stream");
		await Promise.all([firstSend, secondSend, stopped]);

		expect(stopRun).toHaveBeenCalledExactlyOnceWith(run1);
	});

	it("stops nothing for a send the server did not accept", async () => {
		const { coordinator, stopRun } = setup();
		const response = deferred<string>();
		const send = coordinator.trackSend(
			() => response.promise,
			() => null,
		);
		const stopped = coordinator.stopRequests(null);

		response.reject(new Error("409"));
		await expect(send).rejects.toThrow("409");
		await stopped;

		expect(stopRun).not.toHaveBeenCalled();
	});

	it("stops the known run and the same run from a pending send once", async () => {
		const { coordinator, stopRun } = setup();
		const response = deferred<string>();
		const send = coordinator.trackSend(
			() => response.promise,
			() => run1,
		);
		const stopped = coordinator.stopRequests(run1);

		response.resolve("stream");
		await Promise.all([send, stopped]);

		expect(stopRun).toHaveBeenCalledExactlyOnceWith(run1);
	});

	it("stops an accepted run whose response returned before the run synced", async () => {
		const { coordinator, stopRun } = setup();
		await coordinator.trackSend(
			async () => "stream",
			() => run1,
		);

		await coordinator.stopRequests(null);

		expect(stopRun).toHaveBeenCalledExactlyOnceWith(run1);
	});

	it("keeps waiting for pending acceptances when another stop fails", async () => {
		const stopRun = vi.fn(async (runId: Id<"assistantRuns">) => {
			if (runId === run1) throw new Error("stop failed");
		});
		const coordinator = createChatRequestCoordinator({ stopRun });
		const response = deferred<string>();
		const send = coordinator.trackSend(
			() => response.promise,
			() => run2,
		);
		const stopped = coordinator.stopRequests(run1);
		let settled = false;
		void stopped.catch(() => {
			settled = true;
		});
		// Let the failed stop settle before the pending send is accepted.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(settled).toBe(false);

		response.resolve("stream");
		await send;
		await expect(stopped).rejects.toThrow("stop failed");
		expect(stopRun).toHaveBeenCalledWith(run2);
		// Turns not sent yet still learn every run this stop tried.
		await expect(new ChatStopFence(stopped).stoppedRunIds).resolves.toEqual([
			run1,
			run2,
		]);
	});

	it("skips a captured local stop once a newer request started", async () => {
		const { coordinator } = setup();
		const stop = vi.fn();
		const staleStop = coordinator.captureLocalStop(stop);
		coordinator.beginRequest();
		staleStop();
		expect(stop).not.toHaveBeenCalled();

		coordinator.captureLocalStop(stop)();
		expect(stop).toHaveBeenCalledOnce();
	});
});
