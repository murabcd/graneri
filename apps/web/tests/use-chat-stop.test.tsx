import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { useChatStop } from "../src/hooks/use-chat-stop";
import type { ChatStopFence } from "../src/lib/chat-request-coordinator";

const runId = "run-one" as Id<"assistantRuns">;

it("captures accepted work before async waits, fences unsent work to the runs it stops, and stops its local reader last", async () => {
	const events: string[] = [];
	let fence: ChatStopFence | undefined;
	let finish!: () => void;
	const requests = new Promise<Id<"assistantRuns">[]>((resolve) => {
		finish = () => resolve([runId]);
	});
	const stopRequests = vi.fn((id) => {
		expect(id).toBe(runId);
		events.push("server");
		return requests;
	});
	const { result } = renderHook(() =>
		useChatStop({
			activeRunId: runId,
			cancelPreparedRequests: (stopFence) => {
				events.push("cancel-preparation");
				fence = stopFence;
			},
			captureLocalStop: () => {
				events.push("capture");
				return () => {
					events.push("local");
				};
			},
			contextLabel: "chat",
			stopExternalRun: async () => {
				events.push("external");
				return true;
			},
			stopRequests,
		}),
	);
	const stopping = result.current.stopCurrentStream();
	expect(events).toEqual([
		"capture",
		"server",
		"cancel-preparation",
		"external",
	]);
	await act(async () => {
		finish();
		await stopping;
	});
	await expect(fence?.stoppedRunIds).resolves.toEqual([runId]);
	expect(events.at(-1)).toBe("local");
});

it("releases the captured local reader when a server stop fails", async () => {
	const stopLocal = vi.fn();
	const failure = new Error("Stop failed");
	const { result } = renderHook(() =>
		useChatStop({
			activeRunId: null,
			cancelPreparedRequests: vi.fn(),
			captureLocalStop: () => stopLocal,
			contextLabel: "chat",
			stopRequests: async () => {
				throw failure;
			},
		}),
	);
	await expect(result.current.stopCurrentStream()).rejects.toBe(failure);
	expect(stopLocal).toHaveBeenCalledOnce();
});

it("retains pending acceptance even when stopping an automation fails first", async () => {
	let finish!: () => void;
	const pendingAcceptance = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const stopLocal = vi.fn();
	const failure = new Error("Automation stop failed");
	const { result } = renderHook(() =>
		useChatStop({
			activeRunId: null,
			cancelPreparedRequests: vi.fn(),
			captureLocalStop: () => stopLocal,
			contextLabel: "chat",
			stopRequests: () => pendingAcceptance.then(() => []),
			stopExternalRun: async () => {
				throw failure;
			},
		}),
	);
	const stopping = result.current.stopCurrentStream();
	const rejected = expect(stopping).rejects.toBe(failure);
	await act(() => Promise.resolve());
	expect(stopLocal).not.toHaveBeenCalled();
	finish();
	await rejected;
	expect(stopLocal).toHaveBeenCalledOnce();
});
