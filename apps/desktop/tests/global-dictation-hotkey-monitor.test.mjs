import assert from "node:assert/strict";
import test from "node:test";
import { createGlobalDictationHotkeyMonitor } from "../src/global-dictation-hotkey-monitor.mjs";

test("global dictation hotkey monitor rejects unsupported modes", () => {
	assert.throws(
		() =>
			createGlobalDictationHotkeyMonitor({
				helperPath: "/helper",
				mode: "invalid",
			}),
		/Global dictation hotkey mode must be hold or toggle/,
	);
});
