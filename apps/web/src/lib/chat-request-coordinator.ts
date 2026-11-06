import type { Id } from "../../../../convex/_generated/dataModel";

type RunId = Id<"assistantRuns">;

// A stop that failed for at least one run. It still names every run it tried
// to stop.
export class ChatStopError extends Error {
	readonly runIds: readonly RunId[];
	constructor(runIds: readonly RunId[], cause: unknown) {
		super(cause instanceof Error ? cause.message : "Failed to stop.", {
			cause,
		});
		this.name = "ChatStopError";
		this.runIds = runIds;
	}
}

// Why Stop aborted a turn that was not sent yet: the runs Stop stopped, so
// the turn waits behind exactly those runs and never behind one started
// after the click. A failed stop still names the runs it tried.
export class ChatStopFence {
	readonly stoppedRunIds: Promise<readonly RunId[]>;
	constructor(stopping: Promise<readonly RunId[]>) {
		this.stoppedRunIds = stopping.catch((error: unknown) => {
			if (error instanceof ChatStopError) return error.runIds;
			throw error;
		});
	}
}

// Owns one chat client's transport requests: which dispatched sends are still
// waiting for the server to accept them, and which request a local stop
// belongs to. A Stop never matches a run by time or by "the next one": it stops
// the runs its own requests started, plus the run the caller already knows.
export const createChatRequestCoordinator = ({
	stopRun,
}: {
	stopRun: (runId: RunId) => Promise<void>;
}) => {
	const dispatched = new Set<Promise<RunId | null>>();
	// The run the latest accepted send started. It stays owned after its
	// response returns, because the synced active run can arrive later; a stop
	// for a run that already ended is a no-op on the server.
	let acceptedRun: { id: RunId; generation: number } | null = null;
	let generation = 0;

	return {
		// A reconnect is a new request; an earlier local stop no longer applies.
		beginRequest() {
			generation += 1;
		},

		// Tracks one send until it resolves (the server accepted it, naming its
		// run when it started one) or fails.
		async trackSend<Result>(
			send: () => Promise<Result>,
			readAcceptedRunId: () => RunId | null,
		): Promise<Result> {
			generation += 1;
			const requestGeneration = generation;
			let settle!: (runId: RunId | null) => void;
			const accepted = new Promise<RunId | null>((resolve) => {
				settle = resolve;
			});
			dispatched.add(accepted);
			try {
				const result = await send();
				const runId = readAcceptedRunId();
				if (
					runId &&
					(!acceptedRun || requestGeneration > acceptedRun.generation)
				) {
					acceptedRun = { id: runId, generation: requestGeneration };
				}
				settle(runId);
				return result;
			} catch (error) {
				settle(null);
				throw error;
			} finally {
				dispatched.delete(accepted);
			}
		},

		// Returns a local stop that applies only while no newer request started.
		captureLocalStop(stop: () => void) {
			const capturedGeneration = generation;
			return () => {
				if (capturedGeneration === generation) stop();
			};
		},

		// Stops the known run, the latest accepted run, and every run that sends
		// dispatched before this call start once accepted. Sends are not aborted
		// first: the acceptance names the run. Each run is stopped once, and every
		// stop settles before the first failure is reported, so a failed stop
		// cannot cut short the wait for a pending acceptance. Resolves with the
		// runs it stopped; a failure names them too.
		async stopRequests(activeRunId: RunId | null): Promise<RunId[]> {
			const stops = new Map<RunId, Promise<void>>();
			const stopOnce = (runId: RunId) => {
				let stop = stops.get(runId);
				if (!stop) {
					stop = stopRun(runId);
					stops.set(runId, stop);
				}
				return stop;
			};
			const knownRunIds = new Set(
				[activeRunId, acceptedRun?.id ?? null].filter(
					(runId) => runId !== null,
				),
			);
			const pending = [...dispatched];
			const results = await Promise.allSettled([
				...[...knownRunIds].map(stopOnce),
				...pending.map(async (accepted) => {
					const runId = await accepted;
					if (runId) await stopOnce(runId);
				}),
			]);
			const failure = results.find((result) => result.status === "rejected");
			const runIds = [...stops.keys()];
			if (failure) throw new ChatStopError(runIds, failure.reason);
			return runIds;
		},
	};
};
