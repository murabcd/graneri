import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeyboardStop } from "../src/components/chat/use-keyboard-stop";

function Composer({
	onStop,
	canStop = true,
}: {
	onStop: () => void;
	canStop?: boolean;
}) {
	const keyboardStop = useKeyboardStop({ canStop, onStop });
	return (
		<>
			{keyboardStop.confirmDialog}
			<textarea
				aria-label="Prompt"
				onKeyDown={(event) => keyboardStop.onKeyDown(event.nativeEvent)}
			/>
		</>
	);
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("useKeyboardStop", () => {
	it("stops a reply that just started without asking", () => {
		const onStop = vi.fn();
		render(<Composer onStop={onStop} />);

		fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Escape" });

		expect(onStop).toHaveBeenCalledOnce();
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("asks before stopping a reply that has worked for ten seconds", () => {
		vi.useFakeTimers();
		const onStop = vi.fn();
		render(<Composer onStop={onStop} />);
		act(() => {
			vi.advanceTimersByTime(10_000);
		});

		fireEvent.keyDown(screen.getByLabelText("Prompt"), { key: "Escape" });
		expect(onStop).not.toHaveBeenCalled();
		expect(screen.getByRole("alertdialog").textContent).toContain(
			"Stop this response?",
		);

		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(onStop).toHaveBeenCalledOnce();
	});
	it("dismisses a finished reply's confirmation and starts a fresh timer without losing the draft", () => {
		vi.useFakeTimers();
		const onStop = vi.fn();
		const { rerender } = render(<Composer onStop={onStop} />);
		const prompt = screen.getByLabelText("Prompt");
		fireEvent.change(prompt, { target: { value: "Keep this draft" } });
		act(() => vi.advanceTimersByTime(10_000));
		fireEvent.keyDown(prompt, { key: "Escape" });
		expect(screen.getByRole("alertdialog")).toBeTruthy();
		rerender(<Composer onStop={onStop} canStop={false} />);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		fireEvent.keyDown(prompt, { key: "Escape" });
		expect(onStop).not.toHaveBeenCalled();
		rerender(<Composer onStop={onStop} />);
		fireEvent.keyDown(prompt, { key: "Escape" });
		expect(onStop).toHaveBeenCalledOnce();
		expect(screen.getByLabelText("Prompt")).toBe(prompt);
		expect(screen.getByDisplayValue("Keep this draft")).toBe(prompt);
	});
});
