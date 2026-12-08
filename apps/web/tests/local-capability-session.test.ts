import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizeLocalCapabilityFromText } from "@/lib/local-capability-session";

const originalDesktopBridge = window.graneriDesktop;

afterEach(() => {
	window.graneriDesktop = originalDesktopBridge;
	vi.restoreAllMocks();
});

describe("local capability sessions", () => {
	it("fails explicitly when a local path is used outside desktop", async () => {
		window.graneriDesktop = undefined;

		await expect(
			authorizeLocalCapabilityFromText({
				currentSession: null,
				scope: "chat:1",
				text: "read /Users/test/Documents/graneri",
			}),
		).rejects.toThrow("Local capabilities are unavailable in this runtime.");
	});

	it("authorizes one referenced path and exposes only the opaque descriptor", async () => {
		const authorizeLocalCapabilitySession = vi.fn().mockResolvedValue({
			session: { id: "capability-1", label: "graneri" },
		});
		window.graneriDesktop = {
			authorizeLocalCapabilitySession,
			platform: "darwin",
		} as Window["graneriDesktop"];

		await expect(
			authorizeLocalCapabilityFromText({
				currentSession: null,
				scope: "chat:1",
				text: "read /Users/test/Documents/graneri",
			}),
		).resolves.toEqual({ id: "capability-1", label: "graneri" });
		expect(authorizeLocalCapabilitySession).toHaveBeenCalledWith(
			"chat:1",
			"/Users/test/Documents/graneri",
		);
	});
});
