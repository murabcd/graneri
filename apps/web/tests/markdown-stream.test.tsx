import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@workspace/ui/components/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownStream } from "../src/components/chat/markdown-stream";

describe("MarkdownStream code blocks", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		cleanup();
	});

	it("disables custom code controls while the response is streaming", () => {
		render(
			<TooltipProvider>
				<MarkdownStream isAnimating mode="streaming">
					{"```ts\nconst value = 1;\n```"}
				</MarkdownStream>
			</TooltipProvider>,
		);

		expect(
			screen
				.getByRole("button", { name: "Disable word wrap" })
				.hasAttribute("disabled"),
		).toBe(true);
		expect(
			screen
				.getByRole("button", { name: "Copy code" })
				.hasAttribute("disabled"),
		).toBe(true);
	});

	it("keeps animation until the completed response finishes draining", async () => {
		const view = render(
			<MarkdownStream isAnimating mode="streaming">
				{"One"}
			</MarkdownStream>,
		);

		view.rerender(
			<MarkdownStream isAnimating mode="streaming">
				{"One two three"}
			</MarkdownStream>,
		);

		expect(view.container.querySelector("[data-sd-animate]")).not.toBeNull();

		view.rerender(
			<MarkdownStream mode="static">{"One two three"}</MarkdownStream>,
		);

		expect(view.container.querySelector("[data-sd-animate]")).not.toBeNull();
		await waitFor(() => {
			expect(view.container.querySelector("[data-sd-animate]")).toBeNull();
			expect(view.container.textContent).toBe("One two three");
		});
	});

	it("copies code and shows success", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(globalThis.navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		render(
			<TooltipProvider>
				<MarkdownStream mode="static">
					{"```ts\nconst value = 1;\n```"}
				</MarkdownStream>
			</TooltipProvider>,
		);

		const copyButton = screen.getByRole("button", { name: "Copy code" });

		fireEvent.click(copyButton);

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith("const value = 1;");
		});
		expect(
			await screen.findByRole("button", { name: "Copied" }),
		).not.toBeNull();
	});
});
