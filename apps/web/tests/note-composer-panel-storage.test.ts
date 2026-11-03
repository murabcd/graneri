import { beforeEach, describe, expect, it } from "vitest";
import {
	clampPanelHeight,
	getPanelMaxHeight,
	INLINE_POPOVER_DEFAULT_HEIGHT,
	NOTE_CHAT_PANEL_MAX_HEIGHT,
	NOTE_CHAT_PANEL_MIN_HEIGHT,
	readStoredPanelHeight,
	storePanelHeight,
} from "@/components/note/note-composer-panel-storage";

describe("note composer panel storage", () => {
	beforeEach(() => {
		window.localStorage.clear();
	});

	it("reads and stores a finite height for one scoped key", () => {
		window.localStorage.setItem("current", "456");

		expect(readStoredPanelHeight("current", 384)).toBe(456);

		storePanelHeight("current", 512);

		expect(window.localStorage.getItem("current")).toBe("512");
	});

	it("falls back when no stored panel height is usable", () => {
		window.localStorage.setItem("panel", "Infinity");

		expect(readStoredPanelHeight("panel", INLINE_POPOVER_DEFAULT_HEIGHT)).toBe(
			INLINE_POPOVER_DEFAULT_HEIGHT,
		);
		expect(readStoredPanelHeight("missing", 420)).toBe(420);
	});

	it("clamps panel heights against viewport-derived limits", () => {
		expect(getPanelMaxHeight({ innerHeight: undefined })).toBe(
			NOTE_CHAT_PANEL_MAX_HEIGHT,
		);
		expect(getPanelMaxHeight({ innerHeight: 1000 })).toBe(
			NOTE_CHAT_PANEL_MAX_HEIGHT,
		);
		expect(getPanelMaxHeight({ innerHeight: 520 })).toBe(408);
		expect(getPanelMaxHeight({ innerHeight: 350 })).toBe(
			NOTE_CHAT_PANEL_MIN_HEIGHT,
		);
		expect(clampPanelHeight({ nextHeight: 100, maxHeight: 500 })).toBe(
			NOTE_CHAT_PANEL_MIN_HEIGHT,
		);
		expect(clampPanelHeight({ nextHeight: 640, maxHeight: 500 })).toBe(500);
	});
});
