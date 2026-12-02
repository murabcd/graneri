import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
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
			<MarkdownStream isAnimating mode="streaming">
				{"```ts\nconst value = 1;\n```"}
			</MarkdownStream>,
		);

		expect(
			screen
				.getByRole("button", { name: "Disable word wrap" })
				.matches(":disabled"),
		).toBe(true);
		expect(
			screen.getByRole("button", { name: "Copy code" }).matches(":disabled"),
		).toBe(true);
	});

	it("flushes the complete response without a trailing animation queue", () => {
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

		expect(
			view.container.querySelector('[data-animated="true"]'),
		).not.toBeNull();

		view.rerender(
			<MarkdownStream mode="static">{"One two three"}</MarkdownStream>,
		);

		expect(view.container.querySelector('[data-animated="true"]')).toBeNull();
		expect(view.container.querySelector("p")?.textContent).toBe(
			"One two three",
		);
	});

	it("copies code and shows success", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(globalThis.navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		render(
			<MarkdownStream mode="static">
				{"```ts\nconst value = 1;\n```"}
			</MarkdownStream>,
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

describe("MarkdownStream renderer migration", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		cleanup();
	});

	it("blocks existing and newly parsed controls when streaming resumes", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(globalThis.navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
		const text = "```ts\nconst first = 1;\n```";
		const view = render(<MarkdownStream>{text}</MarkdownStream>);
		const wrap = screen.getByRole("button", { name: "Disable word wrap" });
		fireEvent.click(wrap);
		expect(wrap.getAttribute("aria-pressed")).toBe("false");

		view.rerender(<MarkdownStream isAnimating>{text}</MarkdownStream>);
		const copy = screen.getByRole("button", { name: "Copy code" });
		const streamingWrap = screen.getByRole("button", {
			name: "Disable word wrap",
		});
		expect(copy.matches(":disabled")).toBe(true);
		fireEvent.click(copy);
		fireEvent.click(streamingWrap);
		expect(writeText).not.toHaveBeenCalled();
		expect(streamingWrap.getAttribute("aria-pressed")).toBe("true");

		const expanded = `${text}\n\n\`\`\`text\nSecond block\n\`\`\``;
		view.rerender(<MarkdownStream isAnimating>{expanded}</MarkdownStream>);
		await waitFor(() => {
			expect(screen.getAllByRole("button", { name: "Copy code" })).toHaveLength(
				2,
			);
		});
		for (const button of screen.getAllByRole("button")) {
			expect(button.matches(":disabled")).toBe(true);
		}
		view.rerender(<MarkdownStream>{expanded}</MarkdownStream>);
		for (const button of screen.getAllByRole("button")) {
			expect(button.matches(":disabled")).toBe(false);
		}
		fireEvent.click(screen.getAllByRole("button", { name: "Copy code" })[1]);
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("Second block"));
	});

	it("keeps controls disabled until the stream ends, including closed fences", () => {
		const view = render(
			<MarkdownStream isAnimating>{"```ts\nconst value"}</MarkdownStream>,
		);
		expect(
			screen.getByRole("button", { name: "Copy code" }).matches(":disabled"),
		).toBe(true);
		view.rerender(
			<MarkdownStream isAnimating>
				{"```ts\nconst value = 1;\n```\n\nMore text"}
			</MarkdownStream>,
		);
		expect(
			screen.getByRole("button", { name: "Copy code" }).matches(":disabled"),
		).toBe(true);
		view.rerender(
			<MarkdownStream mode="static">
				{"```ts\nconst value = 1;\n```\n\nMore text"}
			</MarkdownStream>,
		);
		expect(
			screen.getByRole("button", { name: "Copy code" }).matches(":disabled"),
		).toBe(false);
		expect(view.container.querySelector("pre code")?.textContent).toBe(
			"const value = 1;\n",
		);
	});

	it("keeps wrap controls independent and preserves them across unchanged renders", () => {
		const text = "```ts\nconst value = 1;\n```\n\n```text\nAnother block\n```";
		const view = render(<MarkdownStream mode="static">{text}</MarkdownStream>);
		const buttons = screen.getAllByRole("button", {
			name: "Disable word wrap",
		});
		fireEvent.click(buttons[0]);
		expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
		expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");
		view.rerender(<MarkdownStream mode="static">{text}</MarkdownStream>);
		expect(screen.getByRole("button", { name: "Enable word wrap" })).toBe(
			buttons[0],
		);
		fireEvent.click(buttons[0]);
		expect(
			screen.getAllByRole("button", { name: "Disable word wrap" }),
		).toHaveLength(2);
	});

	it("renders semantic prose, GFM tables, tasks, footnotes, and highlighted code", () => {
		const view = render(
			<MarkdownStream mode="static">
				{[
					"# Heading",
					"",
					"Paragraph **bold** and `inline`.",
					"",
					"> Quote",
					"",
					"- [x] Done",
					"- [ ] Pending",
					"",
					"| Name | State |",
					"| --- | --- |",
					"| Words | Ready |",
					"",
					"```ts",
					'const value = "hello";',
					"```",
					"",
					"A reference[^1].",
					"",
					"[^1]: Reference details.",
				].join("\n")}
			</MarkdownStream>,
		);
		expect(
			screen.getByRole("heading", { name: "Heading", level: 1 }),
		).not.toBeNull();
		expect(view.container.querySelector("strong")?.textContent).toBe("bold");
		expect(
			view.container.querySelector(".graneri-inline-code")?.textContent,
		).toBe("inline");
		expect(screen.getAllByRole("checkbox")).toHaveLength(2);
		expect(screen.getByRole("table")).not.toBeNull();
		expect(view.container.querySelector("blockquote")?.textContent).toContain(
			"Quote",
		);
		expect(view.container.querySelector("pre code span[style]")).not.toBeNull();
		expect(screen.getByText("Reference details.")).not.toBeNull();
	});

	it("rejects unsafe URLs and raw HTML while keeping unknown-language code literal", () => {
		const view = render(
			<MarkdownStream mode="static">
				{[
					"[Safe](https://example.com)",
					"[Unsafe](javascript:alert%281%29)",
					"",
					'<script>alert(1)</script><img src=x onerror="alert(1)">',
					"",
					'```unknown"><img/src=x/onerror=alert(1)>',
					'<script>alert("literal")</script>',
					"```",
				].join("\n")}
			</MarkdownStream>,
		);
		expect(
			screen.getByRole("link", { name: "Safe" }).getAttribute("href"),
		).toBe("https://example.com");
		expect(view.container.querySelector('a[href^="javascript:"]')).toBeNull();
		expect(view.container.querySelector("script, img, [onerror]")).toBeNull();
		expect(view.container.querySelector("pre code")?.textContent).toContain(
			'<script>alert("literal")</script>',
		);
	});
});
