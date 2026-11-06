import { afterEach, describe, expect, it } from "vitest";
import {
	ChatThreadScroll,
	type ChatThreadScrollEnvironment,
} from "../src/lib/chat-thread-scroll";

// jsdom has no layout engine: model a viewport over a transcript of stacked
// items followed by the response spacer, and deliver ResizeObserver callbacks
// the way a browser would after layout.
const VIEWPORT_HEIGHT = 600;

type Layout = ReturnType<typeof createLayout>;

const rect = (top: number, height: number) => new DOMRect(0, top, 600, height);

function createLayout(itemHeights: number[]) {
	const heights = [...itemHeights];
	const viewport = document.createElement("div");
	const transcript = document.createElement("div");
	const spacer = document.createElement("div");
	const items = heights.map(() => document.createElement("div"));
	for (const item of items) transcript.append(item);
	viewport.append(transcript, spacer);
	document.body.append(viewport);

	const transcriptHeight = () => heights.reduce((sum, value) => sum + value, 0);
	const spacerHeight = () => Number.parseFloat(spacer.style.height || "0");
	const scrollHeight = () =>
		Math.max(VIEWPORT_HEIGHT, transcriptHeight() + spacerHeight());
	let scrollTop = 0;
	const clamp = (value: number) =>
		Math.min(Math.max(0, value), scrollHeight() - VIEWPORT_HEIGHT);

	Object.defineProperties(viewport, {
		clientHeight: { configurable: true, get: () => VIEWPORT_HEIGHT },
		scrollHeight: { configurable: true, get: scrollHeight },
		scrollTop: {
			configurable: true,
			get: () => scrollTop,
			set: (value: number) => {
				scrollTop = clamp(value);
			},
		},
	});
	viewport.getBoundingClientRect = () => rect(0, VIEWPORT_HEIGHT);
	Object.defineProperty(transcript, "offsetHeight", {
		configurable: true,
		get: transcriptHeight,
	});
	spacer.getBoundingClientRect = () =>
		rect(transcriptHeight() - scrollTop, spacerHeight());
	items.forEach((item, index) => {
		item.getBoundingClientRect = () => {
			const top = heights
				.slice(0, index)
				.reduce((sum, value) => sum + value, 0);
			return rect(top - scrollTop, heights[index] ?? 0);
		};
	});

	return {
		// Layout clamps the position to the new content height.
		relayout() {
			scrollTop = clamp(scrollTop);
		},
		viewport,
		transcript,
		spacer,
		items,
		heights,
		get distance() {
			return scrollHeight() - VIEWPORT_HEIGHT - scrollTop;
		},
		get spacerHeight() {
			return spacerHeight();
		},
	};
}

const resizeListeners = new Map<Element, (target: Element) => void>();

const testEnvironment: ChatThreadScrollEnvironment = {
	observeResize(targets, onResize) {
		for (const target of targets) resizeListeners.set(target, onResize);
		return () => {
			for (const target of targets) resizeListeners.delete(target);
		};
	},
	// Instant motion keeps placement and jumps deterministic.
	prefersReducedMotion: () => true,
};

const notifyResize = (target: Element) => resizeListeners.get(target)?.(target);

// Like a browser, layout clamps the position before observers run.
const resizeItem = (layout: Layout, index: number, height: number) => {
	layout.heights[index] = height;
	layout.relayout();
	notifyResize(layout.transcript);
};

const userScroll = (layout: Layout, deltaY: number) => {
	layout.viewport.dispatchEvent(new WheelEvent("wheel", { deltaY }));
	layout.viewport.scrollTop += deltaY;
	layout.viewport.dispatchEvent(new Event("scroll"));
};

const pressItem = (layout: Layout, index: number) =>
	layout.items[index]?.dispatchEvent(
		new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
	);

const flushPendingWork = () => Promise.resolve();

const animatedEnvironment: ChatThreadScrollEnvironment = {
	...testEnvironment,
	prefersReducedMotion: () => false,
};

const nextFrames = async (count: number) => {
	for (let index = 0; index < count; index += 1) {
		await new Promise((resolve) => requestAnimationFrame(resolve));
	}
};

function mount(
	itemHeights: number[],
	restoreDistance: number | null = null,
	environment = testEnvironment,
) {
	const layout = createLayout(itemHeights);
	const engine = new ChatThreadScroll(environment);
	engine.attach(layout);
	layout.items.forEach((item, index) => {
		engine.registerItem(`item-${index}`, item, {
			anchorable: true,
			scrollAnchor: index % 2 === 0,
		});
	});
	engine.requestRestore(restoreDistance);
	return { engine, layout };
}

afterEach(() => {
	resizeListeners.clear();
	document.body.replaceChildren();
});

