import { describe, expect, it } from "vitest";
import {
	buildHostedChatStreamPath,
	buildHostedRoutePath,
	matchHostedRoutePath,
} from "../src/hosted-route-catalog.mjs";

describe("hosted route catalog", () => {
	it("builds and matches static and parameterized paths", () => {
		expect(buildHostedRoutePath("chatSteer")).toBe("/api/chat/steer");
		expect(buildHostedRoutePath("classifyMeetingEnd")).toBe(
			"/api/classify-meeting-end",
		);
		expect(buildHostedRoutePath("generateProjectDescription")).toBe(
			"/api/generate-project-description",
		);
		expect(buildHostedChatStreamPath("chat / one")).toBe(
			"/api/chat/chat%20%2F%20one/stream",
		);
		expect(matchHostedRoutePath("/api/chat/chat%20one/stream")?.id).toBe(
			"chatStream",
		);
		expect(matchHostedRoutePath("/api/unknown")).toBeNull();
	});

	it("rejects an empty chat stream identifier", () => {
		expect(() => buildHostedChatStreamPath("")).toThrow(
			"chatStream route requires a chatId.",
		);
	});
});
