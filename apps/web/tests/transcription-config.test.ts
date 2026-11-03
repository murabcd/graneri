import { createRealtimeTranscriptionSession } from "@workspace/ai/transcription";
import { describe, expect, it } from "vitest";

describe("transcription config", () => {
	it("uses GPT Live Transcribe session fields for browser transcription", () => {
		const session = createRealtimeTranscriptionSession({
			language: "en",
			transport: "webrtc",
		});

		expect(session).toEqual({
			type: "transcription",
			audio: {
				input: {
					format: {
						rate: 24_000,
						type: "audio/pcm",
					},
					noise_reduction: null,
					transcription: {
						delay: "high",
						languages: ["en"],
						model: "gpt-live-transcribe",
					},
					turn_detection: { type: "server_vad" },
				},
			},
		});
	});

	it("disables turn detection for manually committed desktop sessions", () => {
		const session = createRealtimeTranscriptionSession({
			language: "en",
			transport: "websocket",
		});

		expect(session.audio.input.turn_detection).toBeNull();
	});
});
