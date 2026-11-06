import { createRealtimeTranscriptionSession } from "@workspace/ai/transcription";
import { describe, expect, it } from "vitest";

describe("transcription config", () => {
	it("disables turn detection for manually committed desktop sessions", () => {
		const session = createRealtimeTranscriptionSession({
			language: "en",
			transport: "websocket",
		});

		expect(session.audio.input.turn_detection).toBeNull();
	});
});
