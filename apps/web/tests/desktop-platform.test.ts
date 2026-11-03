import {
	getDesktopAuthCallbackUrl,
	getDesktopBridge,
	isDesktopRuntime,
	openDesktopExternalUrl,
	requestDesktopPermission,
	saveDesktopTextFile,
} from "@workspace/platform/desktop";
import { afterEach, describe, expect, it, vi } from "vitest";

const originalDesktopBridge = window.graneriDesktop;

const setDesktopBridge = (
	bridge: Partial<NonNullable<Window["graneriDesktop"]>> | undefined,
) => {
	window.graneriDesktop = bridge as Window["graneriDesktop"];
};

afterEach(() => {
	window.graneriDesktop = originalDesktopBridge;
	vi.restoreAllMocks();
});

describe("desktop platform bridge", () => {
	it("reports desktop runtime availability from the bridge", () => {
		setDesktopBridge(undefined);

		expect(getDesktopBridge()).toBeNull();
		expect(isDesktopRuntime()).toBe(false);

		setDesktopBridge({
			platform: "darwin",
		});

		expect(getDesktopBridge()?.platform).toBe("darwin");
		expect(isDesktopRuntime()).toBe(true);
	});

	it("uses desktop auth callback URLs and falls back to the browser URL", async () => {
		setDesktopBridge(undefined);

		await expect(
			getDesktopAuthCallbackUrl("https://app.example/auth"),
		).resolves.toBe("https://app.example/auth");

		setDesktopBridge({
			getAuthCallbackUrl: vi.fn().mockResolvedValue({
				url: "graneri://auth/callback",
			}),
			platform: "darwin",
		});

		await expect(
			getDesktopAuthCallbackUrl("https://app.example/auth"),
		).resolves.toBe("graneri://auth/callback");
	});

	it("returns false for desktop actions when the capability is unavailable", async () => {
		setDesktopBridge({
			platform: "darwin",
		});

		await expect(openDesktopExternalUrl("https://example.com")).resolves.toBe(
			false,
		);
		await expect(requestDesktopPermission("microphone")).resolves.toBeNull();
		await expect(
			saveDesktopTextFile("note.txt", "content"),
		).resolves.toBeNull();
	});
});
