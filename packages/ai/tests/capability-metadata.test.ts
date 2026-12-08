import { describe, expect, it } from "vitest";
import { buildCapabilityToolSet } from "../src/capability-registry.mjs";

describe("capability metadata", () => {
	it("adds OpenAI tool-search namespaces to connected app tools", async () => {
		const tools = await buildCapabilityToolSet(
			[
				{
					id: "app:google-calendar",
					provider: "google-calendar",
					title: "Google Calendar",
					preview: "Google account",
				},
			],
			{
				googleCalendar: {
					listEvents: async () => [],
					searchEvents: async () => [],
				},
			},
		);

		expect(
			tools.google_calendar_search_events?.providerOptions?.openai,
		).toMatchObject({
			deferLoading: true,
			namespace: {
				name: "google_calendar",
				description: expect.any(String),
			},
		});
	});
});
