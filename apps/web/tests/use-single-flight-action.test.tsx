import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSingleFlightAction } from "../src/hooks/use-single-flight-action";

describe("useSingleFlightAction", () => {
	it("rejects re-entry in the same frame and stays pending until settled", async () => {
		const { result } = renderHook(() => useSingleFlightAction());
		let resolveAction: () => void = () => {};
		let calls = 0;
		const action = () => {
			calls += 1;
			return new Promise<void>((resolve) => {
				resolveAction = resolve;
			});
		};

		let first: Promise<unknown> = Promise.resolve();
		let second: Promise<unknown> = Promise.resolve();
		act(() => {
			// Double click: both triggers land before React re-renders.
			first = result.current.run(action);
			second = result.current.run(action);
		});

		await expect(second).resolves.toEqual({ status: "busy" });
		expect(calls).toBe(1);
		expect(result.current.isPending).toBe(true);

		await act(async () => {
			resolveAction();
			await first;
		});
		expect(result.current.isPending).toBe(false);
	});
});