describe("ChatThreadScroll", () => {
	it("releases unused response room when the reader reaches the exact bottom", async () => {
		const { engine, layout } = mount([400, 400, 120]);
		await flushPendingWork();
		engine.setResponding(true);
		engine.requestResponsePlacement("item-2");
		await flushPendingWork();
		expect(layout.spacerHeight).toBeGreaterThan(0);
		userScroll(layout, 100);
		expect(layout.spacerHeight).toBe(0);
		expect(layout.distance).toBe(0);
		resizeItem(layout, 2, 400);
		expect(layout.distance).toBe(0);
	});

	it("follows the final committed reply before completion, then leaves disclosures in place", async () => {
		const { engine, layout } = mount([400, 400, 120]);
		await flushPendingWork();
		engine.setResponding(true);
		userScroll(layout, 1);
		// React commits final text before its completion layout effect runs;
		// ResizeObserver has not delivered that growth yet.
		layout.heights[2] = 600;
		layout.relayout();
		engine.setResponding(false);
		notifyResize(layout.transcript);
		expect(layout.distance).toBe(0);
		const top = layout.viewport.scrollTop;
		resizeItem(layout, 2, 900);
		expect(layout.viewport.scrollTop).toBe(top);
	});

	it("opens at the bottom and restores a saved reading distance", async () => {
		const atBottom = mount([400, 400, 400]);
		await flushPendingWork();
		expect(atBottom.layout.distance).toBe(0);

		const restored = mount([400, 400, 400], 250);
		await flushPendingWork();
		expect(restored.layout.distance).toBe(250);
	});

	it("holds the restored distance while the reopened transcript fills in", async () => {
		const { layout } = mount([400, 400, 400], 250);
		await flushPendingWork();

		resizeItem(layout, 2, 900);
		resizeItem(layout, 1, 700);
		expect(layout.distance).toBe(250);

		// The reader's first scroll ends the hold.
		userScroll(layout, -50);
		resizeItem(layout, 2, 1000);
		expect(layout.distance).toBe(400);
	});

	it("lifts a sent message with response room and keeps the screen still while the reply grows", async () => {
		const { engine, layout } = mount([400, 400, 120]);
		await flushPendingWork();

		engine.setResponding(true);
		engine.requestResponsePlacement("item-2");
		await flushPendingWork();

		// min(600 * 2/3, 600 - 240) = 360, settled one pixel above the bottom.
		expect(layout.spacerHeight).toBe(360);
		expect(layout.distance).toBe(1);
		const settledTop = layout.viewport.scrollTop;

		resizeItem(layout, 2, 320);
		expect(layout.spacerHeight).toBe(160);
		expect(layout.viewport.scrollTop).toBe(settledTop);

		// Once the room is used up the reply flows below the fold, unfollowed.
		resizeItem(layout, 2, 700);
		expect(layout.spacerHeight).toBe(0);
		expect(layout.viewport.scrollTop).toBe(settledTop);
	});

	it("keeps the screen still when content under the response room shrinks", async () => {
		const { engine, layout } = mount([400, 400, 120]);
		await flushPendingWork();
		engine.setResponding(true);
		engine.requestResponsePlacement("item-2");
		await flushPendingWork();
		resizeItem(layout, 2, 236);
		const settledTop = layout.viewport.scrollTop;
		const spacerBefore = layout.spacerHeight;

		// A status row leaves: the room grows back instead of the view dropping.
		resizeItem(layout, 2, 200);
		expect(layout.viewport.scrollTop).toBe(settledTop);
		expect(layout.spacerHeight).toBe(spacerBefore + 36);
	});

	it("places response room when the transcript already ends at the fold", async () => {
		const { engine, layout } = mount(
			[400, 400, 400],
			null,
			animatedEnvironment,
		);
		await flushPendingWork();

		engine.requestResponsePlacement("item-2");
		await flushPendingWork();
		await nextFrames(40);

		expect(layout.spacerHeight).toBe(360);
		expect(layout.distance).toBe(1);
	});

	it("follows from anywhere within the bottom threshold", async () => {
		const { engine, layout } = mount([400, 400, 400]);
		await flushPendingWork();
		engine.setResponding(true);
		userScroll(layout, -100);
		userScroll(layout, 77);
		expect(layout.distance).toBe(23);

		resizeItem(layout, 2, 600);
		expect(layout.distance).toBe(0);
	});

	it("follows a streaming reply only after the reader scrolls back to the bottom", async () => {
		const { engine, layout } = mount([400, 400, 400], 300);
		await flushPendingWork();
		engine.setResponding(true);
		pressItem(layout, 1);

		resizeItem(layout, 2, 500);
		expect(layout.distance).toBe(400);

		userScroll(layout, 400);
		expect(layout.distance).toBe(0);
		resizeItem(layout, 2, 650);
		expect(layout.distance).toBe(0);

		userScroll(layout, -100);
		resizeItem(layout, 2, 800);
		expect(layout.distance).toBe(250);
	});

	it("does not follow growth at the bottom once the reply has finished", async () => {
		const { engine, layout } = mount([400, 400, 400]);
		await flushPendingWork();
		engine.setResponding(false);

		// Opening a disclosure in the last reply expands it downward.
		pressItem(layout, 2);
		resizeItem(layout, 2, 600);
		expect(layout.distance).toBe(200);
	});

	it("keeps the content being read still when earlier content changes size", async () => {
		const { layout } = mount([400, 400, 400, 400], 500);
		await flushPendingWork();
		const readingItem = layout.items[2];
		const topBefore = readingItem?.getBoundingClientRect().top;

		resizeItem(layout, 0, 900);
		expect(readingItem?.getBoundingClientRect().top).toBe(topBefore);
	});

	it("shows the jump button beyond the response room and jumps to the bottom", async () => {
		const { engine, layout } = mount([400, 400, 400], 300);
		await flushPendingWork();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		expect(engine.state.get().showJumpButton).toBe(true);

		engine.scrollToBottom();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		expect(layout.distance).toBe(0);
		expect(engine.state.get().showJumpButton).toBe(false);
	});
});
